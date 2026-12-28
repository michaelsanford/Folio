"""analyze_spending and import_transactions, called over JSON-RPC like a real client."""
from __future__ import annotations

import json
from datetime import date, datetime, timezone
from decimal import Decimal
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.core.actor import Actor
from app.core.config import settings
from app.core.database import get_db
from app.core.household import current_household_id
from app.core.security import require_auth
from app.main import app, mount_mcp_routes
from app.mcp.tools.imports import MAX_IMPORT_ROWS
from app.models.account import Account, AccountType, AccountVisibility
from app.models.app_user import AppRole, AppUser, AppUserStatus
from app.models.category import Category, CategoryType
from app.models.fx_rate import FxRate
from app.models.household import HouseholdMember
from app.models.period_closure import PeriodClosure
from app.models.rule import CategorizationRule
from app.models.snapshot import AccountBalanceSnapshot
from app.models.tag import Tag, TransactionTag
from app.models.transaction import Transaction, TransactionSplit
from app.services.mcp.oauth_service import create_pat

HEADERS = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}


def _now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _call(client, token, name, **arguments) -> dict:
    res = client.post(
        "/mcp",
        headers={**HEADERS, "Authorization": f"Bearer {token}"},
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        },
    )
    assert res.status_code == 200, res.text
    return res.json()["result"]


def ok(client, token, name, **arguments) -> dict:
    result = _call(client, token, name, **arguments)
    assert result.get("isError") is not True, result
    return json.loads(result["content"][0]["text"])


def error(client, token, name, **arguments) -> str:
    result = _call(client, token, name, **arguments)
    assert result["isError"] is True, result
    return result["content"][0]["text"]


@pytest.fixture
def home(db_session, monkeypatch, tmp_path):
    """Alex owns one account of each visibility; Blair owns nothing. Both are signed in."""
    monkeypatch.setattr(settings, "FOLIO_MCP_ENABLED", True)
    monkeypatch.setattr(settings, "FOLIO_PUBLIC_URL", "")
    monkeypatch.setattr(settings, "FOLIO_ORIGIN_VERIFY_SECRET", "")
    monkeypatch.setattr(settings, "UPLOAD_DIR", tmp_path / "uploads")
    mount_mcp_routes(app)

    db = db_session
    alex, blair = HouseholdMember(name="Alex"), HouseholdMember(name="Blair")
    db.add_all([alex, blair])
    db.flush()

    def token_for(key, role, member, scopes=("mcp:read", "mcp:write")):
        if db.get(AppUser, key) is None:
            db.add(AppUser(
                user_key=key, email=f"{key}@example.com", display_name=key, role=role.value,
                status=AppUserStatus.ACTIVE.value, member_id=member.id, created_at=_now(),
            ))
            db.commit()
        actor = Actor(
            user_key=key, role=role.value, status=AppUserStatus.ACTIVE.value, member_id=member.id, local=False
        )
        return create_pat(db, actor, label="t", scopes=list(scopes), expires_in_days=30)["token"]

    def account(name, type_=AccountType.CHECKING, visibility=None, **kwargs):
        acc = Account(name=name, type=type_, visibility=visibility, current_balance=0, **kwargs)
        acc.owners = [alex]
        db.add(acc)
        db.commit()
        return acc.id

    def txn(account_id, when, payee, *splits, member=None, **kwargs):
        """``splits`` are (category id or None, amount)."""
        row = Transaction(
            account_id=account_id, transaction_date=when, raw_payee=payee, normalized_payee=payee,
            amount=sum(Decimal(str(amount)) for _, amount in splits),
            assigned_member_id=member.id if member else None, **kwargs,
        )
        row.splits = [TransactionSplit(category_id=c, amount=amount) for c, amount in splits]
        db.add(row)
        db.commit()
        return row

    def category(name, type_):
        cat = Category(name=name, slug=name.lower().replace(" ", "-"), type=type_)
        db.add(cat)
        db.commit()
        return cat.id

    cats = SimpleNamespace(
        food=category("T Food", CategoryType.EXPENSE),
        fun=category("T Fun", CategoryType.EXPENSE),
        pay=category("T Pay", CategoryType.INCOME),
        move=category("T Move", CategoryType.TRANSFER),
    )

    def override_get_db():
        yield db

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[require_auth] = lambda: {"sub": "test-owner"}
    try:
        with TestClient(app) as client:
            yield SimpleNamespace(
                db=db, client=client, alex=alex, blair=blair, cats=cats, account=account, txn=txn,
                joint=account("Joint"),
                alex_token=token_for("cognito:alex", AppRole.OWNER, alex),
                blair_token=token_for("cognito:blair", AppRole.MEMBER, blair),
                blair_read_token=token_for("cognito:blair", AppRole.MEMBER, blair, scopes=("mcp:read",)),
            )
    finally:
        app.dependency_overrides.clear()


