"""MCP category and budget tools, end to end over JSON-RPC."""
from __future__ import annotations

import json
from datetime import date, datetime, timezone

import pytest
from fastapi.testclient import TestClient

from app.core.actor import Actor
from app.core.config import settings
from app.core.database import get_db
from app.main import app, mount_mcp_routes
from app.models.account import Account, AccountType, AccountVisibility
from app.models.app_user import AppRole, AppUser, AppUserStatus
from app.models.budget import Budget, BudgetItem
from app.models.category import Category, CategoryType
from app.models.goal import Goal, GoalType
from app.models.household import HouseholdMember
from app.models.period_closure import PeriodClosure
from app.models.rule import CategorizationRule, RulePatternType
from app.models.transaction import Transaction, TransactionSplit
from app.services.categories.merge import HIDDEN_ACCOUNTS_NOTE
from app.services.mcp.oauth_service import create_pat


def _now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


@pytest.fixture
def mcp(db_session, monkeypatch):
    """``mcp.call(tool, **args)`` as a household member who owns no account."""
    monkeypatch.setattr(settings, "FOLIO_MCP_ENABLED", True)
    monkeypatch.setattr(settings, "FOLIO_PUBLIC_URL", "")
    monkeypatch.setattr(settings, "FOLIO_ORIGIN_VERIFY_SECRET", "")
    mount_mcp_routes(app)

    member = HouseholdMember(name="Sam", color="#111111", avatar_icon="user")
    db_session.add(member)
    db_session.flush()
    user = AppUser(
        user_key="cognito:sam",
        email="sam@example.com",
        display_name="Sam",
        role=AppRole.MEMBER.value,
        status=AppUserStatus.ACTIVE.value,
        member_id=member.id,
        created_at=_now(),
    )
    db_session.add(user)
    db_session.commit()
    actor = Actor(user_key=user.user_key, role=user.role, status=user.status, member_id=member.id, local=False)

    def token(*scopes):
        return create_pat(db_session, actor, label="t", scopes=list(scopes), expires_in_days=1)["token"]

    def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(app) as client:
            yield _Mcp(client, token("mcp:read", "mcp:write"), token("mcp:read"))
    finally:
        app.dependency_overrides.clear()


class _Mcp:
    def __init__(self, client, rw, ro):
        self.client, self.rw, self.ro = client, rw, ro

    def rpc(self, method, params=None, *, token=None):
        res = self.client.post(
            "/mcp",
            headers={
                "Accept": "application/json, text/event-stream",
                "Content-Type": "application/json",
                "Authorization": f"Bearer {token or self.rw}",
            },
            json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}},
        )
        assert res.status_code == 200, res.text
        return res.json()["result"]

    def call(self, tool, *, token=None, **arguments):
        result = self.rpc("tools/call", {"name": tool, "arguments": arguments}, token=token)
        assert not result.get("isError"), result
        return json.loads(result["content"][0]["text"])

    def fail(self, tool, *, token=None, **arguments):
        result = self.rpc("tools/call", {"name": tool, "arguments": arguments}, token=token)
        assert result.get("isError"), result
        return result["content"][0]["text"]


def _category(db, name, slug, kind=CategoryType.EXPENSE, **kwargs):
    category = Category(name=name, slug=slug, type=kind, **kwargs)
    db.add(category)
    db.commit()
    return category


def _account(db, **kwargs):
    account = Account(name="Hidden Vault", type=AccountType.CHECKING, current_balance=0.0, **kwargs)
    db.add(account)
    db.commit()
    return account


def _spend(db, account, category, when, payee="SHOP"):
    txn = Transaction(account_id=account.id, transaction_date=when, raw_payee=payee, amount=-12.34)
    txn.splits.append(TransactionSplit(category_id=category.id, amount=-12.34))
    db.add(txn)
    db.commit()
    return txn


def _private_account(db):
    owner = HouseholdMember(name="Alex", color="#222222", avatar_icon="user")
    db.add(owner)
    db.flush()
    account = _account(db, visibility=AccountVisibility.PRIVATE.value)
    account.owners = [owner]
    db.commit()
    return account


def _budget(db, year, month, items, **kwargs):
    budget = Budget(year=year, month=month, **kwargs)
    for category, amount in items:
        budget.items.append(BudgetItem(category_id=category.id, planned_amount=amount))
    db.add(budget)
    db.commit()
    return budget


def _close(db, year):
    db.add(PeriodClosure(year=year, closed_through=date(year, 12, 31), closed_by="x", closed_at=_now()))
    db.commit()


def _planned(db, year, month):
    rows = (
        db.query(BudgetItem.category_id, BudgetItem.planned_amount_cents)
        .join(Budget, Budget.id == BudgetItem.budget_id)
        .filter(Budget.year == year, Budget.month == month)
        .all()
    )
    return dict(rows)


