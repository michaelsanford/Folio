"""Who may see which accounts: one filter applied to every ORM query.

Each account is owned by zero or more household members (``account_owners``)
and has a visibility (``AccountVisibility``):

- HOUSEHOLD (or NULL): everyone who can sign in sees it and its rows.
- TOTALS: others count it in household totals, but never see its name,
  details or transactions.
- PRIVATE: only its owners -- the sign-ins linked to one of its owner members
  -- know it exists.

``authorize`` (core/actor.py) records the signed-in person as the request's
*viewer*. A ``do_orm_execute`` listener then adds ``with_loader_criteria`` to
every ORM SELECT, restricting ``Account`` and every table that hangs off an
account (transactions and their splits, balance snapshots, holdings,
investment activity, statement files, receipts, transaction tags, bills,
reconciliations) to what the viewer may see. A statement
file tied to no account (not imported yet, or covering several) could be about
any of them, so only whoever uploaded it sees it. A hidden
account is therefore simply absent: lists leave it out and lookups by id are
404s, with no per-endpoint code. Writes go through rows loaded this way (or
through ids selected this way), so they cannot reach a hidden account either.

Two scopes:

- *detail* (default): HOUSEHOLD accounts and the viewer's own.
- *totals*: also others' TOTALS accounts. Only endpoints that return sums --
  never rows that identify an account or a transaction -- enter it, with
  ``totals_scope()``.

The viewer's visible account ids are resolved once per session and bound as
an IN list (see "visible-id cache" below for when they are resolved again).

Code with no viewer (the CLI, migrations, startup seeding, tests calling
services directly) and the single-passphrase owner see everything. Work that
must be complete regardless of the viewer (building a closed-year archive,
the closed-period check) runs inside ``unrestricted()``.
"""
from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from itertools import chain

from sqlalchemy import Select, and_, event, or_, select
from sqlalchemy.orm import ORMExecuteState, Session, with_loader_criteria
from sqlalchemy.sql import visitors
from sqlalchemy.sql.selectable import AliasedReturnsRows, TableClause

from app.models.account import Account, account_owners
from app.models.account_valuation import AccountValuation
from app.models.household import HouseholdMember
from app.models.investment import Holding, InvestmentActivity
from app.models.loan_term import LoanPrepayment, LoanTerm
from app.models.receipt import Receipt
from app.models.reconciliation import Reconciliation
from app.models.recurring_item import RecurringItem
from app.models.snapshot import AccountBalanceSnapshot
from app.models.statement_file import StatementFile
from app.models.tag import TransactionTag
from app.models.transaction import Transaction, TransactionSplit

DETAIL = "detail"
TOTALS = "totals"


@dataclass(frozen=True)
class Viewer:
    member_id: str | None
    unrestricted: bool = False
    user_key: str | None = None


_viewer: ContextVar[Viewer | None] = ContextVar("folio_viewer", default=None)
_scope: ContextVar[str] = ContextVar("folio_visibility_scope", default=DETAIL)
_bypass: ContextVar[bool] = ContextVar("folio_visibility_bypass", default=False)

# Never matches a real member id or user key: a viewer linked to no member owns nothing.
_NO_MEMBER = ""


def set_viewer(member_id: str | None, unrestricted: bool, user_key: str | None = None) -> None:
    _viewer.set(Viewer(member_id=member_id, unrestricted=unrestricted, user_key=user_key))


def clear_viewer() -> None:
    _viewer.set(None)


def current_viewer() -> Viewer | None:
    return _viewer.get()


def is_restricted() -> bool:
    viewer = _viewer.get()
    return viewer is not None and not viewer.unrestricted and not _bypass.get()


@contextmanager
def totals_scope() -> Iterator[None]:
    """Also count others' TOTALS accounts (sums only, never identifying rows)."""
    token = _scope.set(TOTALS)
    try:
        yield
    finally:
        _scope.reset(token)


@contextmanager
def detail_scope() -> Iterator[None]:
    """Back to detail inside a totals route (e.g. a response that names payees)."""
    token = _scope.set(DETAIL)
    try:
        yield
    finally:
        _scope.reset(token)


async def totals_view() -> None:
    """Router dependency for aggregate routes: count others' TOTALS accounts.

    ``async`` so the scope is set in the request's own context, which the
    endpoint (run in the threadpool) inherits.
    """
    _scope.set(TOTALS)


