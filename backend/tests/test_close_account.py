"""Closing an account: only when empty, it stays at zero, and history keeps it."""
import io
from datetime import datetime, time, timedelta
from decimal import Decimal

import pytest
from dateutil.relativedelta import relativedelta

from app.core import clock
from app.core.closed_accounts import AccountClosedError
from app.models.account import LIABILITY_TYPES, Account, AccountType
from app.models.account_valuation import AccountValuation
from app.models.investment import (
    Holding,
    InvestmentActivity,
    InvestmentActivityType,
    Lot,
    PriceQuote,
    Security,
)
from app.models.loan_term import LoanTerm
from app.models.snapshot import AccountBalanceSnapshot
from app.models.transaction import Transaction, TransactionSplit
from app.services.analytics.engine import ASSET_TYPES, net_worth_now
from app.services.snapshots.net_worth import net_worth_series
from tests.test_account_visibility import household  # noqa: F401 - fixture
from tests.test_mcp_analysis_import import error, home, ok  # noqa: F401 - fixtures
from tests.test_people_and_roles import as_person, invited  # noqa: F401 - fixture

CLOSED = "This account is closed. Reopen it first."


def today():
    return clock.today()


def at(days_ago: int) -> datetime:
    return datetime.combine(today() - timedelta(days=days_ago), time(12))


def add_account(db, name="Old Savings", kind=AccountType.SAVINGS, balance=0.0, **fields) -> Account:
    account = Account(name=name, type=kind, current_balance=balance, **fields)
    db.add(account)
    db.commit()
    return account


def add_txn(db, account, amount, when=None, payee="ACTIVITY", **fields) -> Transaction:
    txn = Transaction(
        account_id=account.id, transaction_date=when or at(40), raw_payee=payee, amount=amount, **fields
    )
    txn.splits.append(TransactionSplit(amount=amount))
    db.add(txn)
    db.commit()
    return txn


def close(client, account_id, **body):
    return client.post(f"/api/accounts/{account_id}/close", json=body or None)


def code(response) -> str:
    return response.json()["detail"]["code"]


# ------------------------------------------------------------------ closing rules


@pytest.mark.parametrize("cents", [1, -1])
def test_a_balance_one_cent_from_zero_is_refused(client, db_session, cents):
    account = add_account(db_session, balance=cents / 100)

    res = close(client, account.id)

    assert res.status_code == 409 and code(res) == "account_not_empty"
    detail = res.json()["detail"]
    assert (detail["balance"], detail["currency"], detail["holdings"]) == (cents / 100, "CAD", 0)
    assert "0.01 CAD" in detail["message"]
    db_session.refresh(account)
    assert account.is_active and account.closed_on is None


def test_a_debt_is_described_as_owed(client, db_session):
    card = add_account(db_session, "Card", AccountType.CREDIT_CARD, balance=412.10)
    assert "412.10 CAD is still owed on it" in close(client, card.id).json()["detail"]["message"]


def test_open_holdings_are_refused_and_sold_ones_are_not(client, db_session):
    account = add_account(db_session, "Broker", AccountType.TFSA)
    security = Security(symbol="ZZZ", currency="CAD")
    holding = Holding(account_id=account.id, security=security)
    lot = Lot(trade_date=today(), quantity=Decimal(10), cost_basis_cents=0)
    holding.lots.append(lot)
    db_session.add(holding)
    db_session.commit()

    res = close(client, account.id)
    assert res.status_code == 409 and res.json()["detail"]["holdings"] == 1
    assert "1 holding is still in it" in res.json()["detail"]["message"]

    lot.closed_quantity = Decimal(10)
    db_session.commit()
    assert close(client, account.id).status_code == 200


def test_close_and_reopen_are_idempotent(client, db_session):
    account = add_account(db_session)
    yesterday = (today() - timedelta(days=1)).isoformat()

    first = close(client, account.id, closed_on=yesterday).json()
    again = close(client, account.id).json()
    assert (first["is_active"], first["closed_on"]) == (False, yesterday)
    assert again["closed_on"] == yesterday

    for _ in range(2):
        opened = client.post(f"/api/accounts/{account.id}/reopen").json()
        assert (opened["is_active"], opened["closed_on"]) == (True, None)