def _snapshot(db):
    db.expire_all()
    return (
        sorted((c.id, c.name) for c in db.query(Category)),
        sorted((s.id, s.category_id or "") for s in db.query(TransactionSplit)),
        sorted((r.id, r.category_id) for r in db.query(CategorizationRule)),
        sorted((i.id, i.category_id, i.planned_amount_cents) for i in db.query(BudgetItem)),
        sorted((g.id, g.excluded_category_ids or "") for g in db.query(Goal)),
    )


def _used_pair(db):
    """Two categories with overlapping budget lines, rules and goal exclusions."""
    source = _category(db, "Old Treats", "old-treats")
    target = _category(db, "Treats", "treats")
    _budget(db, 2026, 10, [(source, 10.10), (target, 20.20)])
    _budget(db, 2026, 11, [(source, 5.00)])
    for owner, pattern_type in ((source, RulePatternType.CONTAINS), (target, RulePatternType.EXACT)):
        db.add(CategorizationRule(category_id=owner.id, pattern="CANDY", pattern_type=pattern_type))
    db.add_all([
        Goal(name="Both", type=GoalType.EMERGENCY_FUND, target_amount=1,
             excluded_category_ids=f"{source.id},{target.id}"),
        Goal(name="One", type=GoalType.EMERGENCY_FUND, target_amount=1, excluded_category_ids=source.id),
    ])
    db.commit()
    return source, target


def test_listings_declare_choices_and_destructive_tools(mcp):
    tools = {t["name"]: t for t in mcp.rpc("tools/list")["tools"]}
    for name in ("delete_category", "merge_categories", "remove_budget_item", "copy_budget"):
        assert tools[name]["annotations"]["destructiveHint"] is True
    schema = json.dumps(tools["create_category"]["inputSchema"])
    for choice in ("TRANSFER", "plum", "paw-print"):
        assert choice in schema


def test_create_and_update_category(mcp, db_session):
    made = mcp.call("create_category", name="  Board Games ", color="plum", icon="gamepad-2")
    assert (made["name"], made["slug"], made["color"]) == ("Board Games", "board-games", "plum")

    for name in ("board games", " BOARD GAMES ", "Board-Games"):
        message = mcp.fail("create_category", name=name)
        assert made["id"] in message and "Board Games" in message
    assert db_session.query(Category).filter(Category.name.ilike("%board%")).count() == 1

    assert "plum" in mcp.fail("create_category", name="A", color="mauve")
    assert "paw-print" in mcp.fail("create_category", name="A", icon="unicorn")
    assert "TRANSFER" in mcp.fail("create_category", name="A", type="SPENDING")
    assert "letter or number" in mcp.fail("create_category", name="  !! ")

    updated = mcp.call("update_category", category_id=made["id"], is_rollover=True)
    assert updated["is_rollover"] is True
    assert (updated["name"], updated["color"], updated["icon"]) == ("Board Games", "plum", "gamepad-2")
    assert mcp.call("update_category", category_id=made["id"], name="board games")["name"] == "board games"

    other = mcp.call("create_category", name="Puzzles")
    assert made["id"] in mcp.fail("update_category", category_id=other["id"], name=" Board Games")
    assert "Nothing to change" in mcp.fail("update_category", category_id=other["id"])
    assert "not found" in mcp.fail("update_category", category_id="missing", name="X")


def test_read_only_token_previews_but_cannot_write(mcp, db_session):
    source, target = _used_pair(db_session)
    _budget(db_session, 2026, 9, [(source, 1)])
    before = _snapshot(db_session)

    mcp.call("delete_category", token=mcp.ro, category_id=source.id)
    mcp.call("merge_categories", token=mcp.ro, source_category_id=source.id, target_category_id=target.id)
    for tool, args in (
        ("create_category", {"name": "Nope"}),
        ("update_category", {"category_id": source.id, "name": "Nope"}),
        ("delete_category", {"category_id": source.id, "confirm": True}),
        ("merge_categories",
         {"source_category_id": source.id, "target_category_id": target.id, "confirm": True}),
        ("remove_budget_item", {"year": 2026, "month": 9, "category_id": source.id}),
        ("copy_budget", {"from_year": 2026, "from_month": 9, "to_year": 2027, "to_month": 1}),
    ):
        assert "read-only" in mcp.fail(tool, token=mcp.ro, **args)
    assert _snapshot(db_session) == before


