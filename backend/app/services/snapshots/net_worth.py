"""Net worth at past month ends, worked out from the records each time.

A balance recorded on the day it was computed only covers the time since
someone started using Folio, and goes stale when an older transaction is added
or corrected. So each account's past balance comes from the best record there
is of it:

* **Ledger accounts**: today's balance less every later transaction.
* **Loans with terms**: the payment schedule, before the balance was entered.
* **Homes, vehicles, other assets**: a straight line between entered values.
* **Investments**: the value recorded then, else the holdings at that day's prices.

A closed account counts like any other before the day it was closed, and is
zero from then on.

Before all that, a recorded balance is used if there is one. Otherwise the
balance is unknown: the account is left out of that month and named in
``missing``, and a month in which nothing is known has no figures at all.
"""
from __future__ import annotations

from bisect import bisect_right
from collections import defaultdict
from collections.abc import Collection, Mapping
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from decimal import Decimal

from dateutil.relativedelta import relativedelta
from sqlalchemy import and_, func, or_
from sqlalchemy.orm import Session, selectinload

from app.core import clock
from app.core.money import from_cents, round_half_up_cents, to_cents
from app.models.account import TERM_LOAN_TYPES, VALUED_BY_HAND_TYPES, Account, balance_from_ledger_cents
from app.models.account_valuation import AccountValuation
from app.models.investment import InvestmentActivity
from app.models.snapshot import AccountBalanceSnapshot
from app.models.transaction import Transaction
from app.services.fx import household_amount_cents
from app.services.investments.history import AccountHistory
from app.services.investments.performance import PositionValuer, load_holdings
from app.services.ledger.transactions import accounts_valued_from_holdings
from app.services.loans.amortization import generate_amortization_schedule


@dataclass(frozen=True)
class MonthEnd:
    """Household totals at the end of a month; None when nothing is known of it."""

    label: str
    assets: float | None
    liabilities: float | None
    net_worth: float | None


@dataclass(frozen=True)
class SinceLastMonth:
    """How far net worth has moved since the last month end, over the accounts
    whose balance was known then (or that started from zero since)."""

    amount: float
    # Accounts left out: their whole balance would read as a gain or a loss.
    left_out: frozenset[str]


@dataclass
class NetWorthSeries:
    points: list[MonthEnd] = field(default_factory=list)
    # Accounts left out of at least one month that has figures.
    missing: set[str] = field(default_factory=set)
    # Accounts with a value drawn between two entered ones.
    estimated: set[str] = field(default_factory=set)
    # None when nothing is known of the last month end.
    since_last_month: SinceLastMonth | None = None


class _Dated:
    """Amounts by day; each holds until the next."""

    def __init__(self) -> None:
        self.days: list[date] = []
        self.cents: list[int] = []

    def add(self, day: date, cents: int) -> None:
        """Days must come in order; the last amount of a day wins."""
        if self.days and self.days[-1] == day:
            self.cents[-1] = cents
        else:
            self.days.append(day)
            self.cents.append(cents)

    def on(self, day: date) -> int | None:
        pos = bisect_right(self.days, day)
        return self.cents[pos - 1] if pos else None


def _between(points: _Dated, day: date) -> tuple[int, bool] | None:
    """The value on ``day`` along a straight line between entered values, and
    whether it is an estimate. None before the first."""
    pos = bisect_right(points.days, day)
    if pos == 0:
        return None
    start, low = points.days[pos - 1], points.cents[pos - 1]
    if start == day or pos == len(points.days):
        return low, False
    end, high = points.days[pos], points.cents[pos]
    share = Decimal((day - start).days) / (end - start).days
    return low + round_half_up_cents((high - low) * share), True