def test_the_closing_date_is_not_in_the_future_or_before_the_last_transaction(client, db_session):
    account = add_account(db_session)
    add_txn(db_session, account, 10, at(30))
    add_txn(db_session, account, -10, at(20))
    last = (today() - timedelta(days=20)).isoformat()

    future = close(client, account.id, closed_on=(today() + timedelta(days=1)).isoformat())
    early = close(client, account.id, closed_on=(today() - timedelta(days=21)).isoformat())

    assert future.status_code == early.status_code == 422
    assert code(future) == code(early) == "close_date_invalid"
    assert last in early.json()["detail"]["message"]
    assert close(client, account.id, closed_on=last).status_code == 200


def test_put_follows_the_same_rules(client, db_session):
    account = add_account(db_session, balance=0.01)

    res = client.put(f"/api/accounts/{account.id}", json={"is_active": False, "name": "Gone"})
    assert res.status_code == 409 and code(res) == "account_not_empty"
    db_session.rollback()

    # Zeroed and closed in one go: the balance is checked after the change.
    res = client.put(f"/api/accounts/{account.id}", json={"is_active": False, "current_balance": 0})
    assert res.status_code == 200, res.text
    assert res.json()["closed_on"] == today().isoformat()

    res = client.put(f"/api/accounts/{account.id}", json={"is_active": True, "current_balance": 5})
    assert (res.json()["is_active"], res.json()["closed_on"], res.json()["current_balance"]) == (True, None, 5.0)


def test_an_account_can_be_created_closed_only_when_empty(client, db_session):
    empty = client.post("/api/accounts", json={"name": "Past", "type": "SAVINGS", "is_active": False})
    assert empty.status_code == 201
    assert (empty.json()["is_active"], empty.json()["closed_on"]) == (False, today().isoformat())

    full = client.post(
        "/api/accounts", json={"name": "Full", "type": "SAVINGS", "is_active": False, "current_balance": 3}
    )
    assert full.status_code == 409 and code(full) == "account_not_empty"


def test_only_someone_who_can_edit_the_account_can_close_it(as_person, household, db_session):
    blair = as_person("blair-sub", "blair@example.com")
    for name in ("Alex Secret", "Alex Savings"):
        assert close(blair, household[name]).status_code == 404
        assert blair.post(f"/api/accounts/{household[name]}/reopen").status_code == 404
    invited(db_session, "vic-sub", "vic@example.com", role="VIEWER")
    viewer = as_person("vic-sub", "vic@example.com")
    assert close(viewer, household["Joint"]).status_code == 403


def test_a_refusal_for_a_closed_account_names_nothing(as_person, household, db_session):
    secret = db_session.get(Account, household["Alex Secret"])
    secret.is_active = False
    db_session.commit()
    blair = as_person("blair-sub", "blair@example.com")

    res = blair.post("/api/transactions", json={
        "account_id": secret.id, "transaction_date": today().isoformat(), "raw_payee": "X", "amount": -1,
    })

    assert res.status_code == 404  # As for any account they can't see.


# ------------------------------------------------------------------ the guard


@pytest.fixture
def closed(client, db_session):
    """A closed account with two cancelling transactions, and an open one."""
    old = add_account(db_session, "Old")
    new = add_account(db_session, "New", balance=0)
    deposit = add_txn(db_session, old, 25, at(30), "DEPOSIT")
    add_txn(db_session, old, -25, at(29), "WITHDRAWAL")
    other = add_txn(db_session, new, -25, at(30), "OTHER SIDE")
    assert close(client, old.id).status_code == 200
    return old.id, new.id, deposit.id, other.id


def refused(response):
    assert response.status_code == 409, response.text
    assert response.json()["detail"] == {"code": "account_closed", "message": CLOSED}


