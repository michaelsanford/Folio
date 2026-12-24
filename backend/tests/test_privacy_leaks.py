"""Things one household member does must not leak private data to the others."""
from datetime import UTC, date, datetime

import pytest

import app.services.investments.quote_fetcher as qf
from app.services.categorization.rule_learning import auto_learn_rule, auto_learn_rules_bulk
from app.models.account import Account, AccountType
from app.models.app_user import AppUser
from app.models.category import Category
from app.models.household import HouseholdMember
from app.models.investment import Holding, Lot, PriceQuote, Security
from app.models.rule import CategorizationRule
from app.models.transaction import Transaction, TransactionSplit
from tests.test_people_and_roles import as_person  # noqa: F401 - fixture


@pytest.fixture
def world(as_person, db_session):
    as_person("alex-sub", "alex@example.com").get("/api/people/me")
    as_person("blair-sub", "blair@example.com").get("/api/people/me")
    alex_m, blair_m = HouseholdMember(name="Alex"), HouseholdMember(name="Blair")
    db_session.add_all([alex_m, blair_m])
    db_session.flush()
    db_session.get(AppUser, "cognito:alex-sub").member_id = alex_m.id
    db_session.get(AppUser, "cognito:blair-sub").member_id = blair_m.id

    accounts = {}
    for name, visibility in (("Joint", None), ("Shared", "HOUSEHOLD"), ("Totals", "TOTALS"), ("Secret", "PRIVATE")):
        acc = Account(name=name, type=AccountType.INVESTMENT, visibility=visibility, current_balance=10.0)
        acc.owners = [alex_m]
        db_session.add(acc)
        db_session.flush()
        accounts[name] = acc.id
    cat = Category(name="Leak Test", slug="leak-test")
    db_session.add(cat)
    db_session.commit()
    return {"cat": cat.id, **accounts}


def _txn(db, account_id, payee):
    txn = Transaction(account_id=account_id, transaction_date=datetime(2026, 3, 1), raw_payee=payee, amount=-5.0)
    txn.splits.append(TransactionSplit(amount=-5.0))
    db.add(txn)
    db.commit()
    return txn.id


def _patterns(db):
    return {r.pattern.upper() for r in db.query(CategorizationRule)}


def _learned(db, word):
    return any(word in p for p in _patterns(db))


# --------------------------------------------------------------- rule learning

def test_creating_a_transaction_on_a_private_account_learns_no_rule(as_person, world, db_session):
    alex = as_person("alex-sub", "alex@example.com")
    for name, payee in (("Secret", "ZEBRATHERAPY CLINIC"), ("Totals", "QUOKKAFINANCE LTD")):
        r = alex.post("/api/transactions", json={
            "account_id": world[name], "transaction_date": "2026-03-01T00:00:00", "raw_payee": payee,
            "amount": -20.0, "splits": [{"category_id": world["cat"], "amount": -20.0}],
        })
        assert r.status_code == 201, r.text
    assert not _learned(db_session, "ZEBRATHERAPY")
    assert not _learned(db_session, "QUOKKAFINANCE")

    r = alex.post("/api/transactions", json={
        "account_id": world["Joint"], "transaction_date": "2026-03-01T00:00:00", "raw_payee": "NARWHALCAFE DOWNTOWN",
        "amount": -20.0, "splits": [{"category_id": world["cat"], "amount": -20.0}],
    })
    assert r.status_code == 201
    assert _learned(db_session, "NARWHALCAFE")


def test_updating_and_batch_categorizing_private_transactions_learns_no_rule(as_person, world, db_session):
    alex = as_person("alex-sub", "alex@example.com")
    t1 = _txn(db_session, world["Secret"], "OKAPILAWYERS 99")
    t2 = _txn(db_session, world["Secret"], "PANGOLINPHARMA 12")

    r = alex.put(f"/api/transactions/{t1}", json={"splits": [{"category_id": world["cat"], "amount": -5.0}]})
    assert r.status_code == 200, r.text
    r = alex.post("/api/transactions/batch-categorize", json={"transaction_ids": [t2], "category_id": world["cat"], "create_rule": True})
    assert r.status_code == 200
    assert not _learned(db_session, "OKAPILAWYERS")
    assert not _learned(db_session, "PANGOLINPHARMA")