# ------------------------------------------------------------------- analyze_spending


MARCH = {"start_date": "2026-03-01", "end_date": "2026-03-31"}
GROUPINGS = ["category", "payee", "member", "account", "month"]


@pytest.fixture
def busy_march(home):
    """One of everything the dashboard treats specially."""
    c, db = home.cats, home.db
    db.add(FxRate(currency="USD", rate=Decimal("1.3777"), as_of_date=date(2026, 3, 1), source="t"))
    db.commit()
    usd = home.account("US Card", AccountType.CREDIT_CARD, currency="USD")
    old = home.account("Old Account")
    savings = home.account("Savings", AccountType.SAVINGS)
    j = home.joint

    home.txn(j, datetime(2026, 3, 1), "Grocer", (c.food, -100.10), member=home.alex)
    home.txn(j, datetime(2026, 3, 31, 23, 59, 59), "Late Shop", (c.food, -20.00), member=home.blair)
    home.txn(j, datetime(2026, 3, 5), "Megastore", (c.food, -30.00), (c.fun, -12.34))
    home.txn(j, datetime(2026, 3, 6), "Grocer", (c.food, 15.00))  # refund
    home.txn(j, datetime(2026, 3, 7), "Mystery out", (None, -7.77))
    home.txn(j, datetime(2026, 3, 8), "Mystery in", (None, 9.99))
    home.txn(j, datetime(2026, 3, 9), "Employer", (c.pay, 3000.00))
    home.txn(j, datetime(2026, 3, 10), "Employer", (c.pay, -50.00))  # clawback
    home.txn(j, datetime(2026, 3, 11), "Card payment", (c.move, -500.00))
    out = home.txn(j, datetime(2026, 3, 12), "To savings", (c.food, -400.00))
    into = home.txn(savings, datetime(2026, 3, 12), "From chequing", (None, 400.00))
    out.transfer_transaction_id, into.transfer_transaction_id = into.id, out.id
    db.commit()
    home.txn(old, datetime(2026, 3, 13), "Closed bank fee", (c.fun, -11.00))
    db.get(Account, old).is_active = False  # Nothing moves in a closed account: closed after its last row.
    db.commit()
    # Odd cents, so converting by payee and by category round differently.
    for day, (cat, amount) in enumerate([(c.food, -1.01), (c.fun, -1.03), (c.food, -2.05), (None, -0.33)], 14):
        home.txn(usd, datetime(2026, 3, day), f"US shop {day}", (cat, amount))
    home.txn(j, datetime(2026, 2, 28, 23, 59), "February", (c.food, -1000.00))
    home.txn(j, datetime(2026, 4, 1), "April", (c.food, -2000.00))
    return home


def _reconciles(result):
    other = result["other"] or {"total": 0, "transaction_count": 0}
    parts = [g["total"] for g in result["groups"]] + [other["total"], result["rounding_adjustment"]]
    assert sum(Decimal(str(p)) for p in parts) == Decimal(str(result["total"]))


@pytest.mark.parametrize("group_by", GROUPINGS)
def test_totals_agree_with_the_dashboard(busy_march, group_by):
    h = busy_march
    flow = ok(h.client, h.alex_token, "get_dashboard_summary", year=2026, month=3)["monthly_cash_flow"]
    assert flow["total_expenses"] > 0 and flow["total_income"] > 0
    # March is over: the whole of February, February 28 included.
    assert (flow["previous"]["start"], flow["previous"]["end"]) == ("2026-02-01", "2026-02-28")
    assert flow["previous"]["total_expenses"] == 1000.0
    for kind, expected in (("expense", flow["total_expenses"]), ("income", flow["total_income"])):
        for limit in (1, 200):
            result = ok(
                h.client, h.alex_token, "analyze_spending", group_by=group_by, kind=kind, limit=limit, **MARCH
            )
            assert result["total"] == expected
            assert result["scope"] == "detail"
            _reconciles(result)


