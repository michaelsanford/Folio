"""Editing one transaction moves its account's balance by the difference.

``create/update/delete_transaction`` apply the change in a transaction's
contribution to its account's balance instead of re-summing the account's
history. These tests hold the incremental result to the full re-sum
(``recalculate_account_balances``) across a long mixed sequence of edits, and
check that an edit never scans the account's transactions and that two
concurrent edits to one account are both kept.
"""
import random
import threading
from datetime import date, datetime, time, timedelta, timezone

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import clock
from app.core.database import Base
from app.core.db_retry import retry_on_conflict
from app.models.account import Account, AccountType
from app.models.snapshot import AccountBalanceSnapshot
from app.schemas.transaction import TransactionCreate, TransactionUpdate
from app.services.ledger.transactions import (
    anchor_account_balance,
    apply_balance_deltas,
    create_transaction,
    delete_transaction,
    ledger_contribution,
    recalculate_account_balances,
    update_transaction,
)
from tests.b_query_counter import count_queries

ANCHOR_DAY = date(2026, 6, 30)


def _account(db: Session, name: str, type_: AccountType, balance_cents: int | None) -> Account:
    account = Account(name=name, type=type_, current_balance=0.0)
    db.add(account)
    db.flush()
    if balance_cents is not None:
        anchor_account_balance(account, balance_cents, ANCHOR_DAY)
    recalculate_account_balances(db, [account.id], commit=False)
    db.commit()
    return account


@pytest.fixture
def accounts(db_session):
    return [
        _account(db_session, "Chequing", AccountType.CHECKING, 150_000),
        _account(db_session, "Visa", AccountType.CREDIT_CARD, 42_000),  # liability: owed
        _account(db_session, "Savings", AccountType.SAVINGS, None),  # no anchor: sum of all
    ]


def _stored_balances(db: Session, ids: list[str]) -> dict[str, int]:
    rows = db.execute(select(Account.id, Account.current_balance_cents).where(Account.id.in_(ids)))
    return dict(rows.all())


def _assert_matches_full_resum(db: Session, ids: list[str]) -> None:
    incremental = _stored_balances(db, ids)
    recalculated = recalculate_account_balances(db, ids, commit=False)
    assert {k: round(v * 100) for k, v in recalculated.items()} == incremental
    today = clock.today()
    for account_id, cents in incremental.items():
        snap = db.scalars(
            select(AccountBalanceSnapshot).where(
                AccountBalanceSnapshot.account_id == account_id, AccountBalanceSnapshot.as_of_date == today
            )
        ).one()
        assert snap.balance_cents == cents


def _random_moment(rng: random.Random):
    """Dates around the anchor day, edges included, some time-zone aware."""
    choice = rng.randrange(8)
    if choice == 0:
        return datetime.combine(ANCHOR_DAY, time.min)  # on the anchor day: already in it
    if choice == 1:
        return datetime.combine(ANCHOR_DAY, time(23, 59, 59))
    if choice == 2:
        return datetime.combine(ANCHOR_DAY + timedelta(days=1), time.min)  # first counted moment
    if choice == 3:
        # 02:00 on July 1 at UTC+5 is June 30 21:00 UTC: stored before the cutoff.
        return datetime(2026, 7, 1, 2, 0, tzinfo=timezone(timedelta(hours=5)))
    if choice == 4:
        return datetime(2026, 6, 30, 22, 0, tzinfo=timezone(timedelta(hours=-4)))  # July 1 02:00 UTC
    day = ANCHOR_DAY + timedelta(days=rng.randint(-20, 20))
    return datetime.combine(day, time(rng.randint(0, 23), rng.randint(0, 59)))


@pytest.mark.parametrize("seed", [1, 2, 3])
def test_incremental_balances_equal_a_full_resum_after_mixed_edits(db_session, accounts, seed):
    rng = random.Random(seed)  # noqa: S311 - reproducible test data
    ids = [a.id for a in accounts]
    live: list[str] = []

    for _ in range(60):
        op = rng.choice(["create", "create", "amount", "date", "move", "move_and_date", "splits_only", "delete"])
        if op == "create" or not live:
            txn = create_transaction(
                db_session,
                TransactionCreate(
                    account_id=rng.choice(ids),
                    transaction_date=_random_moment(rng),
                    raw_payee="Shop",
                    amount=rng.randint(-50_000, 50_000) / 100,
                ),
            )
            live.append(txn.id)
        elif op == "delete":
            delete_transaction(db_session, live.pop(rng.randrange(len(live))))
        else:
            target = rng.choice(live)
            change: dict = {}
            if op == "amount":
                change["amount"] = rng.randint(-50_000, 50_000) / 100
            if op in ("date", "move_and_date"):
                change["transaction_date"] = _random_moment(rng)
            if op in ("move", "move_and_date"):
                change["account_id"] = rng.choice(ids)
            if op == "splits_only":
                change["notes"] = "touched"
            update_transaction(db_session, target, TransactionUpdate(**change))
        _assert_matches_full_resum(db_session, ids)


def test_liability_balance_moves_by_the_negated_amount(db_session, accounts):
    _, visa, _ = accounts
    assert visa.current_balance_cents == 42_000
    txn = create_transaction(
        db_session,
        TransactionCreate(account_id=visa.id, transaction_date=datetime(2026, 7, 2), raw_payee="Store", amount=-25.0),
    )
    assert _stored_balances(db_session, [visa.id])[visa.id] == 44_500  # a purchase raises what is owed
    update_transaction(db_session, txn.id, TransactionUpdate(transaction_date=datetime(2026, 6, 29)))
    assert _stored_balances(db_session, [visa.id])[visa.id] == 42_000  # now inside the anchor


