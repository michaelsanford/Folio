"""MCP loan-term, investment-activity, and holding tools through JSON-RPC."""
from __future__ import annotations

import json
from datetime import UTC, date, datetime

import pytest
from fastapi.testclient import TestClient

from app.core.actor import Actor
from app.core.config import settings
from app.core.database import get_db
from app.main import app, mount_mcp_routes
from app.models.account import Account, AccountType, AccountVisibility
from app.models.app_user import AppRole, AppUser, AppUserStatus
from app.models.fx_rate import FxRate
from app.models.household import HouseholdMember
from app.models.investment import (
    Holding,
    InvestmentActivity,
    InvestmentActivityType,
    Lot,
    PriceQuote,
    Security,
)
from app.models.loan_term import LoanTerm
from app.services.mcp.oauth_service import create_pat


@pytest.fixture
def env(db_session, monkeypatch):
    """Sam's read-write and read-only tokens, plus accounts Alex keeps to themself."""
    monkeypatch.setattr(settings, "FOLIO_MCP_ENABLED", True)
    monkeypatch.setattr(settings, "FOLIO_PUBLIC_URL", "")
    monkeypatch.setattr(settings, "FOLIO_ORIGIN_VERIFY_SECRET", "")
    mount_mcp_routes(app)

    def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    db = db_session
    alex = HouseholdMember(name="Alex", color="#111111", avatar_icon="user")
    sam = HouseholdMember(name="Sam", color="#222222", avatar_icon="user")
    db.add_all([alex, sam])
    db.flush()
    user = AppUser(
        user_key="cognito:sam",
        email="sam@example.com",
        display_name="Sam",
        role=AppRole.MEMBER.value,
        status=AppUserStatus.ACTIVE.value,
        member_id=sam.id,
        created_at=datetime.now(UTC).replace(tzinfo=None),
    )
    db.add(user)

    def account(name, type_, owner, visibility=None, **extra):
        acct = Account(name=name, type=type_, currency="CAD", visibility=visibility, **extra)
        acct.owners = [owner]
        db.add(acct)
        return acct

    accounts = {
        "tfsa": account("Sam TFSA", AccountType.TFSA, sam),
        "loan": account("Sam Mortgage", AccountType.MORTGAGE, sam, current_balance=300000.0),
    }
    for vis in (AccountVisibility.PRIVATE, AccountVisibility.TOTALS):
        accounts[f"tfsa_{vis.value}"] = account(f"Alex TFSA {vis.value}", AccountType.TFSA, alex, vis.value)
        accounts[f"loan_{vis.value}"] = account(f"Alex Loan {vis.value}", AccountType.MORTGAGE, alex, vis.value)
    db.commit()

    actor = Actor(user_key=user.user_key, role=user.role, status=user.status, member_id=sam.id, local=False)
    tokens = {
        key: create_pat(db, actor, label=key, scopes=scopes, expires_in_days=7)["token"]
        for key, scopes in {"rw": ["mcp:read", "mcp:write"], "ro": ["mcp:read"]}.items()
    }
    try:
        with TestClient(app) as client:

            def call(tool, who="rw", **arguments):
                res = client.post(
                    "/mcp",
                    headers={
                        "Accept": "application/json, text/event-stream",
                        "Content-Type": "application/json",
                        "Authorization": f"Bearer {tokens[who]}",
                    },
                    json={
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "tools/call",
                        "params": {"name": tool, "arguments": arguments},
                    },
                )
                assert res.status_code == 200, res.text
                result = res.json()["result"]
                text = result["content"][0]["text"]
                if result.get("isError"):
                    return {"error": text}
                return json.loads(text)

            yield call, db, accounts
    finally:
        app.dependency_overrides.clear()


TERM = {
    "balance_as_of_date": "2026-01-01",
    "balance_as_of": 300000,
    "interest_rate": 4.5,
    "term_months": 60,
    "amortization_months": 300,
    "compounding": "semi_annual",
    "escrow": 250,
}


def _term_rows(db, account):
    db.expire_all()
    return db.query(LoanTerm).filter(LoanTerm.account_id == account.id).all()


def test_loan_term_lifecycle_and_partial_update(env):
    call, db, accts = env
    loan = accts["loan"].id

    created = call("manage_loan_term", account_id=loan, action="create", **TERM)
    assert created["start_date"] == "2026-01-01"
    assert created["compounding"] == "SEMI_ANNUAL"
    assert created["created_by"] == "cognito:sam"

    draft = call("manage_loan_term", who="ro", account_id=loan, action="renewal_draft")["renewal_draft"]
    assert draft["start_date"] == "2031-01-01"
    assert len(_term_rows(db, accts["loan"])) == 1  # a draft saves nothing

    updated = call("manage_loan_term", account_id=loan, action="update", term_id=created["id"], interest_rate=3.9)
    assert updated["interest_rate"] == 3.9
    for field in ("balance_as_of", "escrow", "term_months", "amortization_months", "compounding", "start_date"):
        assert updated[field] == created[field], field

    listed = call("manage_loan_term", who="ro", account_id=loan, action="list")["terms"]
    assert [t["id"] for t in listed] == [created["id"]]

    preview = call("manage_loan_term", who="ro", account_id=loan, action="delete", term_id=created["id"])
    assert preview["deleted"] is False and preview["preview"]["id"] == created["id"]
    assert len(_term_rows(db, accts["loan"])) == 1
    deleted = call("manage_loan_term", account_id=loan, action="delete", term_id=created["id"], confirm=True)
    assert deleted["deleted"] is True
    assert _term_rows(db, accts["loan"]) == []