def test_category_groups_match_the_dashboard_categories(busy_march):
    h = busy_march
    dash = ok(h.client, h.alex_token, "get_dashboard_summary", year=2026, month=3)["category_spending"]
    result = ok(h.client, h.alex_token, "analyze_spending", group_by="category", **MARCH)
    assert {g["id"]: g["total"] for g in result["groups"]} == {c["category_id"]: c["amount"] for c in dash}
    # The Megastore split counts once in each category but once overall.
    assert result["transaction_count"] == sum(g["transaction_count"] for g in result["groups"]) - 1


def test_filters_grouping_and_limit(busy_march):
    h = busy_march

    def run(**kwargs):
        return ok(h.client, h.alex_token, "analyze_spending", **{**MARCH, "group_by": "payee", **kwargs})

    fun = run(category_id=h.cats.fun, account_id=h.joint)
    assert [(g["label"], g["total"]) for g in fun["groups"]] == [("Megastore", 12.34)]
    assert fun["groups"][0]["share_percent"] == 100.0

    grocer = next(g for g in run(limit=200)["groups"] if g["label"] == "Grocer")
    assert (grocer["total"], grocer["transaction_count"]) == (85.10, 2)

    assert run(member_id=h.alex.id)["total"] == 85.10 + 15
    members = {g["label"]: g["total"] for g in run(group_by="member", account_id=h.joint)["groups"]}
    assert members == {"Alex": 100.10, "Blair": 20.0, "Unassigned": 35.11}
    assert run(member_id="unassigned", account_id=h.joint)["total"] == 35.11
    assert run(category_id="uncategorized", account_id=h.joint)["total"] == 7.77

    capped = run(limit=2)
    assert len(capped["groups"]) == 2
    assert capped["other"]["group_count"] >= 5
    assert capped["other"]["transaction_count"] + sum(
        g["transaction_count"] for g in capped["groups"]
    ) == capped["transaction_count"]


def test_tags_group_and_filter(busy_march):
    h = busy_march
    grocer = h.db.query(Transaction).filter(Transaction.raw_payee == "Grocer", Transaction.transaction_date == datetime(2026, 3, 1)).first()
    home_id = current_household_id(h.db)
    trip, claim = (Tag(name=n, name_key=n.lower(), household_id=home_id) for n in ("Trip", "Claim"))
    h.db.add_all([trip, claim])
    h.db.flush()
    h.db.add_all([TransactionTag(transaction_id=grocer.id, tag_id=t.id, household_id=home_id) for t in (trip, claim)])
    h.db.commit()

    plain = ok(h.client, h.alex_token, "analyze_spending", **MARCH)
    assert "groups_overlap" not in plain and "previous_total" not in plain

    tags = ok(h.client, h.alex_token, "analyze_spending", group_by="tag", **MARCH)
    assert tags["groups_overlap"] is True and tags["total"] == plain["total"]
    assert tags["rounding_adjustment"] == 0
    by_label = {g["label"]: g["total"] for g in tags["groups"]}
    assert by_label["Trip"] == by_label["Claim"] == 100.10
    assert Decimal(str(by_label["Untagged"])) == Decimal(str(plain["total"])) - Decimal("100.10")

    for tag in ("TRIP", trip.id):
        assert ok(h.client, h.alex_token, "analyze_spending", tag=tag, **MARCH)["total"] == 100.10
    assert "Tag not found" in error(h.client, h.alex_token, "analyze_spending", tag="nope", **MARCH)


@pytest.mark.parametrize("compare_to", ["previous_year", "previous_period"])
def test_compare_to_matches_the_report(busy_march, compare_to):
    h = busy_march
    result = ok(h.client, h.alex_token, "analyze_spending", compare_to=compare_to, **MARCH)
    report = h.client.get(
        "/api/analytics/report",
        params={"start": "2026-03-01", "end": "2026-03-31", "compare": compare_to},
    ).json()
    keys = ("total", "previous_total", "previous_start", "previous_end", "previous_has_records")
    assert {k: result[k] for k in keys} == {k: report[k] for k in keys}
    assert [(g["id"], g["total"], g["previous_total"]) for g in result["groups"]] == [
        (g["id"], g["total"], g["previous_total"]) for g in report["groups"]
    ]