def test_money_cannot_move_in_a_closed_account(client, db_session, closed):
    old, new, deposit, other = closed
    body = {"account_id": old, "transaction_date": today().isoformat(), "raw_payee": "X", "amount": -1}
    refused(client.post("/api/transactions", json=body))
    db_session.rollback()
    for change in (
        {"amount": 26},
        {"transaction_date": at(28).isoformat()},
        {"account_id": new},
        {"currency": "USD"},
    ):
        refused(client.put(f"/api/transactions/{deposit}", json=change))
        db_session.rollback()
    refused(client.put(f"/api/transactions/{other}", json={"account_id": old}))
    db_session.rollback()
    refused(client.delete(f"/api/transactions/{deposit}"))
    db_session.rollback()
    for change in ({"current_balance": 5}, {"type": "CREDIT_CARD"}, {"currency": "USD"}):
        refused(client.put(f"/api/accounts/{old}", json=change))
        db_session.rollback()
    assert db_session.get(Account, old).current_balance == 0
    assert db_session.get(Transaction, deposit).amount == 25


def test_what_does_not_move_money_can_still_change(client, db_session, closed):
    old, _, deposit, other = closed
    res = client.put(f"/api/transactions/{deposit}", json={
        "raw_payee": "Renamed", "notes": "n", "status": "RECONCILED", "amount": 25,
        # The same day, sent back without its time of day.
        "transaction_date": (today() - timedelta(days=30)).isoformat() + "T00:00:00",
    })
    assert res.status_code == 200, res.text
    assert client.post(
        "/api/transactions/link-transfer", json={"source_transaction_id": other, "target_transaction_id": deposit}
    ).status_code == 200
    assert client.delete(f"/api/transactions/{other}").status_code == 204  # The open side.

    renamed = client.put(f"/api/accounts/{old}", json={
        "name": "Older", "type": "SAVINGS", "current_balance": 0, "balance_as_of_date": today().isoformat(),
    })
    assert renamed.status_code == 200, renamed.text
    assert (renamed.json()["name"], renamed.json()["is_active"]) == ("Older", False)
    assert client.delete(f"/api/accounts/{old}").status_code == 204


def test_no_new_holdings_activity_values_terms_or_prepayments(client, db_session):
    broker = add_account(db_session, "Broker", AccountType.TFSA)
    home_ = add_account(db_session, "Cottage", AccountType.REAL_ESTATE)
    loan = add_account(db_session, "Car loan", AccountType.VEHICLE_LOAN)
    for account in (broker, home_, loan):
        assert close(client, account.id).status_code == 200

    day = today().isoformat()
    attempts = [
        ("/api/investments/holdings", {
            "account_id": broker.id, "symbol": "ZZZ",
            "lots": [{"trade_date": day, "quantity": 1, "cost_basis": 1}],
        }),
        ("/api/investments/activities", {
            "account_id": broker.id, "type": "CONTRIBUTION", "trade_date": day, "amount": 1,
        }),
        (f"/api/accounts/{loan.id}/terms", {
            "balance_as_of_date": day, "balance_as_of": 100, "interest_rate": 5,
            "term_months": 12, "amortization_months": 12,
        }),
        (f"/api/accounts/{loan.id}/prepayments", {"type": "LUMP_SUM", "amount": 5, "effective_date": day}),
    ]
    for url, body in attempts:
        refused(client.post(url, json=body))
        db_session.rollback()
    refused(client.put(f"/api/accounts/{home_.id}/valuations", json={"as_of_date": day, "value": 10}))
    db_session.rollback()
    for model in (Holding, InvestmentActivity, LoanTerm, AccountValuation):
        assert db_session.query(model).count() == 0


def test_the_guard_covers_code_that_writes_rows_itself(db_session, client, closed):
    old = db_session.get(Account, closed[0])
    with pytest.raises(AccountClosedError):
        add_txn(db_session, old, 1)