@contextmanager
def unrestricted() -> Iterator[None]:
    """See every account, whoever is signed in."""
    token = _bypass.set(True)
    try:
        yield
    finally:
        _bypass.reset(token)


# ----------------------------------------------------------------- visible-id cache
#
# The visible accounts are resolved once per session (one request) -- both
# scopes in one small query -- then bound into every query as an IN list,
# instead of a visibility subquery in every statement. The cache lives in ``Session.info`` and is dropped
# whenever what it was computed from may have changed:
#
# - a flush that writes an Account or a HouseholdMember (visibility, owners --
#   the ``account_owners`` rows are flushed through those two -- creation,
#   deletion);
# - any statement that is not a SELECT (bulk ORM writes, Core DML, raw SQL);
# - the end of any transaction or savepoint (commit, rollback), so a rolled
#   back account never lingers and a later transaction re-reads the database.
#
# A query issued while such a change is still pending (not yet flushed)
# resolves afresh and is not cached, so autoflush-off sessions behave exactly
# as the per-statement subquery did. The key includes the viewer's member id,
# so a session reused across viewers (tests) never shares ids between them.

_CACHE_KEY = "folio_visible_account_ids"
# Set on the query that resolves the ids, so the listener leaves it alone.
_RESOLVING = "folio_visibility_resolving"
# Rows whose changes can change who sees which account.
_AFFECTS_VISIBILITY = (Account, HouseholdMember)


def _forget(session: Session) -> None:
    session.info.pop(_CACHE_KEY, None)


def _pending_visibility_change(session: Session) -> bool:
    return any(
        isinstance(obj, _AFFECTS_VISIBILITY) for obj in chain(session.new, session.dirty, session.deleted)
    )


def _resolve(session: Session, member_id: str) -> dict[bool, tuple[str, ...]]:
    """The member's visible account ids, ``{totals: ids}``, in one query."""
    owned = Account.id.in_(select(account_owners.c.account_id).where(account_owners.c.member_id == member_id))
    stmt = (
        select(Account.id, Account.visibility, owned)
        .where(or_(Account.visibility.is_(None), Account.visibility.in_(["HOUSEHOLD", "TOTALS"]), owned))
        .execution_options(**{_RESOLVING: True})
    )
    detail: list[str] = []
    totals_only: list[str] = []
    for account_id, visibility, is_owner in session.execute(stmt):
        if is_owner or visibility is None or visibility == "HOUSEHOLD":
            detail.append(account_id)
        elif visibility == "TOTALS":
            totals_only.append(account_id)
    return {False: tuple(sorted(detail)), True: tuple(sorted(detail + totals_only))}


def _visible_ids(session: Session, member_id: str, totals: bool) -> tuple[str, ...]:
    cached = session.info.get(_CACHE_KEY, {})
    if member_id in cached and not _pending_visibility_change(session):
        return cached[member_id][totals]
    # May autoflush, which empties the cache before it is refilled below.
    resolved = _resolve(session, member_id)
    if not _pending_visibility_change(session):
        session.info.setdefault(_CACHE_KEY, {})[member_id] = resolved
    return resolved[totals]


@event.listens_for(Session, "after_flush")
def _forget_on_flush(session: Session, _flush_context) -> None:
    # new/dirty/deleted still hold the pre-flush state here.
    if _pending_visibility_change(session):
        _forget(session)


@event.listens_for(Session, "after_transaction_end")
def _forget_on_transaction_end(session: Session, _transaction) -> None:
    _forget(session)


# ----------------------------------------------------------------- criteria


def _is_entity(element, model) -> bool:
    """``element`` is ``model``'s own table or mapper, not an alias of it."""
    entity = (getattr(element, "_annotations", None) or {}).get("parententity")
    if entity is not None:
        return entity.class_ is model and not entity.is_aliased_class
    return element is model or element is model.__table__


def _is_split_link(onclause) -> bool:
    """``onclause`` is exactly ``split.transaction_id == transaction.id``."""
    if onclause is None:
        return False
    return bool(
        onclause.compare(TransactionSplit.transaction_id == Transaction.id)
        or onclause.compare(Transaction.id == TransactionSplit.transaction_id)
    )