def test_compare_by_month_matches_by_position(busy_march):
    h = busy_march
    result = ok(
        h.client, h.alex_token, "analyze_spending", group_by="month", compare_to="previous_period",
        start_date="2026-03-01", end_date="2026-04-30", account_id=h.joint,
    )
    assert [(g["id"], g["total"], g["previous_month"], g["previous_total"]) for g in result["groups"]][1] == (
        "2026-04", 2000.0, "2026-02", 1000.0
    )
    assert result["previous_total"] == 1000.0


def test_date_range_is_inclusive_and_months_break_down(busy_march):
    h = busy_march
    args = {"start_date": "2026-02-28", "end_date": "2026-04-01", "account_id": h.joint, "category_id": h.cats.food}
    months = ok(h.client, h.alex_token, "analyze_spending", group_by="month", **args)
    assert [(g["id"], g["total"]) for g in months["groups"]] == [
        ("2026-02", 1000.0), ("2026-03", 135.10), ("2026-04", 2000.0)
    ]
    food = ok(h.client, h.alex_token, "analyze_spending", group_by="category", by_month=True, **args)["groups"][0]
    assert [(m["month"], m["total"]) for m in food["months"]] == [
        ("2026-02", 1000.0), ("2026-03", 135.10), ("2026-04", 2000.0)
    ]
    one_day = ok(
        h.client, h.alex_token, "analyze_spending", start_date="2026-03-31", end_date="2026-03-31", group_by="payee"
    )
    assert [g["label"] for g in one_day["groups"]] == ["Late Shop"]


def test_analysis_refuses_bad_input(home):
    c, t = home.client, home.alex_token
    assert "on or after" in error(c, t, "analyze_spending", start_date="2026-03-02", end_date="2026-03-01")
    assert "1900" in error(c, t, "analyze_spending", start_date="2026-03-02", end_date="9999-12-31")
    assert "Account not found" in error(c, t, "analyze_spending", account_id="nope", **MARCH)
    assert "Category not found" in error(c, t, "analyze_spending", category_id="nope", **MARCH)
    assert "member not found" in error(c, t, "analyze_spending", member_id="nope", **MARCH)
    assert "Transfer categories" in error(c, t, "analyze_spending", category_id=home.cats.move, **MARCH)
    error(c, t, "analyze_spending", start_date="yesterday", end_date="2026-03-01")


def test_empty_range(home):
    result = ok(home.client, home.alex_token, "analyze_spending", **MARCH)
    assert (result["total"], result["transaction_count"], result["groups"]) == (0.0, 0, [])


def test_analysis_reveals_nothing_from_hidden_or_totals_only_accounts(home):
    c = home.cats
    hidden = {
        "TOTALS": home.account("Alex Totals", visibility=AccountVisibility.TOTALS.value),
        "PRIVATE": home.account("Alex Private", visibility=AccountVisibility.PRIVATE.value),
    }
    home.txn(home.joint, datetime(2026, 3, 1), "Shared shop", (c.food, -10.00), member=home.alex)

    def everything():
        """Every answer Blair can get, whole month and the single day of the hidden rows."""
        out = []
        for group_by in GROUPINGS:
            for kind in ("expense", "income"):
                for dates in (MARCH, {"start_date": "2026-03-15", "end_date": "2026-03-15"}):
                    for extra in ({}, {"category_id": c.food}, {"member_id": home.alex.id}, {"limit": 1}):
                        out.append(ok(
                            home.client, home.blair_token, "analyze_spending",
                            group_by=group_by, kind=kind, by_month=True, **dates, **extra,
                        ))
        return out

    before = everything()
    for visibility, account_id in hidden.items():
        home.txn(account_id, datetime(2026, 3, 15), f"SECRET {visibility}", (c.food, -77.00), member=home.alex)
        home.txn(account_id, datetime(2026, 3, 15), f"SECRET PAY {visibility}", (c.pay, 88.00), member=home.alex)
    assert everything() == before

    # A hidden account's id is refused exactly like one that does not exist.
    missing = error(home.client, home.blair_token, "analyze_spending", account_id="nope", **MARCH)
    for account_id in hidden.values():
        assert error(home.client, home.blair_token, "analyze_spending", account_id=account_id, **MARCH) == missing

    # The dashboard does count the totals-only account; its owner sees both.
    dash = ok(home.client, home.blair_token, "get_dashboard_summary", year=2026, month=3)
    assert dash["monthly_cash_flow"]["total_expenses"] == 87.0
    assert ok(home.client, home.alex_token, "analyze_spending", **MARCH)["total"] == 164.0