def test_renaming_a_paid_off_closed_loan_keeps_its_balance(client, db_session):
    made = client.post("/api/accounts", json={
        "name": "Loan", "type": "VEHICLE_LOAN", "current_term": {
            "balance_as_of_date": at(400).date().isoformat(), "balance_as_of": 1000,
            "interest_rate": 5, "term_months": 12, "amortization_months": 12,
        },
    }).json()
    account = db_session.get(Account, made["id"])
    assert client.put(f"/api/accounts/{account.id}", json={"current_balance": 0}).status_code == 200
    assert close(client, account.id).status_code == 200

    term = made["current_term"]
    res = client.put(f"/api/accounts/{account.id}", json={"name": "Paid", "current_term": {
        k: term[k] for k in (
            "start_date", "balance_as_of_date", "balance_as_of", "next_payment_date", "interest_rate",
            "compounding", "payment_frequency", "payment", "escrow", "term_months", "amortization_months",
        )
    }})

    assert res.status_code == 200, res.text
    assert (res.json()["name"], res.json()["current_balance"]) == ("Paid", 0)


def test_demo_data_can_be_seeded_over_a_closed_demo_account(db_session):
    from app.services.seed.demo_seeder import seed_canadian_demo_dataset

    add_account(db_session, "Joint Chequing", AccountType.CHECKING, is_active=False, closed_on=today())
    assert seed_canadian_demo_dataset(db_session)["transactions_count"] > 0


# ------------------------------------------------------------------ history and totals


def month_end(back: int):
    first = today().replace(day=1) - relativedelta(months=back - 1)
    return first - timedelta(days=1)


def build_history(db):
    """One of each kind of account, emptied, with months of history behind it."""
    bank = add_account(db, "Bank", AccountType.CHECKING)
    add_txn(db, bank, 5000, at(200))
    add_txn(db, bank, -5000, at(0))
    card = add_account(db, "Card", AccountType.CREDIT_CARD)
    add_txn(db, card, -300, at(120))
    add_txn(db, card, 300, at(35))
    loan = add_account(db, "Loan", AccountType.VEHICLE_LOAN, loan_origination_date=at(300))
    loan.terms.append(LoanTerm(
        start_date=at(300).date(), balance_as_of_date=at(300).date(), balance_as_of=12000,
        interest_rate=5.0, term_months=24, amortization_months=24,
    ))
    loan.balance_anchor_cents, loan.balance_anchor_date = 0, at(40).date()
    house = add_account(db, "House", AccountType.REAL_ESTATE)
    house.balance_anchor_cents, house.balance_anchor_date = 0, at(5).date()
    db.add(AccountValuation(account_id=house.id, as_of_date=at(350).date(), value_cents=30_000_000))

    broker = add_account(db, "Broker", AccountType.TFSA)
    security = Security(symbol="SOLD", currency="CAD")
    holding = Holding(account_id=broker.id, security=security)
    holding.lots.append(Lot(
        trade_date=at(250).date(), quantity=10, closed_quantity=10, cost_basis_cents=100_000, is_snapshot=False,
    ))
    db.add(holding)
    for kind, days, amount, quantity in (
        (InvestmentActivityType.CONTRIBUTION, 250, 100_000, None),
        (InvestmentActivityType.SELL, 45, 120_000, 10),
        (InvestmentActivityType.WITHDRAWAL, 44, -120_000, None),
    ):
        db.add(InvestmentActivity(
            account_id=broker.id, security=security if quantity else None, type=kind,
            trade_date=at(days).date(), amount_cents=amount, quantity=quantity,
        ))
    for days, price in ((250, 100), (150, 110), (90, 115), (45, 120)):
        db.add(PriceQuote(security=security, as_of_date=at(days).date(), price=price, source="MANUAL"))
    db.add(AccountBalanceSnapshot(account_id=broker.id, as_of_date=month_end(2), balance_cents=118_000))
    db.commit()
    return [bank, card, loan, house, broker]


def series(db):
    found = net_worth_series(db, ASSET_TYPES, LIABILITY_TYPES)
    return found.points, found.missing, found.estimated


def test_closing_changes_no_month(client, db_session):
    accounts = build_history(db_session)
    before = series(db_session)
    assert any(point.assets for point in before[0][:-1]) and any(point.liabilities for point in before[0][:-1])

    for account in accounts:
        res = close(client, account.id)
        assert res.status_code == 200, f"{account.name}: {res.text}"
        db_session.expire_all()
        assert series(db_session) == before, account.name