def test_delete_category_preview_never_reveals_hidden_transactions(mcp, db_session):
    source, _target = _used_pair(db_session)
    _spend(db_session, _private_account(db_session), source, datetime(2026, 11, 3), "SECRET PAYEE")
    before = _snapshot(db_session)

    preview = mcp.call("delete_category", token=mcp.ro, category_id=source.id)
    assert preview == {
        "deleted": False,
        "category": {"id": source.id, "name": "Old Treats"},
        "transactions": 0,
        "categorization_rules": 1,
        "budget_lines": 2,
        "goals": 2,
        "bills": 0,
        "blocked_by_closed_year": None,
        "notes": [HIDDEN_ACCOUNTS_NOTE],
    }
    assert _snapshot(db_session) == before

    source_id = source.id
    assert mcp.call("delete_category", category_id=source_id, confirm=True)["deleted"] is True
    db_session.expire_all()
    assert db_session.get(Category, source_id) is None
    assert db_session.query(TransactionSplit).filter(TransactionSplit.category_id.isnot(None)).count() == 0


def test_merge_moves_everything_including_hidden_transactions(mcp, db_session):
    source, target = _used_pair(db_session)
    source_id, target_id = source.id, target.id
    hidden = _private_account(db_session)
    _spend(db_session, hidden, source, datetime(2026, 11, 3), "SECRET PAYEE")
    before = _snapshot(db_session)
    args = {"source_category_id": source_id, "target_category_id": target_id}

    preview = mcp.call("merge_categories", **args)
    assert preview == {
        "merged": False,
        "source": {"id": source_id, "name": "Old Treats", "is_budgeted": True, "is_rollover": False},
        "target": {"id": target_id, "name": "Treats", "is_budgeted": True, "is_rollover": False},
        "transactions": 0,
        "categorization_rules": 1,
        "budget_lines": 2,
        "goals": 2,
        "bills": 0,
        "blocked_by_closed_year": None,
        "budget_lines_combined": 1,
        "notes": [HIDDEN_ACCOUNTS_NOTE],
    }
    assert _snapshot(db_session) == before

    assert mcp.call("merge_categories", confirm=True, **args)["merged"] is True
    db_session.expire_all()
    assert db_session.get(Category, source_id) is None
    assert [s.category_id for s in db_session.query(TransactionSplit)] == [target_id]
    rules = db_session.query(CategorizationRule).filter(CategorizationRule.pattern == "CANDY").all()
    assert [r.category_id for r in rules] == [target_id, target_id]
    assert _planned(db_session, 2026, 10) == {target_id: 3030}
    assert _planned(db_session, 2026, 11) == {target_id: 500}
    assert {g.excluded_category_ids for g in db_session.query(Goal)} == {target_id}
    assert "not found" in mcp.fail("merge_categories", confirm=True, **args)


@pytest.mark.parametrize("confirm", [False, True])
def test_merge_refusals(mcp, db_session, confirm):
    source = _category(db_session, "Aa", "aa")
    income = _category(db_session, "Bb", "bb", CategoryType.INCOME)

    def fail(a, b):
        return mcp.fail("merge_categories", source_category_id=a, target_category_id=b, confirm=confirm)

    assert "same category" in fail(source.id, source.id)
    assert "different types" in fail(source.id, income.id)
    assert "Target category not found" in fail(source.id, "missing")
    assert "Source category not found" in fail("missing", source.id)


def test_closed_years_block_delete_and_merge(mcp, db_session):
    source, target = _used_pair(db_session)
    _spend(db_session, _private_account(db_session), source, datetime(2024, 5, 1))
    _close(db_session, 2024)
    before = _snapshot(db_session)
    args = {"source_category_id": source.id, "target_category_id": target.id}

    # The preview does not hint at a transaction the caller cannot see...
    assert mcp.call("delete_category", category_id=source.id)["blocked_by_closed_year"] is None
    assert mcp.call("merge_categories", **args)["blocked_by_closed_year"] is None
    # ...but the year is still protected.
    assert "can't be deleted" in mcp.fail("delete_category", category_id=source.id, confirm=True)
    assert "can't be merged" in mcp.fail("merge_categories", confirm=True, **args)
    assert _snapshot(db_session) == before


def test_built_in_category_preview_warns_it_can_return(mcp, db_session):
    groceries = db_session.query(Category).filter(Category.slug == "groceries").one()
    assert "built-in" in mcp.call("delete_category", category_id=groceries.id)["notes"][-1]


def test_remove_budget_item(mcp, db_session):
    category = _category(db_session, "Aa", "aa")
    category_id = category.id
    assert "Nothing to remove" in mcp.fail("remove_budget_item", year=2027, month=3, category_id=category_id)
    assert db_session.query(Budget).count() == 0

    _budget(db_session, 2027, 3, [(category, 40)])
    result = mcp.call("remove_budget_item", year=2027, month=3, category_id=category_id)
    assert result["month"] == 3
    assert _planned(db_session, 2027, 3) == {}
    assert "Nothing to remove" in mcp.fail("remove_budget_item", year=2027, month=3, category_id=category_id)
    assert "month 1-12" in mcp.fail("remove_budget_item", year=2027, month=13, category_id=category_id)


