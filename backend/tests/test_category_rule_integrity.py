"""Deleting a used category, and one rule per pattern / one budget per month."""
from app.core.clock import today as household_today
from datetime import date, datetime

import pytest
from alembic import command
from sqlalchemy import text

from app.services.categorization import rule_learning as rules_api
from app.api.budgets import budget_id_for
from app.services.categorization.rule_learning import auto_learn_rule, auto_learn_rules_bulk
from app.core import migrations
from app.models.budget import Budget, BudgetItem
from app.models.category import Category
from app.models.goal import Goal
from app.models.period_closure import PeriodClosure
from app.models.rule import CategorizationRule
from app.models.transaction import Transaction, TransactionSplit
from tests.test_people_and_roles import as_person  # noqa: F401 - fixture
from tests.test_privacy_leaks import world  # noqa: F401 - fixture

PAST = household_today().year - 1
CURRENT = household_today().year


def _category(db, slug="doomed") -> Category:
    cat = Category(name=slug.title(), slug=slug)
    db.add(cat)
    db.commit()
    return cat


def _txn(db, account_id, when: datetime, category_id) -> Transaction:
    txn = Transaction(account_id=account_id, transaction_date=when, raw_payee="SHOP", amount=-5.0)
    txn.splits.append(TransactionSplit(category_id=category_id, amount=-5.0))
    db.add(txn)
    db.commit()
    return txn


def _rules(db, pattern):
    return db.query(CategorizationRule).filter(CategorizationRule.pattern == pattern).all()


# ------------------------------------------------------------ deleting a category

def test_deleting_a_used_category_removes_its_rules_and_budget_lines(client, db_session, sample_checking_account):
    cat = _category(db_session)
    keep = _category(db_session, "kept")
    db_session.add(CategorizationRule(category_id=cat.id, pattern="DOOMED SHOP"))
    budget = Budget(year=CURRENT, month=1)
    budget.items.append(BudgetItem(category_id=cat.id, planned_amount=50))
    budget.items.append(BudgetItem(category_id=keep.id, planned_amount=20))
    db_session.add(budget)
    db_session.add(Goal(name="Fund", excluded_category_ids=f"{keep.id},{cat.id}"))
    db_session.commit()
    txn = _txn(db_session, sample_checking_account.id, datetime(CURRENT, 1, 5), cat.id)

    res = client.delete(f"/api/categories/{cat.id}")
    assert res.status_code == 204, res.text

    db_session.expire_all()
    assert db_session.get(Category, cat.id) is None
    assert _rules(db_session, "DOOMED SHOP") == []
    assert [i.category_id for i in db_session.query(BudgetItem).filter(BudgetItem.budget_id == budget.id)] == [keep.id]
    assert [s.category_id for s in db_session.get(Transaction, txn.id).splits] == [None]
    assert db_session.query(Goal).filter(Goal.name == "Fund").one().excluded_category_ids == keep.id


def test_a_category_used_in_a_closed_year_cannot_be_deleted(client, db_session, sample_checking_account):
    cat = _category(db_session)
    db_session.add(CategorizationRule(category_id=cat.id, pattern="DOOMED SHOP"))
    db_session.commit()
    old = _txn(db_session, sample_checking_account.id, datetime(PAST, 6, 1), cat.id)
    new = _txn(db_session, sample_checking_account.id, datetime(CURRENT, 1, 5), cat.id)
    db_session.add(PeriodClosure(year=PAST, closed_through=date(PAST, 12, 31)))
    db_session.commit()

    res = client.delete(f"/api/categories/{cat.id}")
    assert res.status_code == 409
    detail = res.json()["detail"]
    assert detail["code"] == "period_closed" and str(PAST) in detail["message"]

    db_session.expire_all()
    assert db_session.get(Category, cat.id) is not None
    assert len(_rules(db_session, "DOOMED SHOP")) == 1
    for txn in (old, new):
        assert [s.category_id for s in db_session.get(Transaction, txn.id).splits] == [cat.id]