def test_spending_service_stays_in_detail_scope_inside_a_totals_scope(home):
    from app.core.visibility import clear_viewer, set_viewer, totals_scope
    from app.services.analytics.spending import analyze_spending

    totals = home.account("Alex Totals", visibility=AccountVisibility.TOTALS.value)
    home.txn(totals, datetime(2026, 3, 15), "SECRET", (home.cats.food, -77.00))
    set_viewer(home.blair.id, unrestricted=False)
    try:
        with totals_scope():
            result = analyze_spending(home.db, date(2026, 3, 1), date(2026, 3, 31), "payee")
    finally:
        clear_viewer()
    assert result["total"] == 0


# ---------------------------------------------------------------- import_transactions


def _row(day="2026-05-01", payee="CORNER CAFE #12", amount=-4.50, **kwargs):
    return {"date": day, "payee": payee, "amount": amount, **kwargs}


def _statuses(result):
    return [r["status"] for r in result["rows"]]


def _count(home, account_id=None):
    return home.db.query(Transaction).filter(Transaction.account_id == (account_id or home.joint)).count()


def _close_2024(home):
    home.db.add(PeriodClosure(
        year=2024, closed_through=date(2024, 12, 31), closed_by="cognito:alex", closed_at=_now()
    ))
    home.db.commit()


def _upload_and_commit(home, name, content):
    """The app's own statement import, start to finish."""
    preview = home.client.post(
        "/api/ingestion/upload-preview", data={"account_id": home.joint}, files={"file": (name, content)}
    )
    assert preview.status_code == 200, preview.text
    items = preview.json()["items"]
    committed = home.client.post(
        "/api/ingestion/commit",
        json={"account_id": home.joint, "statement_file_id": preview.json()["file_id"], "items": items},
    )
    assert committed.status_code == 200, committed.text
    return items, committed.json()


def test_tool_schema_and_annotations(home):
    res = home.client.post(
        "/mcp",
        headers={**HEADERS, "Authorization": f"Bearer {home.alex_token}"},
        json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
    )
    tools = {t["name"]: t for t in res.json()["result"]["tools"]}
    assert tools["analyze_spending"]["annotations"]["readOnlyHint"] is True
    assert "detail" in tools["analyze_spending"]["description"]
    imports = tools["import_transactions"]
    assert imports["annotations"]["readOnlyHint"] is False
    assert imports["annotations"]["destructiveHint"] is False
    assert imports["inputSchema"]["properties"]["dry_run"]["default"] is True
    assert imports["inputSchema"]["properties"]["transactions"]["maxItems"] == MAX_IMPORT_ROWS
    row = imports["inputSchema"]["$defs"]["ImportRow"]
    assert set(row["required"]) == {"date", "payee", "amount"}


def test_dry_run_reports_every_status_and_changes_nothing(home):
    _close_2024(home)
    ok(home.client, home.blair_token, "import_transactions", account_id=home.joint, transactions=[_row()], dry_run=False)
    home.txn(home.joint, datetime(2026, 5, 2), "Typed by hand", (None, -9.00))
    models = (Transaction, TransactionSplit, CategorizationRule, AccountBalanceSnapshot, Account)

    def state():
        home.db.expire_all()
        return [home.db.query(m).count() for m in models], home.db.get(Account, home.joint).current_balance_cents

    before = state()
    result = ok(
        home.client, home.blair_read_token, "import_transactions",
        account_id=home.joint,
        transactions=[
            _row(),
            _row("2026-05-02", "BAKERY", -9.00),
            _row("2024-12-31", "OLD", -1.00),
            _row("2026-13-01"),
            _row("2026-05-03", "NEW SHOP", -3.00, category_id=home.cats.food),
        ],
    )
    assert _statuses(result) == ["duplicate", "possible_duplicate", "closed_year", "invalid", "new"]
    assert result["dry_run"] is True and result["would_import_count"] == 1
    assert "Typed by hand" in result["rows"][1]["detail"]
    assert state() == before


def test_committing_needs_write_access(home):
    args = {"account_id": home.joint, "transactions": [_row()], "dry_run": False}
    assert "read-only" in error(home.client, home.blair_read_token, "import_transactions", **args)
    assert _count(home) == 0