def test_closed_accounts_are_zero_and_not_missing_in_later_months(client, db_session, monkeypatch):
    accounts = build_history(db_session)
    before = series(db_session)[0]
    for account in accounts:
        assert close(client, account.id).status_code == 200
    db_session.expire_all()
    later = clock.now_local() + relativedelta(months=2)
    monkeypatch.setattr(clock, "now_local", lambda: later)

    points, missing, _ = series(db_session)

    by_label = {point.label: point for point in points}
    for point in before[:-1]:
        if point.label in by_label:
            assert by_label[point.label] == point
    assert [p.net_worth for p in points[-3:]] == [0.0, 0.0, 0.0]
    assert not missing


def test_emptying_and_closing_an_account_is_no_change_since_last_month(client, db_session):
    old = add_account(db_session, "Old")
    new = add_account(db_session, "New")
    add_txn(db_session, old, 5000, at(100))
    add_txn(db_session, old, -5000, at(0))
    add_txn(db_session, new, 1, at(100))
    add_txn(db_session, new, 5000, at(0))
    old.current_balance, new.current_balance = 0, 5001
    db_session.commit()
    assert close(client, old.id).status_code == 200

    since = net_worth_series(db_session, ASSET_TYPES, LIABILITY_TYPES).since_last_month

    assert since.amount == 0.0 and not since.left_out


def test_an_account_made_inactive_without_a_date_stays_out_of_history(client, db_session):
    account = add_account(db_session, is_active=False)
    db_session.add(AccountBalanceSnapshot(account_id=account.id, as_of_date=month_end(1), balance_cents=100))
    db_session.commit()

    assert all(point.net_worth is None for point in series(db_session)[0][:-1])


def test_the_exclusion_filter_covers_a_closed_accounts_past(client, db_session):
    account = add_account(db_session)
    add_txn(db_session, account, 100, at(100))
    add_txn(db_session, account, -100, at(0))
    assert close(client, account.id).status_code == 200

    included = net_worth_series(db_session, ASSET_TYPES, LIABILITY_TYPES)
    excluded = net_worth_series(db_session, ASSET_TYPES, LIABILITY_TYPES, exclude_account_ids=[account.id])

    assert included.points[-2].net_worth == 100.0
    assert excluded.points == []


def test_todays_totals_and_holdings_leave_closed_accounts_out(client, db_session):
    kept = add_account(db_session, "Kept", balance=10)
    # Inactive accounts from before closing existed can still hold money.
    add_account(db_session, "Gone", balance=99, is_active=False)
    broker = add_account(db_session, "Broker", AccountType.TFSA, is_active=False)

    assert [a.id for a in net_worth_now(db_session, {}).accounts] == [kept.id]
    assert client.get("/api/analytics/dashboard").json()["current_net_worth"] == 10.0
    assert client.get("/api/investments/holdings").json() == []
    assert broker.id


def test_contributions_to_a_closed_account_still_use_room(client, db_session):
    tfsa = add_account(db_session, "Old TFSA", AccountType.TFSA)
    start = datetime(today().year, 1, 1, 12)
    add_txn(db_session, tfsa, 500, start)
    add_txn(db_session, tfsa, -500, at(0))
    assert close(client, tfsa.id).status_code == 200

    limits = client.get("/api/goals/cra-limits").json()["limits"]

    assert [row["year_to_date_contributions"] for row in limits if row["account_type"] == "TFSA"] == [500.0]


# ------------------------------------------------------------------ importing


def ofx(acct="00001234", amount="-4.00", fitid="T1") -> bytes:
    day = today().strftime("%Y%m%d")
    return f"""OFXHEADER:100
DATA:OFXSGML
VERSION:102

<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>CAD
<BANKACCTFROM><BANKID>1<ACCTID>{acct}<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>{day}<TRNAMT>{amount}<FITID>{fitid}<NAME>SHOP</STMTTRN></BANKTRANLIST>
</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>
""".encode()


def preview(client, content=None, account_id=None):
    return client.post(
        "/api/ingestion/upload-preview",
        data={"account_id": account_id} if account_id else {},
        files={"file": ("statement.ofx", io.BytesIO(content or ofx()), "application/x-ofx")},
    )


def detected(response):
    assert response.status_code == 200, response.text
    return response.json()["detected_accounts"][0]


