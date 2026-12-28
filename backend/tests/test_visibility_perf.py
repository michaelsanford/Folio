"""The visibility filter resolves the viewer's accounts once and binds them.

Visible account ids are cached per session and scope (core/visibility.py).
These tests pin down that the cache saves queries and never serves stale ids:
an account created, hidden or re-owned within the same session is seen (or
not) at once.
"""
from contextlib import contextmanager
from datetime import datetime

import pytest
from sqlalchemy import func, select

from app.core.visibility import clear_viewer, set_viewer, totals_scope, visible_account_ids
from app.models.account import Account, AccountType
from app.models.app_user import AppUser
from app.models.household import HouseholdMember
from app.models.transaction import Transaction, TransactionSplit
from tests.b_query_counter import count_queries
from tests.test_people_and_roles import as_person  # noqa: F401 - fixture


@pytest.fixture
def household(as_person, db_session):
    """Alex and Blair, each signed in and linked to a member. Alex owns one
    account of each visibility, each with a few transactions."""
    as_person("alex-sub", "alex@example.com").get("/api/people/me")
    as_person("blair-sub", "blair@example.com").get("/api/people/me")
    alex_m, blair_m = HouseholdMember(name="Alex"), HouseholdMember(name="Blair")
    db_session.add_all([alex_m, blair_m])
    db_session.flush()
    db_session.get(AppUser, "cognito:alex-sub").member_id = alex_m.id
    db_session.get(AppUser, "cognito:blair-sub").member_id = blair_m.id

    accounts = {}
    for name, visibility, balance in (
        ("Joint", None, 100.0),
        ("Alex Savings", "TOTALS", 1000.0),
        ("Alex Secret", "PRIVATE", 50000.0),
    ):
        acc = Account(name=name, type=AccountType.SAVINGS, visibility=visibility, current_balance=balance)
        acc.owners = [alex_m]
        db_session.add(acc)
        db_session.flush()
        for day in range(1, 6):
            txn = Transaction(
                account_id=acc.id, transaction_date=datetime(2026, 2, day), raw_payee=f"{name} payee", amount=-5.0
            )
            txn.splits.append(TransactionSplit(amount=-5.0))
            db_session.add(txn)
        accounts[name] = acc.id
    db_session.commit()
    return {"alex": alex_m.id, "blair": blair_m.id, **accounts}


@contextmanager
def viewing_as(member_id):
    set_viewer(member_id, unrestricted=False)
    try:
        yield
    finally:
        clear_viewer()


def _payees(db):
    return {t.raw_payee for t in db.scalars(select(Transaction))}


# --------------------------------------------------------------------------- (a) fewer queries


def test_a_restricted_ledger_list_resolves_visible_accounts_once(as_person, db_session, household):
    blair = as_person("blair-sub", "blair@example.com")
    blair.get("/api/transactions")  # warm up: first sign-in bookkeeping
    db_session.commit()  # a new request starts a new transaction: nothing cached

    with count_queries(db_session) as statements:
        res = blair.get("/api/transactions")
    assert res.status_code == 200
    payees = {t["raw_payee"] for t in res.json()["items"]}
    assert payees == {"Joint payee"}

    # The ownership lookup runs once, as its own small query, not as a
    # subquery repeated inside every statement.
    owner_lookups = [s for s in statements if "account_owners" in s]
    assert len(owner_lookups) == 1, owner_lookups
    # The eager-loaded splits hang off filtered transactions: no split subquery.
    assert not [s for s in statements if "transaction_splits.transaction_id IN (SELECT" in s]
    # The database plans far fewer query blocks than with a correlated
    # visibility subquery in every statement (18 before: 3 statements, 8
    # ownership subqueries; now the sign-in lookup, the one resolve, the count
    # and the page with its LIMIT wrapper).
    select_blocks = sum(s.upper().count("SELECT") for s in statements)
    # And three for the page's tags and receipt counts: the household, and one each.
    assert select_blocks <= 10, statements


def test_the_cache_is_reused_within_a_session_and_scope(db_session, household):
    with viewing_as(household["blair"]):
        _payees(db_session)
        with count_queries(db_session) as statements:
            for _ in range(3):
                assert _payees(db_session) == {"Joint payee"}
            assert visible_account_ids(db_session) == {household["Joint"]}
    assert len(statements) == 3
    assert not [s for s in statements if "account_owners" in s]


def test_each_viewer_gets_their_own_ids_from_one_session(db_session, household):
    everything = {"Joint payee", "Alex Savings payee", "Alex Secret payee"}
    for _ in range(2):
        with viewing_as(household["alex"]):
            assert _payees(db_session) == everything
        with viewing_as(household["blair"]):
            assert _payees(db_session) == {"Joint payee"}
        with viewing_as(None):
            assert _payees(db_session) == {"Joint payee"}


# --------------------------------------------------------------------------- (b) changes in the same session