def test_commit_imports_once_and_updates_the_balance(home):
    rows = [
        _row(category_id=home.cats.food, notes="Latte"),
        _row(),  # a second, identical purchase
        _row("2026-05-02", "EMPLOYER", 100.00),
    ]
    args = {"account_id": home.joint, "transactions": rows, "dry_run": False}
    first = ok(home.client, home.blair_token, "import_transactions", **args)
    assert first["imported_count"] == 3 and _statuses(first) == ["imported"] * 3
    assert first["account_balance"] == 91.00
    saved = home.db.query(Transaction).filter(Transaction.notes == "Latte").one()
    assert saved.splits[0].category_id == home.cats.food
    assert saved.created_by == "cognito:blair"

    again = ok(home.client, home.blair_token, "import_transactions", **args)
    assert again["imported_count"] == 0 and again["skipped_duplicate_count"] == 3
    assert again["account_balance"] == 91.00
    assert _count(home) == 3


def test_card_spending_is_negative_and_raises_the_amount_owed(home):
    card = home.account("Visa", AccountType.CREDIT_CARD)
    args = {"transactions": [_row(amount=-50.00)], "dry_run": False}
    result = ok(home.client, home.alex_token, "import_transactions", account_id=card, **args)
    assert result["account_balance"] == 50.00
    spent = ok(home.client, home.alex_token, "analyze_spending", start_date="2026-05-01", end_date="2026-05-01")
    assert spent["total"] == 50.00


CSV = b"Date,Description,Amount\n2026-05-01,CORNER CAFE #12,-4.50\n2026-05-01,CORNER CAFE #12,-4.50\n2026-05-02,BAKERY,-9.00\n"
CSV_ROWS = [_row(), _row(), _row("2026-05-02", "BAKERY", -9.00)]
OFX = b"""OFXHEADER:100
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>CAD
<BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260501<TRNAMT>-4.50<FITID>FIT-1<NAME>CORNER CAFE #12</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260501<TRNAMT>-4.50<FITID>FIT-2<NAME>CORNER CAFE #12</STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>
"""
OFX_ROWS = [_row(reference="FIT-1"), _row(reference="FIT-2")]


@pytest.mark.parametrize(("name", "content", "rows"), [("s.csv", CSV, CSV_ROWS), ("s.ofx", OFX, OFX_ROWS)])
def test_file_then_tool_imports_nothing_twice(home, name, content, rows):
    _items, committed = _upload_and_commit(home, name, content)
    assert committed["committed_count"] == len(rows)
    result = ok(
        home.client, home.alex_token, "import_transactions", account_id=home.joint, transactions=rows, dry_run=False
    )
    assert _statuses(result) == ["duplicate"] * len(rows)
    assert _count(home) == len(rows)


@pytest.mark.parametrize(("name", "content", "rows"), [("s.csv", CSV, CSV_ROWS), ("s.ofx", OFX, OFX_ROWS)])
def test_tool_then_file_imports_nothing_twice(home, name, content, rows):
    result = ok(
        home.client, home.alex_token, "import_transactions", account_id=home.joint, transactions=rows, dry_run=False
    )
    assert result["imported_count"] == len(rows)
    items, committed = _upload_and_commit(home, name, content)
    assert all(item["is_duplicate"] for item in items)
    assert committed["committed_count"] == 0
    assert _count(home) == len(rows)


def test_same_rows_without_the_bank_reference_are_only_possible_duplicates(home):
    _upload_and_commit(home, "s.ofx", OFX)
    result = ok(
        home.client, home.alex_token, "import_transactions",
        account_id=home.joint, transactions=[_row(), _row()], dry_run=False,
    )
    assert _statuses(result) == ["possible_duplicate"] * 2
    assert result["imported_count"] == 0 and _count(home) == 2


def test_possible_duplicates_need_the_explicit_flag(home):
    home.txn(home.joint, datetime(2026, 5, 1, 9, 30), "Cafe", (None, -4.50))
    args = {"account_id": home.joint, "transactions": [_row()], "dry_run": False}
    skipped = ok(home.client, home.alex_token, "import_transactions", **args)
    assert (skipped["imported_count"], skipped["skipped_possible_duplicate_count"]) == (0, 1)
    assert _count(home) == 1

    args["include_possible_duplicates"] = True
    assert ok(home.client, home.alex_token, "import_transactions", **args)["imported_count"] == 1
    # Now it is an exact duplicate, which the flag does not override.
    assert _statuses(ok(home.client, home.alex_token, "import_transactions", **args)) == ["duplicate"]
    assert _count(home) == 2