def chequing(db, name, **fields):
    return add_account(db, name, AccountType.CHECKING, account_number_mask="*1234", **fields)


def test_a_closed_match_is_named_and_reopening_imports_into_it(client, db_session):
    old = chequing(db_session, "Old Chequing", is_active=False, closed_on=today())

    found = detected(preview(client))
    assert (found["matched_account_id"], found["closed_account_id"], found["closed_account_name"]) == (
        None, old.id, "Old Chequing",
    )

    assert client.post(f"/api/accounts/{old.id}/reopen").status_code == 200
    found = detected(preview(client))
    assert (found["matched_account_id"], found["closed_account_id"]) == (old.id, None)


def test_an_open_match_wins_over_a_closed_one(client, db_session):
    chequing(db_session, "Old", is_active=False)
    new = chequing(db_session, "New")

    found = detected(preview(client))

    assert (found["matched_account_id"], found["closed_account_id"]) == (new.id, None)


def test_someone_elses_hidden_closed_account_gives_no_hint(as_person, household, db_session):
    secret = db_session.get(Account, household["Alex Secret"])
    secret.account_number_mask, secret.is_active = "*1234", False
    db_session.commit()

    found = detected(preview(as_person("blair-sub", "blair@example.com")))

    assert found["closed_account_id"] is None and found["closed_account_name"] is None


def test_the_server_refuses_an_import_into_a_closed_account(client, db_session):
    old = chequing(db_session, "Old", is_active=False)
    refused(preview(client, account_id=old.id))
    row = {"transaction_date": today().isoformat(), "raw_payee": "X", "normalized_payee": "X", "amount": -1,
           "import_hash": "h1", "account_id": old.id}
    refused(client.post("/api/ingestion/commit", json={"account_id": old.id, "items": [row]}))
    refused(client.post("/api/ingestion/commit", json={
        "items": [{**row, "account_id": None, "source_account_key": "k"}],
        "accounts": [{"source_account_key": "k", "existing_account_id": old.id, "name": "Old", "type": "CHECKING"}],
    }))
    assert db_session.query(Transaction).count() == 0


def test_holdings_files_follow_the_same_rules(client, db_session):
    from tests.test_holdings_import import commit_payload, make_export, upload

    old = add_account(db_session, "Old TFSA", AccountType.TFSA, account_number_mask="*1234", is_active=False)

    first = upload(client, make_export()).json()
    account = first["holdings"]["account"]
    assert (account["matched_account_id"], account["closed_account_id"]) == (None, old.id)

    refused(upload(client, make_export(), account_id=old.id))
    payload = commit_payload(first)
    payload["account"]["existing_account_id"] = old.id
    refused(client.post("/api/ingestion/holdings/commit", json=payload))
    refused(client.post("/api/ingestion/holdings/compare", json={
        "account_id": old.id, "currency": "CAD", "positions": [], "cash": [],
    }))
    assert db_session.query(Holding).count() == 0


# ------------------------------------------------------------------ MCP


def test_mcp_upsert_and_import_follow_the_rules(home):
    token, mcp_client = home.alex_token, home.client
    account_id = home.account("M", AccountType.SAVINGS)
    ok(mcp_client, token, "upsert_account", account_id=account_id, current_balance=1)

    assert "can’t be closed yet" in error(mcp_client, token, "upsert_account", account_id=account_id, is_active=False)
    done = ok(mcp_client, token, "upsert_account", account_id=account_id, is_active=False, current_balance=0)
    assert (done["is_active"], done["closed_on"]) == (False, today().isoformat())

    rows = [{"date": today().isoformat(), "payee": "X", "amount": -1}]
    for dry_run in (True, False):
        assert CLOSED in error(
            mcp_client, token, "import_transactions", account_id=account_id, transactions=rows, dry_run=dry_run
        )
    assert CLOSED in error(
        mcp_client, token, "create_transaction",
        account_id=account_id, transaction_date=today().isoformat(), raw_payee="X", amount=-1,
    )
    assert ok(mcp_client, token, "upsert_account", account_id=account_id, is_active=True)["is_active"] is True