def test_a_private_account_created_through_the_api_is_seen_by_its_owner_only(as_person, household):
    alex = as_person("alex-sub", "alex@example.com")
    blair = as_person("blair-sub", "blair@example.com")
    # Warm both viewers' caches on the shared session first.
    alex.get("/api/accounts")
    blair.get("/api/accounts")

    res = as_person("alex-sub", "alex@example.com").post(
        "/api/accounts", json={"name": "Alex Hidden", "type": "SAVINGS", "visibility": "PRIVATE"}
    )
    assert res.status_code in (200, 201), res.text
    new_id = res.json()["id"]

    alex_ids = {a["id"] for a in as_person("alex-sub", "alex@example.com").get("/api/accounts").json()}
    assert new_id in alex_ids
    blair_view = as_person("blair-sub", "blair@example.com")
    assert new_id not in {a["id"] for a in blair_view.get("/api/accounts").json()}
    assert blair_view.get(f"/api/accounts/{new_id}").status_code == 404


def test_an_account_created_mid_transaction_is_seen_by_its_owner_without_a_commit(db_session, household):
    alex_m = db_session.get(HouseholdMember, household["alex"])
    with viewing_as(household["alex"]):
        _payees(db_session)  # warm the cache
        acc = Account(name="Fresh", type=AccountType.CHECKING, visibility="PRIVATE", current_balance=0.0)
        acc.owners = [alex_m]
        db_session.add(acc)
        db_session.flush()
        db_session.add(Transaction(account_id=acc.id, transaction_date=datetime(2026, 3, 1), raw_payee="Fresh payee", amount=-1.0))
        db_session.flush()
        assert "Fresh payee" in _payees(db_session)
        assert acc.id in visible_account_ids(db_session)
    with viewing_as(household["blair"]):
        assert "Fresh payee" not in _payees(db_session)
        assert db_session.scalar(select(Account.id).where(Account.id == acc.id)) is None


def test_hiding_an_account_takes_effect_at_once_for_a_warm_cache(db_session, household):
    with viewing_as(household["blair"]):
        assert _payees(db_session) == {"Joint payee"}  # warm
        db_session.get(Account, household["Joint"]).visibility = "PRIVATE"
        db_session.flush()
        assert _payees(db_session) == set()
        assert visible_account_ids(db_session) == set()


def test_a_pending_unflushed_change_is_not_cached(db_session, household):
    """The fixture session has autoflush off: an unflushed change is invisible
    to SQL either way, but must not be cached as the truth once flushed."""
    secret = db_session.get(Account, household["Alex Secret"])
    with viewing_as(household["blair"]):
        assert _payees(db_session) == {"Joint payee"}
        secret.visibility = None  # pending
        _payees(db_session)
        db_session.flush()
        assert "Alex Secret payee" in _payees(db_session)


def test_gaining_and_losing_ownership_takes_effect_at_once(db_session, household):
    blair_m = db_session.get(HouseholdMember, household["blair"])
    secret = db_session.get(Account, household["Alex Secret"])
    with viewing_as(household["blair"]):
        assert "Alex Secret payee" not in _payees(db_session)
        secret.owners.append(blair_m)
        db_session.flush()
        assert "Alex Secret payee" in _payees(db_session)
        secret.owners.remove(blair_m)
        db_session.flush()
        assert "Alex Secret payee" not in _payees(db_session)


def test_a_rolled_back_change_is_forgotten(db_session, household):
    secret = db_session.get(Account, household["Alex Secret"])
    with viewing_as(household["blair"]):
        nested = db_session.begin_nested()
        secret.visibility = None
        db_session.flush()
        assert "Alex Secret payee" in _payees(db_session)
        nested.rollback()
        db_session.expire_all()
        assert "Alex Secret payee" not in _payees(db_session)


# --------------------------------------------------------------------------- (c) totals scope


def test_totals_scope_still_folds_totals_accounts_into_sums(as_person, db_session, household):
    blair = as_person("blair-sub", "blair@example.com").get("/api/analytics/dashboard").json()
    assert blair["current_net_worth"] == pytest.approx(1100.0)

    total = select(func.sum(Account.current_balance_cents))
    with viewing_as(household["blair"]):
        assert db_session.scalar(total) == 10000  # detail: Joint only
        with totals_scope():
            assert db_session.scalar(total) == 110000  # plus Alex Savings, never Alex Secret
            # A split sum through the totals scope also counts TOTALS rows.
            splits = select(func.sum(TransactionSplit.amount_cents))
            assert db_session.scalar(splits) == -5000
        assert db_session.scalar(total) == 10000  # back to detail, same session
        assert db_session.scalar(select(func.sum(TransactionSplit.amount_cents))) == -2500


# --------------------------------------------------------------------------- split shortcut stays safe


def test_split_queries_never_reach_hidden_transactions(db_session, household):
    joined = (
        select(func.count(TransactionSplit.id))
        .join(Transaction, TransactionSplit.transaction_id == Transaction.id)
    )
    outer = select(func.count(TransactionSplit.id)).outerjoin(
        Transaction, TransactionSplit.transaction_id == Transaction.id
    )
    alone = select(func.count(TransactionSplit.id))
    with viewing_as(household["blair"]):
        assert db_session.scalar(joined) == 5
        assert db_session.scalar(outer) == 5
        assert db_session.scalar(alone) == 5
