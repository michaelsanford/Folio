"""The dashboard's "Needs attention" list: each kind at its edges, and who sees what."""
import json
import logging
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import select, text

from app.core import clock
from app.models.account import Account, AccountType
from app.models.category import Category
from app.models.loan_term import LoanTerm
from app.models.transaction import Transaction, TransactionSplit
from app.services.analytics import attention
from tests.b_query_counter import count_queries
from tests.test_account_visibility import household  # noqa: F401 - fixture
from tests.test_mcp_tools import _rpc, mcp_env  # noqa: F401 - fixture
from tests.test_people_and_roles import as_person, invited  # noqa: F401 - fixture

URL = "/api/analytics/attention"
TODAY = date(2026, 6, 16)


@pytest.fixture(autouse=True)
def frozen(monkeypatch):
    now = datetime.combine(TODAY, time(9), ZoneInfo("America/Toronto"))
    monkeypatch.setattr(clock, "now_local", lambda: now)


@pytest.fixture(autouse=True)
def report_failure(monkeypatch):
    """A part that breaks fails the test instead of being left out quietly.
    Returns the real reporter, for the test of what happens in the app."""
    real = attention._report_failure

    def reraise(part, exc):
        raise exc

    monkeypatch.setattr(attention, "_report_failure", reraise)
    return real


def close(db, row):
    """Once its history is in: nothing can be added to a closed account."""
    row.is_active = False
    db.commit()


def ago(days: int) -> date:
    return TODAY - timedelta(days=days)


def account(db, name="Chequing", type_=AccountType.CHECKING, balance=1000.0, **fields) -> Account:
    row = Account(name=name, type=type_, current_balance=balance, **fields)
    db.add(row)
    db.commit()
    return row


def txn(db, acc, day: date, amount=-5.0, payee="Shop", category_id=None, splits=None) -> Transaction:
    row = Transaction(
        account_id=acc.id, transaction_date=datetime.combine(day, time(12)),
        raw_payee=payee, normalized_payee=payee, amount=amount,
    )
    row.splits = [TransactionSplit(category_id=c, amount=a) for c, a in splits or [(category_id, amount)]]
    db.add(row)
    db.commit()
    return row


def category(db, name, **fields) -> str:
    row = Category(name=name, slug=name.lower().replace(" ", "-"), type=fields.pop("type", "EXPENSE"), **fields)
    db.add(row)
    db.commit()
    return row.id


def target(client, category_id, amount, month=6):
    res = client.post(
        f"/api/budgets/2026/{month}/items", json={"category_id": category_id, "planned_amount": amount}
    )
    assert res.status_code == 200, res.text