def test_other_members_cannot_read_a_rule_for_a_private_payee(as_person, world, db_session):
    alex = as_person("alex-sub", "alex@example.com")
    alex.post("/api/transactions", json={
        "account_id": world["Secret"], "transaction_date": "2026-03-01T00:00:00", "raw_payee": "LYNXCOUNSELLING 5",
        "amount": -20.0, "splits": [{"category_id": world["cat"], "amount": -20.0}],
    })
    blair = as_person("blair-sub", "blair@example.com")
    assert "LYNXCOUNSELLING" not in str(blair.get("/api/rules").json()).upper()


def test_learning_helpers_skip_non_household_accounts_and_keep_household_ones(world, db_session):
    cat = world["cat"]
    assert auto_learn_rule(db_session, "GECKOBANK 1", cat, account_id=world["Secret"]) is None
    assert auto_learn_rule(db_session, "GECKOBANK 2", cat, account_id=world["Totals"]) is None
    assert auto_learn_rule(db_session, "IGUANAMART 1", cat, account_id=world["Shared"]) is not None
    assert auto_learn_rule(db_session, "IGUANAMART 2", cat, account_id=None) is not None
    db_session.commit()
    assert not _learned(db_session, "GECKOBANK")

    auto_learn_rules_bulk(db_session, {
        ("MANATEEPRIVATE 1", None): (cat, "Manateeprivate", None, world["Secret"]),
        ("MANATEEOPEN 1", None): (cat, "Manateeopen", None, world["Joint"]),
        ("MANATEELEGACY 1", None): (cat, "Manatee legacy", None),
    })
    db_session.commit()
    assert not _learned(db_session, "MANATEEPRIVATE")
    assert _learned(db_session, "MANATEEOPEN")
    assert _learned(db_session, "MANATEE")


def test_import_commit_skips_learning_from_private_accounts(as_person, world, db_session):
    alex = as_person("alex-sub", "alex@example.com")
    body = {
        "account_id": world["Secret"],
        "items": [{
            "transaction_date": "2026-03-02", "import_hash": "h-wombat", "raw_payee": "WOMBATTHERAPY 77", "normalized_payee": "Wombat",
            "amount": -30.0, "category_id": world["cat"], "account_id": world["Secret"],
        }],
    }
    r = alex.post("/api/ingestion/commit", json=body)
    assert r.status_code in (200, 201), r.text
    assert db_session.query(Transaction).filter(Transaction.raw_payee == "WOMBATTHERAPY 77").count() == 1
    assert not _learned(db_session, "WOMBATTHERAPY")


# ------------------------------------------------------------ securities list

def test_securities_list_hides_tickers_held_only_in_hidden_accounts(as_person, world, db_session):
    shared_sec = Security(symbol="SHARED1", name="Shared")
    secret_sec = Security(symbol="SECRET1", name="Secret")
    both_sec = Security(symbol="BOTH1", name="Both")
    orphan = Security(symbol="ORPHAN1", name="Nobody holds")
    db_session.add_all([shared_sec, secret_sec, both_sec, orphan])
    db_session.flush()
    db_session.add_all([
        Holding(account_id=world["Joint"], security_id=shared_sec.id),
        Holding(account_id=world["Secret"], security_id=secret_sec.id),
        Holding(account_id=world["Totals"], security_id=both_sec.id),
        Holding(account_id=world["Shared"], security_id=both_sec.id),
    ])
    db_session.commit()

    blair = {s["symbol"] for s in as_person("blair-sub", "blair@example.com").get("/api/investments/securities").json()}
    assert blair == {"SHARED1", "BOTH1", "ORPHAN1"}

    alex = {s["symbol"] for s in as_person("alex-sub", "alex@example.com").get("/api/investments/securities").json()}
    assert {"SHARED1", "SECRET1", "BOTH1", "ORPHAN1"} <= alex


@pytest.fixture
def held(world, db_session):
    """SECRET1 is held only in Alex's private account, SHARED1 in the joint one."""
    for symbol, account in (("SHARED1", "Joint"), ("SECRET1", "Secret")):
        sec = Security(symbol=symbol, currency="USD")
        db_session.add(sec)
        db_session.flush()
        holding = Holding(account_id=world[account], security_id=sec.id)
        db_session.add(holding)
        db_session.flush()
        db_session.add(Lot(holding_id=holding.id, trade_date=date(2025, 1, 2), quantity=1, cost_basis_cents=100))
        db_session.add(PriceQuote(security_id=sec.id, as_of_date=date(2026, 1, 5), price_cents=1000, source="YAHOO"))
    db_session.commit()
    return world