def test_a_member_deleting_a_category_also_clears_it_from_accounts_they_cannot_see(as_person, world, db_session):
    secret = _txn(db_session, world["Secret"], datetime(CURRENT, 2, 1), world["cat"])
    blair = as_person("blair-sub", "blair@example.com")
    # Blair cannot see the private account's transaction...
    assert blair.get(f"/api/transactions/{secret.id}").status_code == 404

    res = blair.delete(f"/api/categories/{world['cat']}")
    assert res.status_code == 204, res.text

    db_session.expire_all()
    assert db_session.get(Category, world["cat"]) is None
    # ...but it no longer points at the deleted category.
    split = db_session.query(TransactionSplit).filter(TransactionSplit.transaction_id == secret.id).one()
    assert split.category_id is None


# ------------------------------------------------------------ one rule per pattern

def test_a_second_rule_for_the_same_pattern_is_a_conflict(client, db_session):
    cat = _category(db_session)
    body = {"category_id": cat.id, "pattern": "DUPLICATE SHOP", "pattern_type": "CONTAINS"}
    assert client.post("/api/rules", json=body).status_code == 201
    res = client.post("/api/rules", json=body)
    assert res.status_code == 409
    assert res.json()["detail"] == "A rule with that pattern and match type already exists."
    # Another match type for the same text is a different rule.
    assert client.post("/api/rules", json={**body, "pattern_type": "EXACT"}).status_code == 201
    assert len(_rules(db_session, "DUPLICATE SHOP")) == 2


def test_editing_a_rule_into_a_duplicate_is_a_conflict(client, db_session):
    cat = _category(db_session)
    client.post("/api/rules", json={"category_id": cat.id, "pattern": "FIRST SHOP"})
    second = client.post("/api/rules", json={"category_id": cat.id, "pattern": "SECOND SHOP"}).json()
    res = client.put(f"/api/rules/{second['id']}", json={"pattern": "FIRST SHOP"})
    assert res.status_code == 409


def test_learning_the_same_payee_twice_keeps_one_rule(db_session):
    cat = _category(db_session)
    first = auto_learn_rule(db_session, "CORNER BAKERY", cat.id)
    second = auto_learn_rule(db_session, "CORNER BAKERY", cat.id)
    db_session.commit()
    assert first is not None and first.id == second.id
    assert len(_rules(db_session, first.pattern)) == 1


def test_learning_a_payee_with_a_disabled_rule_turns_it_back_on(db_session):
    cat, other = _category(db_session), _category(db_session, "other")
    rule = auto_learn_rule(db_session, "CORNER BAKERY", cat.id)
    rule.is_active = False
    db_session.commit()
    again = auto_learn_rule(db_session, "CORNER BAKERY", other.id)
    db_session.commit()
    assert again.id == rule.id and again.is_active and again.category_id == other.id
    assert len(_rules(db_session, rule.pattern)) == 1


def _miss_first_lookup(monkeypatch, name, empty):
    """The pre-check misses once, as if another session added the rule right after it."""
    real = getattr(rules_api, name)
    calls = {"n": 0}

    def lookup(*args, **kwargs):
        calls["n"] += 1
        return empty if calls["n"] == 1 else real(*args, **kwargs)

    monkeypatch.setattr(rules_api, name, lookup)


def test_losing_the_race_to_learn_a_rule_reuses_the_winner(db_session, monkeypatch):
    cat, other = _category(db_session), _category(db_session, "other")
    winner = auto_learn_rule(db_session, "CORNER BAKERY", other.id)
    db_session.commit()
    _miss_first_lookup(monkeypatch, "_learned_rule_for", None)

    rule = auto_learn_rule(db_session, "CORNER BAKERY", cat.id)
    db_session.commit()

    assert rule.id == winner.id and rule.category_id == cat.id
    assert len(_rules(db_session, winner.pattern)) == 1


def test_losing_the_race_in_bulk_learning_keeps_the_rest(db_session, monkeypatch):
    cat = _category(db_session)
    winner = auto_learn_rule(db_session, "CORNER BAKERY", cat.id)
    db_session.commit()
    _miss_first_lookup(monkeypatch, "_learned_rules_for", {})

    applied = auto_learn_rules_bulk(db_session, {"CORNER BAKERY": (cat.id, None), "HARBOUR FISH MARKET": (cat.id, None)})
    db_session.commit()

    assert applied == 2
    assert len(_rules(db_session, winner.pattern)) == 1
    assert db_session.query(CategorizationRule).filter(CategorizationRule.pattern.like("%HARBOUR%")).count() == 1