def test_contribution_follows_the_anchor_rule(db_session, accounts):
    chequing, _, savings = accounts
    assert ledger_contribution(chequing, 500, datetime(2026, 6, 30, 23, 59)) == 0
    assert ledger_contribution(chequing, 500, datetime(2026, 7, 1)) == 500
    assert ledger_contribution(chequing, 500, date(2026, 7, 1)) == 500
    assert ledger_contribution(savings, 500, datetime(2000, 1, 1)) == 500


def test_an_edit_does_not_rescan_the_accounts_transactions(db_session, accounts):
    chequing, visa, _ = accounts
    for day in range(1, 30):
        create_transaction(
            db_session,
            TransactionCreate(account_id=chequing.id, transaction_date=datetime(2026, 7, day), raw_payee="P", amount=-1.0),
        )
    txn = create_transaction(
        db_session,
        TransactionCreate(account_id=chequing.id, transaction_date=datetime(2026, 7, 1), raw_payee="Q", amount=-1.0),
    )
    db_session.expire_all()

    def scans(statements):
        return [s for s in statements if "sum(" in s.lower() or "group by" in s.lower()]

    with count_queries(db_session) as statements:
        update_transaction(db_session, txn.id, TransactionUpdate(amount=-3.0, account_id=visa.id))
    assert not scans(statements), statements
    with count_queries(db_session) as created:
        create_transaction(
            db_session,
            TransactionCreate(account_id=chequing.id, transaction_date=datetime(2026, 7, 9), raw_payee="R", amount=-2.0),
        )
    assert not scans(created), created
    with count_queries(db_session) as deleted:
        delete_transaction(db_session, txn.id)
    assert not scans(deleted), deleted
    _assert_matches_full_resum(db_session, [chequing.id, visa.id])


def test_an_account_never_derived_from_its_ledger_is_summed_once(db_session):
    """A balance set directly (no snapshot yet) is not a base for a delta."""
    account = Account(name="Legacy", type=AccountType.CHECKING, current_balance=2500.0)
    db_session.add(account)
    db_session.commit()
    create_transaction(
        db_session,
        TransactionCreate(account_id=account.id, transaction_date=datetime(2026, 7, 2), raw_payee="A", amount=-30.0),
    )
    assert _stored_balances(db_session, [account.id])[account.id] == -3000
    create_transaction(
        db_session,
        TransactionCreate(account_id=account.id, transaction_date=datetime(2026, 7, 3), raw_payee="B", amount=-10.0),
    )
    assert _stored_balances(db_session, [account.id])[account.id] == -4000


def test_two_concurrent_edits_to_one_account_are_both_kept(scratch_db):
    """The second writer waits on the row the first one moved. At the
    database's snapshot isolation it then fails with a write conflict (never
    silently overwriting), and the replay -- what ``DbRetryMiddleware`` does
    for a request -- adds to the first one's result: no lost update."""
    _, scratch = scratch_db
    Base.metadata.create_all(bind=scratch)
    with Session(scratch) as setup:
        account = Account(name="Shared", type=AccountType.CHECKING, current_balance=0.0)
        setup.add(account)
        setup.flush()
        recalculate_account_balances(setup, [account.id])  # commits, with a snapshot
        account_id = account.id

    first = Session(scratch)
    second = Session(scratch)
    attempts = {"n": 0}
    try:
        apply_balance_deltas(first, {first.get(Account, account_id): 10_000})  # holds the row until commit

        done = threading.Event()
        errors: list[BaseException] = []

        def edit():
            attempts["n"] += 1
            apply_balance_deltas(second, {second.get(Account, account_id): 2_500})
            second.commit()

        def other_writer():
            try:
                retry_on_conflict(second, edit)
            except BaseException as exc:  # pragma: no cover - surfaced below
                errors.append(exc)
            finally:
                done.set()

        worker = threading.Thread(target=other_writer)
        worker.start()
        assert not done.wait(0.5), "the second writer should wait for the first"
        first.commit()
        worker.join(10)
        assert not errors, errors
    finally:
        first.close()
        second.close()

    assert attempts["n"] == 2  # the conflict surfaced and was replayed
    with Session(scratch) as check:
        assert check.get(Account, account_id).current_balance_cents == 12_500
        snapshot = check.scalars(select(AccountBalanceSnapshot).where(AccountBalanceSnapshot.account_id == account_id)).one()
        assert snapshot.balance_cents == 12_500


def test_investment_balance_with_holdings_is_left_to_revaluation(db_session):
    """An investment account with holdings is valued from them; transactions
    (edits, imports) don't move its balance. Without holdings it follows its
    transactions like any account."""
    from app.models.investment import Holding, Security
    from app.services.ledger.transactions import recalculate_account_balances

    held = _account(db_session, "TFSA held", AccountType.TFSA, 5_000_000)
    cash_only = _account(db_session, "TFSA cash", AccountType.TFSA, None)
    sec = Security(symbol="ZZHOLD", name="Held", currency="CAD")
    db_session.add(sec)
    db_session.flush()
    db_session.add(Holding(account_id=held.id, security_id=sec.id))
    db_session.commit()

    for account in (held, cash_only):
        txn = create_transaction(db_session, TransactionCreate(
            account_id=account.id, transaction_date=datetime(2026, 1, 5), raw_payee="Deposit", amount=250.0,
        ))
        update_transaction(db_session, txn.id, TransactionUpdate(amount=300.0))
    recalculate_account_balances(db_session, [held.id, cash_only.id])

    db_session.refresh(held)
    db_session.refresh(cash_only)
    assert held.current_balance_cents == 5_000_000
    assert cash_only.current_balance_cents == 30_000