def test_prices_leave_out_symbols_held_only_in_hidden_accounts(as_person, held):
    blair = as_person("blair-sub", "blair@example.com")
    assert {p["symbol"] for p in blair.get("/api/investments/prices").json()} == {"SHARED1"}
    assert blair.get("/api/investments/prices?symbol=SECRET1").json() == []
    alex = as_person("alex-sub", "alex@example.com")
    assert {p["symbol"] for p in alex.get("/api/investments/prices").json()} == {"SHARED1", "SECRET1"}


@pytest.mark.parametrize("outcome", ["updated", "failed", "recent", "manual"])
def test_refreshing_prices_does_not_name_hidden_holdings(as_person, held, db_session, monkeypatch, outcome):
    fetched = []

    def quote(symbol, *args, **kwargs):
        fetched.append(symbol)
        if outcome == "failed":
            return None, "not found"
        return qf.Quote(symbol=symbol, price=12.0, source="YAHOO", quoted_at=datetime.now(UTC), timezone="America/New_York"), None

    monkeypatch.setattr(qf, "fetch_yahoo_quote", quote)
    monkeypatch.setattr(qf, "fetch_tmx_quote", lambda *a, **k: (None, "not found"))
    monkeypatch.setattr(qf, "fetch_boc_usdcad_rate", lambda *a, **k: None)
    monkeypatch.setattr(qf, "should_fetch", lambda *a, **k: True)
    if outcome in ("recent", "manual"):
        today = datetime.now(UTC)
        for sec in db_session.query(Security):
            db_session.add(PriceQuote(
                security_id=sec.id, as_of_date=today.date(), price_cents=1000,
                source="MANUAL" if outcome == "manual" else "YAHOO", fetched_at=today,
            ))
        db_session.commit()

    res = as_person("blair-sub", "blair@example.com").post("/api/investments/quotes/fetch-automated", json=None)
    assert res.status_code == 200, res.text
    body = res.json()
    assert "SECRET1" not in res.text
    assert "SHARED1" in res.text
    assert body["updated_count"] + body["failed_count"] + body["skipped_count"] == 1
    if outcome == "updated":
        # Still refreshed for the person who holds it.
        assert "SECRET1" in fetched
        secret = db_session.query(Security).filter(Security.symbol == "SECRET1").one()
        assert db_session.query(PriceQuote).filter(PriceQuote.security_id == secret.id, PriceQuote.price_cents == 1200).count() == 1


# ------------------------------------------------------------------- PDF pages

class _FakePage:
    def __init__(self, visited):
        self.visited = visited

    def extract_text(self):
        return ""

    def extract_tables(self):
        self.visited.append(self)
        return []


class _FakePdf:
    def __init__(self, count):
        self.visited = []
        self.pages = [_FakePage(self.visited) for _ in range(count)]

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def _parse_fake_pdf(monkeypatch, db_session, count):
    import pdfplumber

    from app.services.ingestion import pdf_parser

    opened = _FakePdf(count)
    monkeypatch.setattr(pdfplumber, "open", lambda *_a, **_k: opened)
    return pdf_parser.parse_pdf_content(db_session, None, b"%PDF", "big.pdf"), opened


def test_pdf_with_too_many_pages_reads_only_the_cap_and_says_so(monkeypatch, db_session):
    from app.services.ingestion.pdf_parser import MAX_PDF_PAGES

    assert MAX_PDF_PAGES == 200
    preview, pdf = _parse_fake_pdf(monkeypatch, db_session, MAX_PDF_PAGES + 50)
    assert len(pdf.visited) == MAX_PDF_PAGES
    messages = [e.message for e in preview.row_errors]
    assert len(messages) == 1
    assert f"first {MAX_PDF_PAGES}" in messages[0]
    assert "pdfplumber" not in messages[0].lower()


def test_pdf_within_the_cap_reports_nothing_extra(monkeypatch, db_session):
    preview, _ = _parse_fake_pdf(monkeypatch, db_session, 3)
    assert preview.row_errors == []