def test_repeated_reference_in_a_batch_is_imported_once(home):
    result = ok(
        home.client, home.alex_token, "import_transactions", account_id=home.joint,
        transactions=[_row(reference="A1"), _row(reference="A1")], dry_run=False,
    )
    assert _statuses(result) == ["imported", "duplicate"]
    assert _count(home) == 1


def test_closed_and_invalid_rows_are_skipped_and_counted(home):
    _close_2024(home)
    rows = [
        _row("2024-12-31"),
        _row("2025-01-01"),
        _row("2025-02-30"),
        _row(payee="  "),
        _row(category_id="nope"),
        _row(amount=1e12),
        _row(notes="n" * 256),
        _row(reference="r" * 65),
        _row(payee="a\x00b"),
    ]
    result = ok(
        home.client, home.alex_token, "import_transactions", account_id=home.joint, transactions=rows, dry_run=False
    )
    assert _statuses(result) == ["closed_year", "imported"] + ["invalid"] * 7
    assert (result["imported_count"], result["skipped_closed_count"], result["invalid_count"]) == (1, 1, 7)
    assert _count(home) == 1


@pytest.mark.parametrize("dry_run", [True, False])
def test_unknown_hidden_and_totals_only_accounts_are_refused_alike(home, dry_run):
    hidden = [
        home.account("Alex Totals", visibility=AccountVisibility.TOTALS.value),
        home.account("Alex Private", visibility=AccountVisibility.PRIVATE.value),
    ]
    accounts = home.db.query(Account).count()
    for account_id in (*hidden, "nope", ""):
        message = error(
            home.client, home.blair_token, "import_transactions",
            account_id=account_id, transactions=[_row()], dry_run=dry_run,
        )
        assert "Account not found" in message
    assert home.db.query(Account).count() == accounts
    assert home.db.query(Transaction).count() == 0


def test_private_account_import_teaches_the_household_nothing(home):
    secret = home.account("Alex Private", visibility=AccountVisibility.PRIVATE.value)
    rows = [_row(payee="WOMBATTHERAPY 77", category_id=home.cats.food)]
    result = ok(
        home.client, home.alex_token, "import_transactions", account_id=secret, transactions=rows, dry_run=False
    )
    assert result["imported_count"] == 1
    assert not any("WOMBAT" in r.pattern.upper() for r in home.db.query(CategorizationRule))


def test_batch_size_limit(home):
    def rows(n):
        return [_row(payee=f"SHOP {i}", amount=-1.00) for i in range(n)]

    error(home.client, home.alex_token, "import_transactions", account_id=home.joint, transactions=rows(MAX_IMPORT_ROWS + 1))
    error(home.client, home.alex_token, "import_transactions", account_id=home.joint, transactions=[])
    full = ok(
        home.client, home.alex_token, "import_transactions",
        account_id=home.joint, transactions=rows(MAX_IMPORT_ROWS), dry_run=False,
    )
    assert full["imported_count"] == MAX_IMPORT_ROWS


def test_retry_after_a_late_failure_settles_the_balance(home):
    """The rows were saved, but the call failed before the balance was updated."""
    rows = [{"date": "2026-03-04", "payee": "CAFE", "amount": -50}]
    ok(home.client, home.alex_token, "import_transactions",
       account_id=home.joint, transactions=rows, dry_run=False)
    home.db.expire_all()
    home.db.get(Account, home.joint).current_balance = 0
    home.db.commit()

    retry = ok(home.client, home.alex_token, "import_transactions",
               account_id=home.joint, transactions=rows, dry_run=False)
    assert (retry["imported_count"], retry["skipped_duplicate_count"]) == (0, 1)
    assert retry["account_balance"] == -50
    home.db.expire_all()
    assert home.db.get(Account, home.joint).current_balance == -50


def test_an_absurd_amount_only_fails_its_own_row(home):
    rows = [{"date": "2026-03-04", "payee": "OK", "amount": -5}, {"date": "2026-03-04", "payee": "HUGE", "amount": 1e30}]
    out = ok(home.client, home.alex_token, "import_transactions", account_id=home.joint, transactions=rows)
    assert [r["status"] for r in out["rows"]] == ["new", "invalid"]