def loan(db, name="Mortgage", *, end: date, balance=200_000.0, months=60, amortization=300, **fields) -> Account:
    row = account(db, name, AccountType.MORTGAGE, balance, **fields)
    term(db, row, end.replace(year=end.year - months // 12), balance, months, amortization)
    return row


def term(db, acc, start: date, balance=200_000.0, months=60, amortization=300):
    db.add(LoanTerm(
        account_id=acc.id, start_date=start, balance_as_of_date=start,
        balance_as_of_cents=int(max(balance, 1000) * 100), interest_rate=5.0,
        term_months=months, amortization_months=amortization,
    ))
    db.commit()
    db.expire(acc, ["terms"])


def price_rise(db, acc, payee="Netflix", old=15.99, new=17.99, since=date(2026, 4, 17), later=True):
    for month in (1, 2, 3):
        txn(db, acc, since.replace(month=month), -old, payee)
    txn(db, acc, since, -new, payee)
    if later:
        txn(db, acc, since.replace(month=since.month + 1), -new, payee)


def bill(client, acc, amount, name="Big bill", days=10):
    res = client.post("/api/bills", json={
        "account_id": acc.id, "name": name, "category_id": None, "amount": amount,
        "cadence": "MONTHLY", "next_date": (TODAY + timedelta(days=days)).isoformat(),
    })
    assert res.status_code == 201, res.text


def items(client, kind=None, **params) -> list[dict]:
    res = client.get(URL, params=params)
    assert res.status_code == 200, res.text
    return [i for i in res.json()["items"] if kind in (None, i["kind"])]


def test_an_empty_household_has_nothing(client):
    assert client.get(URL).json() == {"items": [], "currency": "CAD"}


# ------------------------------------------------------------- stale accounts


@pytest.mark.parametrize("quiet, listed", [(44, False), (45, True), (200, True)])
def test_an_account_is_stale_after_45_days(client, db_session, quiet, listed):
    acc = account(db_session)
    txn(db_session, acc, ago(quiet + 30))
    txn(db_session, acc, ago(quiet))
    expected = [{
        "kind": "stale_account", "account_id": acc.id, "account_name": "Chequing",
        "last_date": ago(quiet).isoformat(), "days": quiet,
    }]
    assert items(client, "stale_account") == (expected if listed else [])


def test_which_accounts_can_be_stale(client, db_session):
    for type_ in (AccountType.CHECKING, AccountType.SAVINGS, AccountType.HISA,
                  AccountType.CREDIT_CARD, AccountType.LINE_OF_CREDIT,
                  AccountType.CASH, AccountType.TFSA, AccountType.MORTGAGE):
        txn(db_session, account(db_session, type_.value, type_), ago(90))
    txn(db_session, account(db_session, "Unused", balance=0), ago(90))
    closed = account(db_session, "Closed")
    txn(db_session, closed, ago(90))
    close(db_session, closed)
    account(db_session, "No history")
    ahead = account(db_session, "Dated ahead")
    txn(db_session, ahead, ago(90))
    txn(db_session, ahead, TODAY + timedelta(days=5))
    names = {i["account_name"] for i in items(client, "stale_account")}
    assert names == {"CHECKING", "SAVINGS", "HISA", "CREDIT_CARD", "LINE_OF_CREDIT"}


# ---------------------------------------------------------------- over budget


@pytest.mark.parametrize("spent, over", [(100, None), (100.99, None), (101, 1.0), (250, 150.0)])
def test_over_budget_starts_a_dollar_over(client, db_session, spent, over):
    food = category(db_session, "T Food")
    target(client, food, 100)
    txn(db_session, account(db_session), TODAY, -spent, category_id=food)
    expected = [] if over is None else [{
        "kind": "over_budget", "category_id": food, "category_name": "T Food",
        "spent": spent, "available": 100.0, "over": over,
    }]
    assert items(client, "over_budget") == expected


def test_spending_without_a_target_is_not_over_budget(client, db_session):
    food = category(db_session, "T Food")
    target(client, food, 0)
    other = category(db_session, "T Other")
    acc = account(db_session)
    txn(db_session, acc, TODAY, -50, category_id=food)
    txn(db_session, acc, TODAY, -50, category_id=other)
    assert items(client, "over_budget") == []


def test_a_target_carried_into_an_unsaved_month_counts(client, db_session):
    food = category(db_session, "T Food")
    target(client, food, 100, month=4)
    acc = account(db_session)
    txn(db_session, acc, date(2026, 5, 2), -900, category_id=food)
    txn(db_session, acc, TODAY, -120, category_id=food)
    (item,) = items(client, "over_budget")
    assert (item["available"], item["over"]) == (100.0, 20.0)


@pytest.mark.parametrize("spent, over", [(160, None), (161, 1.0)])
def test_what_rolled_over_is_available(client, db_session, spent, over):
    fund = category(db_session, "T Fund", is_rollover=True)
    target(client, fund, 100, month=5)
    acc = account(db_session)
    txn(db_session, acc, date(2026, 5, 2), -40, category_id=fund)
    txn(db_session, acc, TODAY, -spent, category_id=fund)
    found = items(client, "over_budget")
    assert [i["over"] for i in found] == ([] if over is None else [over])
    assert all(i["available"] == 160.0 for i in found)


# ---------------------------------------------------------------- loan terms


@pytest.mark.parametrize("days, listed", [(121, False), (120, True), (0, True), (-30, True)])
def test_a_term_ending_within_120_days_or_over(client, db_session, days, listed):
    end = TODAY + timedelta(days=days)
    mortgage = loan(db_session, end=end)
    expected = [{
        "kind": "term_ending", "account_id": mortgage.id, "account_name": "Mortgage",
        "end_date": end.isoformat(), "days": days,
    }]
    assert items(client, "term_ending") == (expected if listed else [])


@pytest.mark.parametrize("days", [30, -30])
def test_terms_with_nothing_to_renew(client, db_session, days):
    end = TODAY + timedelta(days=days)
    loan(db_session, "Paid off", end=end, balance=0)
    loan(db_session, "Repaid by the end", end=end, amortization=None)
    close(db_session, loan(db_session, "Closed", end=end))
    renewed = loan(db_session, "Renewed", end=end)
    term(db_session, renewed, end)
    account(db_session, "No terms", AccountType.MORTGAGE, 1000.0)
    assert items(client, "term_ending") == []


def test_a_balance_owed_well_after_the_term_shows_even_without_an_amortization(client, db_session):
    loan(db_session, end=TODAY - timedelta(days=45), amortization=None)
    assert [i["days"] for i in items(client, "term_ending")] == [-45]


# ----------------------------------------------------------------- shortfall


def test_a_shortfall_follows_the_forecast(client, db_session):
    acc = account(db_session, balance=100.0)
    bill(client, acc, 500)
    params = {"pay_cycle": "NONE", "days": 30}
    forecast = client.get("/api/budgets/forecast/cash-flow", params=params).json()
    assert items(client, "shortfall", **params) == [{
        "kind": "shortfall", "date": forecast["lowest_balance_date"],
        "first_date": (TODAY + timedelta(days=10)).isoformat(),
        "lowest_balance": forecast["lowest_projected_balance"],
    }]
    # The bill is past a shorter window, and pay before it covers it.
    assert items(client, "shortfall", pay_cycle="NONE", days=7) == []
    paid = {"pay_cycle": "MONTHLY", "pay_amount": 1000, "next_pay_date": (TODAY + timedelta(days=1)).isoformat()}
    assert items(client, "shortfall", **paid) == []


def test_no_shortfall_with_nothing_to_go_on(client, db_session):
    account(db_session, balance=-50.0)
    assert items(client, "shortfall") == []


@pytest.mark.parametrize("query", ["days=6", "days=181", "pay_cycle=WEEKLY", "next_pay_date=soon", "pay_amount=x"])
def test_the_forecast_parameters_are_checked(client, query):
    assert client.get(f"{URL}?{query}").status_code == 422


# ------------------------------------------------------------ price increases


@pytest.mark.parametrize("since, listed", [(ago(60), True), (ago(61), False)])
def test_a_price_increase_is_news_for_60_days(client, db_session, since, listed):
    acc = account(db_session)
    price_rise(db_session, acc, since=since)
    found = items(client, "price_increase")
    if not listed:
        assert found == []
        return
    (bill_row,) = client.get("/api/bills").json()["items"]
    assert found == [{
        "kind": "price_increase", "account_id": acc.id, "item_key": bill_row["item_key"], "name": "Netflix",
        "previous_amount": 15.99, "amount": 17.99, "currency": "CAD",
        "increased_on": since.isoformat(), "yearly_increase": 24.0,
    }]


def test_dismissed_and_stopped_bills_are_not_news(client, db_session):
    acc = account(db_session)
    price_rise(db_session, acc, "Dropped", later=False)
    price_rise(db_session, acc, "Netflix")
    (found,) = items(client, "price_increase")
    assert found["name"] == "Netflix"
    decided = client.post("/api/bills/decisions", json={
        "account_id": acc.id, "item_key": found["item_key"], "status": "DISMISSED",
    })
    assert decided.status_code == 200, decided.text
    assert items(client, "price_increase") == []


# ------------------------------------------------------------- uncategorized


def test_uncategorized_counts_what_the_ledger_filter_shows(client, db_session):
    food = category(db_session, "T Food")
    acc, other = account(db_session), account(db_session, "Savings", AccountType.SAVINGS)
    txn(db_session, acc, TODAY)
    txn(db_session, acc, TODAY, -10, splits=[(None, -4), (None, -6)])
    txn(db_session, acc, TODAY, -10, splits=[(food, -4), (None, -6)])
    txn(db_session, acc, TODAY, category_id=food)
    out = txn(db_session, acc, TODAY, -100)
    into = txn(db_session, other, TODAY, 100)
    out.transfer_transaction_id, into.transfer_transaction_id = into.id, out.id
    db_session.commit()
    total = client.get("/api/transactions", params={"is_uncategorized": True}).json()["total"]
    assert total == 4
    assert items(client, "uncategorized") == [{"kind": "uncategorized", "count": total}]


def test_nothing_uncategorized_is_left_out(client, db_session):
    txn(db_session, account(db_session), TODAY, category_id=category(db_session, "T Food"))
    assert items(client, "uncategorized") == []


# -------------------------------------------------------- order, roles, privacy


def one_of_each(client, db):
    """Two of most kinds, the less pressing one first."""
    acc = account(db, balance=100.0)
    for name, spent in (("T Small", 20), ("T Large", 90)):
        cat = category(db, name)
        target(client, cat, 10)
        txn(db, acc, TODAY, -spent, category_id=cat)
    loan(db, "Later", end=TODAY + timedelta(days=90))
    loan(db, "Sooner", end=TODAY + timedelta(days=20))
    loan(db, "Over", end=TODAY - timedelta(days=5))
    price_rise(db, acc, "Cheap", 10, 11)
    price_rise(db, acc, "Dear", 50, 80)
    for name, quiet in (("Quiet", 50), ("Quieter", 80)):
        txn(db, account(db, name), ago(quiet))
    bill(client, acc, 50_000)
    return acc


def test_the_most_pressing_come_first(client, db_session):
    one_of_each(client, db_session)
    found = items(client, pay_cycle="NONE")
    named = [(i["kind"], i.get("category_name") or i.get("account_name") or i.get("name")) for i in found]
    assert named == [
        ("shortfall", None),
        ("term_ending", "Over"),
        ("over_budget", "T Large"),
        ("over_budget", "T Small"),
        ("term_ending", "Sooner"),
        ("term_ending", "Later"),
        ("price_increase", "Dear"),
        ("price_increase", "Cheap"),
        ("stale_account", "Quieter"),
        ("stale_account", "Quiet"),
        ("uncategorized", None),
    ]


def test_a_viewer_can_read(as_person, db_session):
    as_person("owner-sub", "owner@example.com").get("/api/people/me")
    invited(db_session, "view-sub", "view@example.com", role="VIEWER")
    txn(db_session, account(db_session), TODAY)
    viewer = as_person("view-sub", "view@example.com")
    assert items(viewer) == [{"kind": "uncategorized", "count": 1}]


def test_others_see_nothing_of_hidden_accounts(as_person, db_session, household):  # noqa: F811
    food = category(db_session, "T Food")
    alex = as_person("alex-sub", "alex@example.com")
    target(alex, food, 10)
    for key, spent in (("Alex Savings", 30), ("Alex Secret", 500)):
        acc = db_session.get(Account, household[key])
        price_rise(db_session, acc, f"{key} stream")
        txn(db_session, acc, TODAY, -spent, category_id=food)
        bill(alex, acc, 90_000, name=f"{key} bill")
        txn(db_session, account(db_session, f"{key} quiet", visibility=acc.visibility), ago(90))
        quiet = db_session.scalars(select(Account).where(Account.name == f"{key} quiet")).one()
        quiet.owners = list(acc.owners)
        hidden = loan(db_session, f"{key} loan", end=TODAY, visibility=acc.visibility)
        hidden.owners = list(acc.owners)
        db_session.commit()

    mine = items(alex, pay_cycle="NONE")
    assert {i["kind"] for i in mine} == {
        "shortfall", "term_ending", "over_budget", "price_increase", "stale_account", "uncategorized"
    }

    blair = as_person("blair-sub", "blair@example.com")
    theirs = items(blair, pay_cycle="NONE")
    # Only the joint account's one transaction, and the Budget page's own total,
    # which counts totals-only spending and not private.
    assert theirs == [
        {"kind": "over_budget", "category_id": food, "category_name": "T Food",
         "spent": 30.0, "available": 10.0, "over": 20.0},
        {"kind": "stale_account", "account_id": household["Joint"], "account_name": "Joint",
         "last_date": "2026-02-01", "days": 135},
        {"kind": "uncategorized", "count": 1},
    ]
    budget = blair.get("/api/budgets/2026/6").json()
    assert [i["actual_amount"] for i in budget["items"] if i["category_id"] == food] == [30.0]


# ------------------------------------------------------------ failures, speed


def test_one_broken_part_leaves_the_others(client, db_session, monkeypatch, report_failure, caplog):
    def broken(db, today):
        # The database quotes the value back in its error message.
        db.execute(text("SELECT CAST(:value AS integer)"), {"value": " ".join(["Secret", "Payee"])})

    monkeypatch.setattr(attention, "_report_failure", report_failure)
    monkeypatch.setattr(attention, "_over_budget", broken)
    txn(db_session, account(db_session), ago(90))
    with caplog.at_level(logging.ERROR, logger="folio.attention"):
        found = items(client)
    # Both are read after the failed statement.
    assert [i["kind"] for i in found] == ["stale_account", "uncategorized"]
    assert "over_budget left out after DataError" in caplog.text
    assert "Secret Payee" not in caplog.text


def test_the_query_count_does_not_grow(client, db_session):
    acc = one_of_each(client, db_session)
    fund = category(db_session, "T Fund", is_rollover=True)
    target(client, fund, 100, month=5)

    def queries() -> int:
        db_session.expire_all()
        with count_queries(db_session) as statements:
            attention.get_attention(db_session, pay_cycle="NONE")
        return len(statements)

    before = queries()
    for n in range(5):
        more = account(db_session, f"More {n}")
        txn(db_session, more, ago(100))
        loan(db_session, f"Loan {n}", end=TODAY + timedelta(days=n))
        price_rise(db_session, acc, f"Stream {n}", 20 + n * 10, 25 + n * 10)
        cat = category(db_session, f"T More {n}", is_rollover=True)
        target(client, cat, 5)
        txn(db_session, more, TODAY, -50, category_id=cat)
    assert queries() == before


# ----------------------------------------------------------------------- MCP


def _tool(client, token, name, **arguments):
    res = _rpc(client, token, "tools/call", {"name": name, "arguments": arguments})
    return res.json()["result"]


def test_the_tool_gives_the_same_list(mcp_env, db_session):  # noqa: F811
    client, token, checking = mcp_env
    txn(db_session, checking, ago(60))
    result = _tool(client, token, "get_needs_attention")
    assert result.get("isError") is not True, result
    body = json.loads(result["content"][0]["text"])
    assert body == client.get(URL).json()
    assert [i["kind"] for i in body["items"]] == ["stale_account", "uncategorized"]


@pytest.mark.parametrize("arguments, message", [
    ({"year": 1999, "month": 1}, "Year must be 2000-2100."),
    ({"year": 2101, "month": 1}, "Year must be 2000-2100."),
    ({"month": 13}, "Month must be 1-12."),
    ({"month": 0}, "Month must be 1-12."),
    ({"year": 2026}, "Choose a month as well as a year."),
])
def test_the_summary_tool_bounds_the_month(mcp_env, arguments, message):  # noqa: F811
    client, token, _ = mcp_env
    result = _tool(client, token, "get_dashboard_summary", **arguments)
    assert result["isError"] is True and message in result["content"][0]["text"]