def _splits_reached_through_transactions(statement) -> bool:
    """Whether every split row the statement reads hangs off a ``Transaction``
    row it also reads -- which the transaction criteria already restrict -- so
    the split criteria (a subquery) can be left out. True when either:

    - it INNER JOINs splits to their own transactions (``join(Transaction.splits)``
      or ``join(Transaction, TransactionSplit.transaction_id == Transaction.id)``);
    - it selects ``Transaction`` alone and never names splits, so splits can only
      arrive through an eager load hung off those transactions (the ledger list's
      ``joinedload(Transaction.splits)``).

    Conservative: a nested SELECT or an alias anywhere in the statement, or a
    join of any other shape -- outer, an inferred ON clause, an explicit left
    side -- keeps the split criteria.
    """
    if not isinstance(statement, Select):
        return False
    names_splits = False
    for element in visitors.iterate(statement):
        if element is not statement and isinstance(element, (Select, AliasedReturnsRows)):
            return False
        table = element if isinstance(element, TableClause) else getattr(element, "table", None)
        if isinstance(table, TableClause) and table.name == TransactionSplit.__tablename__:
            names_splits = True

    joins = statement._setup_joins
    for target, onclause, from_, flags in joins:
        if flags.get("isouter") or flags.get("full") or from_ is not None:
            continue
        if onclause is None and (target is Transaction.splits or target is TransactionSplit.transaction):
            return True
        if (_is_entity(target, Transaction) or _is_entity(target, TransactionSplit)) and _is_split_link(onclause):
            return True

    if joins or names_splits:
        return False
    entities = statement.column_descriptions
    return (
        len(entities) == 1
        and entities[0].get("expr") is Transaction
        and not entities[0].get("aliased")
    )


def _criteria(ids: tuple[str, ...], uploader: str, *, splits_joined: bool) -> list:
    """Loader criteria restricting every account-bound entity to ``ids``.

    Lambdas, so aliased entities (the transfer matcher's self-join) are
    filtered too. ``ids`` and ``uploader`` are their only closure values:
    SQLAlchemy binds them as parameters (``ids`` as an expanding IN), so the
    compiled SQL is cached once per shape.
    """
    account = lambda cls: cls.id.in_(ids)  # noqa: E731
    child = lambda cls: cls.account_id.in_(ids)  # noqa: E731
    statement = lambda cls: or_(  # noqa: E731
        cls.account_id.in_(ids), and_(cls.account_id.is_(None), cls.created_by == uploader)
    )
    split = lambda cls: cls.transaction_id.in_(  # noqa: E731
        select(Transaction.id).where(Transaction.account_id.in_(ids))
    )

    options = [with_loader_criteria(Account, account, include_aliases=True)]
    for model in (
        Transaction, AccountBalanceSnapshot, AccountValuation, Holding, InvestmentActivity,
        LoanTerm, LoanPrepayment, RecurringItem, Reconciliation,
    ):
        options.append(with_loader_criteria(model, child, include_aliases=True))
    options.append(with_loader_criteria(StatementFile, statement, include_aliases=True))
    # Tags and receipts are seen with their transaction, as splits are.
    for model in (Receipt, TransactionTag):
        options.append(with_loader_criteria(model, split, include_aliases=True))
    if not splits_joined:
        options.append(with_loader_criteria(TransactionSplit, split, include_aliases=True))
    return options


@event.listens_for(Session, "do_orm_execute")
def _restrict_to_visible_accounts(state: ORMExecuteState) -> None:
    if not state.is_select:
        # A write may change who sees what; resolve again next time.
        _forget(state.session)
        return
    if not is_restricted() or state.execution_options.get(_RESOLVING):
        return
    viewer = _viewer.get()
    ids = _visible_ids(state.session, viewer.member_id or _NO_MEMBER, _scope.get() == TOTALS)
    state.statement = state.statement.options(
        *_criteria(ids, viewer.user_key or _NO_MEMBER, splits_joined=_splits_reached_through_transactions(state.statement))
    )


def visible_account_ids(db: Session) -> set[str]:
    """Ids of the accounts the viewer sees in detail (everything when unrestricted)."""
    if is_restricted():
        return set(_visible_ids(db, _viewer.get().member_id or _NO_MEMBER, totals=False))
    token = _scope.set(DETAIL)
    try:
        return set(db.scalars(select(Account.id)))
    finally:
        _scope.reset(token)