def test_copy_budget(mcp, db_session):
    first = _category(db_session, "Aa", "aa", is_budgeted=False)
    second = _category(db_session, "Bb", "bb")
    first_id, second_id = first.id, second.id
    _budget(db_session, 2026, 11, [(first, 10.01), (second, 20)],
            total_income_target=5000, total_expense_target=4000, notes="November")
    _budget(db_session, 2026, 12, [(second, 99)], total_income_target=6000)
    args = {"from_year": 2026, "from_month": 11, "to_year": 2026, "to_month": 12}

    result = mcp.call("copy_budget", **args)
    assert (result["items_copied"], result["items_kept"], result["items_overwritten"]) == (1, 1, 0)
    budget = result["budget"]
    assert (budget["total_income_target"], budget["total_expense_target"], budget["notes"]) == (
        6000, 109.01, "November",
    )
    assert _planned(db_session, 2026, 12) == {first_id: 1001, second_id: 9900}
    db_session.expire_all()
    assert db_session.get(Category, first_id).is_budgeted is True

    result = mcp.call("copy_budget", overwrite=True, **args)
    assert (result["items_copied"], result["items_kept"], result["items_overwritten"]) == (0, 0, 2)
    assert _planned(db_session, 2026, 12) == {first_id: 1001, second_id: 2000}

    # A month that doesn't exist yet is created.
    mcp.call("copy_budget", from_year=2026, from_month=11, to_year=2027, to_month=1)
    assert _planned(db_session, 2027, 1) == {first_id: 1001, second_id: 2000}

    # It keeps what it was showing for categories the copied month lacks.
    third = _category(db_session, "Cc", "cc")
    third_id = third.id
    _budget(db_session, 2027, 2, [(third, 30)])
    mcp.call("copy_budget", from_year=2026, from_month=11, to_year=2027, to_month=3)
    assert _planned(db_session, 2027, 3) == {first_id: 1001, second_id: 2000, third_id: 3000}

    assert "same month" in mcp.fail("copy_budget", from_year=2026, from_month=11, to_year=2026, to_month=11)
    assert "month 1-12" in mcp.fail("copy_budget", from_year=2026, from_month=11, to_year=2026, to_month=0)
    count = db_session.query(Budget).count()
    assert "Nothing to copy" in mcp.fail("copy_budget", from_year=2030, from_month=1, to_year=2030, to_month=2)
    assert db_session.query(Budget).count() == count


def test_previews_count_visible_transactions_and_show_a_visible_closed_year(mcp, db_session):
    source, target = _used_pair(db_session)
    _spend(db_session, _account(db_session), source, datetime(2024, 5, 1))
    _close(db_session, 2024)

    for preview in (
        mcp.call("delete_category", category_id=source.id),
        mcp.call("merge_categories", source_category_id=source.id, target_category_id=target.id),
    ):
        assert preview["transactions"] == 1
        assert preview["blocked_by_closed_year"] == 2024


def test_a_renamed_categorys_old_name_is_free_again(mcp, db_session):
    first = mcp.call("create_category", name="Hobbies")
    mcp.call("update_category", category_id=first["id"], name="Crafts")
    assert mcp.call("create_category", name="Hobbies")["id"] != first["id"]
    assert first["id"] in mcp.fail("create_category", name=" crafts ")


@pytest.mark.parametrize("given", [{"year": 2027}, {"month": 3}])
def test_get_budget_with_half_a_month_says_so_instead_of_showing_this_month(mcp, given):
    assert "both year and month" in mcp.fail("get_budget", **given)


def test_budget_tools_on_a_month_that_carries_its_targets(mcp, db_session):
    first = _category(db_session, "Aa", "aa")
    second = _category(db_session, "Bb", "bb")
    first_id, second_id = first.id, second.id
    _budget(db_session, 2026, 11, [(first, 10.01), (second, 20)])

    budget = mcp.call("get_budget", year=2027, month=2)
    assert (budget["carried_from_year"], budget["carried_from_month"], budget["total_expense_target"]) == (
        2026, 11, 30.01,
    )
    assert db_session.query(Budget).count() == 1

    mcp.call("remove_budget_item", year=2027, month=2, category_id=first_id)
    assert _planned(db_session, 2027, 2) == {second_id: 2000}
    mcp.call("set_budget_item", year=2027, month=4, category_id=first_id, planned_amount=5)
    assert _planned(db_session, 2027, 4) == {first_id: 500, second_id: 2000}