# ------------------------------------------------------------ one budget per month

def test_a_second_budget_for_a_month_is_a_conflict(client):
    body = {"year": CURRENT, "month": 3, "total_income_target": 0, "total_expense_target": 0}
    assert client.post("/api/budgets", json=body).status_code == 201
    res = client.post("/api/budgets", json=body)
    assert res.status_code == 409
    assert res.json()["detail"] == "A budget for that month already exists."


def test_a_budget_created_meanwhile_is_a_conflict_not_an_error(client, db_session):
    """Only the database catches it: two requests for the same month derive the
    same budget id. Here the other row's month differs, so the pre-check misses."""
    db_session.add(Budget(id=budget_id_for(CURRENT, 4), year=CURRENT, month=5))
    db_session.commit()
    body = {"year": CURRENT, "month": 4, "total_income_target": 0, "total_expense_target": 0}
    res = client.post("/api/budgets", json=body)
    assert res.status_code == 409
    assert res.json()["detail"] == "A budget for that month already exists."


# ------------------------------------------------------------ migration 0006

def test_migration_keeps_one_rule_per_pattern(scratch_db):
    url, engine = scratch_db
    cfg = migrations.alembic_config(url)
    command.upgrade(cfg, "0005")
    with engine.begin() as conn:
        conn.execute(text(
            "INSERT INTO categories (id, name, slug, icon, color, type, is_budgeted, is_rollover, sort_order, "
            "created_at, updated_at) VALUES ('c', 'C', 'c', 'tag', 'slate', 'EXPENSE', true, false, 0, now(), now())"
        ))
        conn.execute(text(
            "INSERT INTO categorization_rules (id, category_id, priority, pattern_type, pattern, is_active, "
            "created_at, updated_at) VALUES "
            "('old-low', 'c', 5, 'CONTAINS', 'SHOP', true, '2024-01-01', now()), "
            "('new-low', 'c', 5, 'CONTAINS', 'SHOP', true, '2025-01-01', now()), "
            "('high', 'c', 10, 'CONTAINS', 'SHOP', true, '2023-01-01', now()), "
            "('off', 'c', 1, 'CONTAINS', 'SHOP', false, '2022-01-01', now()), "
            "('exact', 'c', 10, 'EXACT', 'SHOP', true, '2025-01-01', now()), "
            "('other', 'c', 10, 'CONTAINS', 'CAFE', true, '2025-01-01', now())"
        ))
    command.upgrade(cfg, "0006")
    with engine.connect() as conn:
        kept = conn.execute(text("SELECT id FROM categorization_rules ORDER BY id")).scalars().all()
    assert kept == ["exact", "old-low", "other"]
    with pytest.raises(Exception):
        with engine.begin() as conn:
            conn.execute(text(
                "INSERT INTO categorization_rules (id, category_id, priority, pattern_type, pattern, is_active, "
                "created_at, updated_at) VALUES ('dup', 'c', 1, 'CONTAINS', 'CAFE', true, now(), now())"
            ))
    command.downgrade(cfg, "0005")
    with engine.connect() as conn:
        indexes = conn.execute(text(
            "SELECT indexname FROM pg_indexes WHERE tablename = 'categorization_rules'"
        )).scalars().all()
    assert "uq_categorization_rules_pattern" not in indexes


def test_seeding_keeps_a_built_in_rule_whose_pattern_was_edited(db_session):
    from app.api.rules import seed_default_rules
    from app.models.rule import CategorizationRule

    seed_default_rules(db_session)
    count = db_session.query(CategorizationRule).count()
    rule = db_session.query(CategorizationRule).filter(CategorizationRule.pattern == "UDIO").one()
    rule_id = rule.id
    rule.pattern = "UDIO MUSIC INC"
    db_session.commit()

    seed_default_rules(db_session)

    assert db_session.query(CategorizationRule).count() == count
    assert db_session.get(CategorizationRule, rule_id).pattern == "UDIO MUSIC INC"