def test_resetting_the_balance_from_an_old_term_is_refused(env):
    call, db, accts = env
    loan = accts["loan"].id
    old = call("manage_loan_term", account_id=loan, action="create",
               **{**TERM, "start_date": "2021-01-01", "balance_as_of_date": "2021-01-01"})
    call("manage_loan_term", account_id=loan, action="create", **TERM)

    args = {"account_id": loan, "action": "update", "term_id": old["id"], "interest_rate": 1}
    assert "current term" in call("manage_loan_term", update_account_balance=True, **args)["error"]
    assert {t.interest_rate for t in _term_rows(db, accts["loan"])} == {4.5}
    assert call("manage_loan_term", **args)["interest_rate"] == 1


def test_loan_term_errors_and_read_only(env):
    call, db, accts = env
    loan = accts["loan"].id
    term_id = call("manage_loan_term", account_id=loan, action="create", **TERM)["id"]

    for args in (
        {"action": "create", **TERM, "start_date": "2027-01-01", "balance_as_of_date": "2027-01-01"},
        {"action": "update", "term_id": term_id, "interest_rate": 1},
        {"action": "delete", "term_id": term_id, "confirm": True},
    ):
        assert "read-only" in call("manage_loan_term", who="ro", account_id=loan, **args)["error"]

    assert "term_id is required" in call("manage_loan_term", account_id=loan, action="update")["error"]
    bad = call("manage_loan_term", account_id=loan, action="update", term_id=term_id, balance_as_of_date="2020-01-01")
    assert "before start_date" in bad["error"]
    [row] = _term_rows(db, accts["loan"])
    assert row.interest_rate == 4.5 and row.balance_as_of_date == date(2026, 1, 1)


@pytest.mark.parametrize("vis", ["PRIVATE", "TOTALS"])
def test_loan_terms_of_hidden_accounts_are_unreachable(env, vis):
    call, db, accts = env
    hidden = accts[f"loan_{vis}"]
    term = LoanTerm(
        account_id=hidden.id,
        start_date=date(2026, 1, 1),
        balance_as_of_date=date(2026, 1, 1),
        balance_as_of=1000.0,
        interest_rate=9.99,
        term_months=12,
        amortization_months=12,
    )
    db.add(term)
    db.commit()

    for args in (
        {"action": "list"},
        {"action": "renewal_draft"},
        {"action": "create", **TERM, "start_date": "2027-01-01", "balance_as_of_date": "2027-01-01"},
        {"action": "update", "term_id": term.id, "interest_rate": 1},
        {"action": "delete", "term_id": term.id},
        {"action": "delete", "term_id": term.id, "confirm": True},
    ):
        assert "Account not found" in call("manage_loan_term", account_id=hidden.id, **args)["error"]
    # Nor through an account the caller can see.
    for confirm in (False, True):
        res = call("manage_loan_term", account_id=accts["loan"].id, action="delete", term_id=term.id, confirm=confirm)
        assert "Loan term not found" in res["error"]
    [row] = _term_rows(db, hidden)
    assert row.interest_rate == 9.99


def _positions(db, account):
    db.expire_all()
    return {
        h.security.symbol: sorted(float(lot.quantity) for lot in h.lots)
        for h in db.query(Holding).filter(Holding.account_id == account.id).all()
    }


def test_upsert_holding_never_doubles_silently(env):
    call, db, accts = env
    args = {"account_id": accts["tfsa"].id, "symbol": "xeqt.to", "quantity": 10.1, "cost_basis": 300}

    first = call("upsert_holding", **args, price=31.5, trade_date="2026-01-05")
    assert first["action"] == "created"
    assert first["quantity"].startswith("10.1") and first["price"] == 31.5

    again = call("upsert_holding", **args)
    assert "already holds XEQT.TO" in again["error"]
    # The bare ticker means the same listing.
    assert "already holds" in call("upsert_holding", **{**args, "symbol": "XEQT"})["error"]
    assert _positions(db, accts["tfsa"]) == {"XEQT.TO": [10.1]}

    added = call("upsert_holding", **{**args, "quantity": 5}, on_existing="add_lot")
    assert added["action"] == "lot_added"
    assert _positions(db, accts["tfsa"]) == {"XEQT.TO": [5.0, 10.1]}

    replaced = call("upsert_holding", **{**args, "quantity": 12, "cost_basis": 360}, on_existing="replace")
    assert replaced["action"] == "replaced" and replaced["cost_basis"] == 360
    assert _positions(db, accts["tfsa"]) == {"XEQT.TO": [12.0]}
    assert db.query(Lot).count() == 1