class _Records:
    """Everything needed to value the accounts at ``ends``, in a fixed number of queries
    (plus a few for each investment account whose recorded values start too late)."""

    def __init__(self, db: Session, accounts: list[Account], ends: list[date]) -> None:
        self._db = db
        self._ends = ends
        ids = [a.id for a in accounts]
        self._from_holdings = accounts_valued_from_holdings(db, accounts)
        self._snapshots = self._load_snapshots(ids)
        self._later, self._first_day = self._load_transactions(ids)
        self._valuations = self._load_valuations([a.id for a in accounts if a.type in VALUED_BY_HAND_TYPES])
        self._schedules = {a.id: _schedule(a) for a in accounts if a.type in TERM_LOAN_TYPES and a.terms}
        # (account, month end) before an investment account's first record.
        self._unopened: set[tuple[str, date]] = set()
        self._holding_values = self._value_holdings([a for a in accounts if a.id in self._from_holdings])

    # ---------------------------------------------------------------- loading

    def _load_snapshots(self, ids: list[str]) -> dict[str, _Dated]:
        """The last recorded balance of each calendar month in the window, plus
        the one carried into it. Older ones are never read, so the dashboard
        does not slow down as years pile up."""
        snap = AccountBalanceSnapshot
        window_start = self._ends[0].replace(day=1)
        latest_day = func.max(snap.as_of_date).label("as_of_date")
        per_month = (
            self._db.query(snap.account_id.label("account_id"), latest_day)
            .filter(
                snap.account_id.in_(ids), snap.as_of_date >= window_start, snap.as_of_date <= self._ends[-1]
            )
            .group_by(snap.account_id, func.to_char(snap.as_of_date, "YYYY-MM"))
            .subquery()
        )
        before = (
            self._db.query(snap.account_id.label("account_id"), latest_day)
            .filter(snap.account_id.in_(ids), snap.as_of_date < window_start)
            .group_by(snap.account_id)
            .subquery()
        )
        rows = []
        for latest in (before, per_month):
            rows += (
                self._db.query(snap.account_id, snap.as_of_date, snap.balance_cents)
                .join(latest, and_(snap.account_id == latest.c.account_id, snap.as_of_date == latest.c.as_of_date))
                .all()
            )
        found: dict[str, _Dated] = defaultdict(_Dated)
        for account_id, day, cents in sorted(tuple(r) for r in rows):
            found[account_id].add(day, cents)
        return found

    def _load_transactions(self, ids: list[str]) -> tuple[dict[str, dict[str, int]], dict[str, date]]:
        """Per account: what each month after the first month end moved
        ("YYYY-MM" -> cents, cash-flow sign), and the day of its first transaction."""
        month = func.to_char(Transaction.transaction_date, "YYYY-MM")
        after_first = datetime.combine(self._ends[0] + timedelta(days=1), time.min)
        later: dict[str, dict[str, int]] = defaultdict(dict)
        for account_id, label, cents in (
            self._db.query(Transaction.account_id, month, func.sum(Transaction.amount_cents))
            .filter(Transaction.account_id.in_(ids), Transaction.transaction_date >= after_first)
            .group_by(Transaction.account_id, month)
        ):
            later[account_id][label] = int(cents or 0)
        first = {
            account_id: when.date()
            for account_id, when in self._db.query(
                Transaction.account_id, func.min(Transaction.transaction_date)
            )
            .filter(Transaction.account_id.in_(ids))
            .group_by(Transaction.account_id)
        }
        return later, first

    def _load_valuations(self, ids: list[str]) -> dict[str, _Dated]:
        found: dict[str, _Dated] = defaultdict(_Dated)
        if ids:
            for row in (
                self._db.query(AccountValuation)
                .filter(AccountValuation.account_id.in_(ids))
                .order_by(AccountValuation.as_of_date.asc())
            ):
                found[row.account_id].add(row.as_of_date, row.value_cents)
        return found

    def _value_holdings(self, accounts: list[Account]) -> dict[str, dict[date, int | None]]:
        """Investment accounts at the month ends before their first recorded value."""
        wanted = {
            a.id: days for a in accounts if (days := [d for d in self._ends[:-1] if self._snapshots[a.id].on(d) is None])
        }
        if not wanted:
            return {}
        today = clock.today()
        holdings = defaultdict(list)
        for h in load_holdings(self._db, list(wanted)):
            holdings[h.account_id].append(h)
        activities = defaultdict(list)
        for a in (
            self._db.query(InvestmentActivity)
            .filter(InvestmentActivity.account_id.in_(list(wanted)), InvestmentActivity.trade_date <= today)
            .order_by(InvestmentActivity.trade_date.asc())
        ):
            activities[a.account_id].append(a)
        values = {}
        for account in accounts:
            if account.id not in wanted:
                continue
            days = wanted[account.id]
            held = holdings[account.id]
            history = AccountHistory(
                held,
                activities[account.id],
                today,
                account.current_balance_cents or 0,
                PositionValuer(self._db, held, [*days, today]),
            )
            values[account.id] = {day: history.value_on(day) for day in days}
            for day in days:
                if values[account.id][day] == 0 and history.begins_after(day):
                    values[account.id][day] = None
                    self._unopened.add((account.id, day))
        return values

    # ---------------------------------------------------------------- reading

    def balance(self, account: Account, day: date) -> tuple[int | None, bool]:
        """(balance in cents at the end of a past month, whether it is an
        estimate); a None balance is unknown. Liabilities are positive when owed."""
        if account.id in self._from_holdings:
            recorded = self._snapshots[account.id].on(day)
            if recorded is None:
                recorded = self._holding_values.get(account.id, {}).get(day)
            return recorded, False

        entered = account.balance_anchor_date
        if entered is not None and day >= entered:
            return self._ledger_balance(account, day), False

        if schedule := self._schedules.get(account.id):
            scheduled = schedule.on(day)
            if scheduled is not None:
                return scheduled, False
        if entered is not None and account.id in self._valuations:
            points = _Dated()
            values = self._valuations[account.id]
            for when, cents in zip(values.days, values.cents):
                if when < entered:
                    points.add(when, cents)
            points.add(entered, account.balance_anchor_cents or 0)
            if (value := _between(points, day)) is not None:
                return value

        first = self._first_day.get(account.id)
        if first is not None and first <= day:
            return self._ledger_balance(account, day), False
        return self._snapshots[account.id].on(day), False

    def not_open_yet(self, account: Account, day: date) -> bool:
        """Whether an unknown balance is simply nothing: the records start later, from zero."""
        if account.id in self._from_holdings:
            return (account.id, day) in self._unopened
        if account.id in self._schedules:
            borrowed = account.loan_origination_date
            return borrowed is not None and day < borrowed.date()
        return self._ledger_balance(account, day) == 0

    def _ledger_balance(self, account: Account, day: date) -> int:
        """Today's balance with every later transaction undone."""
        month = day.strftime("%Y-%m")
        later = sum(cents for label, cents in self._later[account.id].items() if label > month)
        return (account.current_balance_cents or 0) - balance_from_ledger_cents(account.type, later)