def test_holding_changes_move_the_account_balance(env):
    call, db, accts = env
    tfsa = accts["tfsa"]
    args = {"account_id": tfsa.id, "symbol": "ZZCO.TO", "cost_basis": 100}
    first = call("upsert_holding", **args, quantity=1000, price=0.045)
    assert (first["price"], first["price_currency"], first["market_value"]) == (0.045, "CAD", 45.0)
    db.refresh(tfsa)
    assert tfsa.current_balance == 45

    db.add(FxRate(currency="USD", rate=1.5))
    db.commit()
    call("upsert_holding", **args, quantity=2000, price=0.05, price_currency="USD", on_existing="replace")
    db.refresh(tfsa)
    assert tfsa.current_balance == 150
    assert db.query(Lot).one().is_snapshot, "no trade_date: held today, bought who knows when"


def test_delete_holding_previews_then_deletes(env):
    call, db, accts = env
    held = call(
        "upsert_holding", account_id=accts["tfsa"].id, symbol="VFV.TO", quantity=2, cost_basis=250, price=160
    )["holding_id"]

    preview = call("delete_holding", who="ro", holding_id=held)
    assert preview["deleted"] is False
    assert preview["preview"]["symbol"] == "VFV.TO"
    assert preview["preview"]["market_value"] == 320
    assert preview["preview"]["lot_count"] == 1
    assert "VFV.TO" in _positions(db, accts["tfsa"])

    assert "read-only" in call("delete_holding", who="ro", holding_id=held, confirm=True)["error"]
    res = call("upsert_holding", who="ro", account_id=accts["tfsa"].id, symbol="ZZZ", quantity=1, cost_basis=1)
    assert "read-only" in res["error"]
    assert list(_positions(db, accts["tfsa"])) == ["VFV.TO"]

    assert call("delete_holding", holding_id=held, confirm=True)["deleted"] is True
    assert _positions(db, accts["tfsa"]) == {}


def _secret_position(db, account, symbol="SECRET.TO"):
    security = Security(symbol=symbol, name="Secret", currency="CAD")
    db.add(security)
    db.flush()
    holding = Holding(account_id=account.id, security_id=security.id)
    holding.lots.append(Lot(trade_date=date(2026, 1, 1), quantity=7, cost_basis_cents=700))
    db.add(holding)
    db.add(
        InvestmentActivity(
            account_id=account.id,
            security_id=security.id,
            type=InvestmentActivityType.CONTRIBUTION,
            trade_date=date(2026, 1, 1),
            amount_cents=700,
            fee_cents=0,
        )
    )
    db.commit()
    return holding


@pytest.mark.parametrize("vis", ["PRIVATE", "TOTALS"])
def test_holdings_and_activities_of_hidden_accounts_are_unreachable(env, vis):
    call, db, accts = env
    hidden = accts[f"tfsa_{vis}"]
    holding_id = _secret_position(db, hidden).id

    for confirm in (False, True):
        res = call("delete_holding", holding_id=holding_id, confirm=confirm)
        assert res == {"error": res.get("error")} and "Holding not found" in res["error"]
    for mode in ("error", "add_lot", "replace"):
        res = call(
            "upsert_holding",
            account_id=hidden.id,
            symbol="SECRET.TO",
            quantity=1,
            cost_basis=1,
            price=999,
            on_existing=mode,
        )
        assert "Account not found" in res["error"]
    for args in ({}, {"account_id": hidden.id}):
        res = call("list_investment_activities", **args)
        assert res == {"activities": [], "total_count": 0, "truncated": False}

    assert _positions(db, hidden) == {"SECRET.TO": [7.0]}
    assert db.query(PriceQuote).count() == 0


def test_list_investment_activities_filters_and_truncates(env):
    call, db, accts = env
    tfsa = accts["tfsa"].id
    for day, kind in (("2026-01-10", "CONTRIBUTION"), ("2026-02-10", "DIVIDEND"), ("2026-03-10", "CONTRIBUTION")):
        res = call("record_investment_activity", account_id=tfsa, activity_type=kind, trade_date=day, amount=100)
        assert "error" not in res

    page = call("list_investment_activities", who="ro", account_id=tfsa, limit=2)
    assert [a["trade_date"] for a in page["activities"]] == ["2026-03-10", "2026-02-10"]
    assert page["total_count"] == 3 and page["truncated"] is True

    ranged = call("list_investment_activities", start_date="2026-01-10", end_date="2026-02-10")
    assert ranged["total_count"] == 2 and ranged["truncated"] is False
    kinds = call("list_investment_activities", activity_type="contribution")
    assert kinds["total_count"] == 2
    assert call("list_investment_activities", symbol="NOPE")["total_count"] == 0


def test_activity_filter_finds_the_listing_a_bare_ticker_means(env):
    call, db, accts = env
    db.add(Security(symbol="XEQT.TO", currency="CAD"))
    db.commit()
    call("record_investment_activity", account_id=accts["tfsa"].id, activity_type="BUY",
         trade_date="2026-03-02", amount=-300, symbol="XEQT", quantity=10)
    for symbol in ("XEQT", "xeqt.to"):
        assert call("list_investment_activities", symbol=symbol)["total_count"] == 1