def _schedule(account: Account) -> _Dated:
    """What a loan's terms say was owed, from the start of the first term."""
    owed = _Dated()
    terms = sorted(account.terms, key=lambda t: t.start_date)
    # A term entered with a later balance has rows past the next one's start.
    ends = {term.id: following.start_date.isoformat() for term, following in zip(terms, terms[1:])}
    rows = [
        row
        for row in generate_amortization_schedule(account).schedule
        if row.term_id not in ends or row.payment_date <= ends[row.term_id]
    ]
    if rows:
        first = rows[0]
        owed.add(
            terms[0].start_date,
            to_cents(first.remaining_balance) + to_cents(first.principal) + to_cents(first.extra_principal),
        )
    for row in rows:
        owed.add(date.fromisoformat(row.payment_date), to_cents(row.remaining_balance))
    return owed


def _month_ends(months: int) -> list[tuple[str, date]]:
    now = clock.now_local()
    ends = []
    for back in range(months - 1, -1, -1):
        month = now - relativedelta(months=back)
        next_month = date(month.year, month.month, 1) + relativedelta(months=1)
        ends.append((month.strftime("%b %Y"), next_month - timedelta(days=1)))
    return ends


def net_worth_series(
    db: Session,
    asset_types: Collection,
    liability_types: Collection,
    months: int = 12,
    exclude_account_ids: Collection[str] = (),
    rates: Mapping | None = None,
) -> NetWorthSeries:
    """Net worth at each of the last ``months`` month ends; the current month is today's.

    Other-currency accounts are converted with ``rates`` (the stored rates); an
    account whose currency has none is left out.
    """
    excluded = set(exclude_account_ids)
    counted_types = set(asset_types) | set(liability_types)
    ends = _month_ends(months)
    accounts = [
        a
        for a in db.query(Account)
        .options(selectinload(Account.terms), selectinload(Account.prepayments))
        # Closed ones too, while they were still open in some month shown.
        .filter(or_(Account.is_active.is_(True), Account.closed_on > ends[0][1]))
        if a.id not in excluded and a.type in counted_types
    ]
    series = NetWorthSeries()
    if not accounts:
        return series

    records = _Records(db, accounts, [end for _, end in ends])
    last_net_cents: int | None = None
    left_out: set[str] = set()
    for label, end in ends:
        assets = liabilities = comparable = 0
        known = end == ends[-1][1]
        unknown: set[str] = set()
        for account in accounts:
            if not account.is_active and account.closed_on is not None and end >= account.closed_on:
                cents, estimated = 0, False
            elif end == ends[-1][1]:
                cents, estimated = account.current_balance_cents or 0, False
            else:
                cents, estimated = records.balance(account, end)
            if cents is None:
                if not records.not_open_yet(account, end):
                    unknown.add(account.id)
                continue
            known = True
            if estimated:
                series.estimated.add(account.id)
            cents = household_amount_cents(cents, account.currency, rates or {})
            owed = account.type in liability_types
            if owed:
                liabilities += cents  # owed is positive; a card in credit is negative
            else:
                assets += cents
            if account.id not in left_out:
                comparable += -cents if owed else cents
        if not known:
            series.points.append(MonthEnd(label, None, None, None))
            continue
        series.missing |= unknown
        if len(ends) > 1 and end == ends[-2][1]:
            last_net_cents, left_out = assets - liabilities, unknown
        elif end == ends[-1][1] and last_net_cents is not None:
            series.since_last_month = SinceLastMonth(
                float(from_cents(comparable - last_net_cents)), frozenset(left_out)
            )
        series.points.append(
            MonthEnd(
                label,
                float(from_cents(assets)),
                float(from_cents(liabilities)),
                float(from_cents(assets - liabilities)),
            )
        )
    return series
