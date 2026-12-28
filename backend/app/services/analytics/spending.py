"""Income or spending over any date range, grouped by category, payee, member, account, tag or month.

Counts exactly what the dashboard counts: the same ``split_kind_case``
(transfers and transfer categories left out, refunds netted against their
category, uncategorized rows classified by sign), inactive accounts included,
and each account's currency converted with the stored rates.

Scope: always *detail*, even if a caller entered ``totals_scope``. The
dashboard counts others' TOTALS accounts, which is safe for a whole month but
not here: with free date ranges and filters, subtracting two results would
isolate a single hidden transaction. So for someone who cannot see every
account, these totals can be lower than the dashboard's.

A transaction with several tags counts fully in each, so tag groups add up to
more than the total.
"""
from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import Any, Literal

from dateutil.relativedelta import relativedelta
from sqlalchemy import and_, exists, extract, func, select
from sqlalchemy.orm import Session

from app.core.household import current_household_id
from app.core.money import from_cents
from app.core.visibility import detail_scope
from app.models.account import Account
from app.models.category import Category, CategoryType
from app.models.household import HouseholdMember
from app.models.tag import Tag, TransactionTag
from app.models.transaction import Transaction, TransactionSplit
from app.services.analytics.classification import split_kind_case
from app.services.fx import household_amount_cents, load_rates, unconverted

GroupBy = Literal["category", "payee", "member", "account", "tag", "month"]
Kind = Literal["expense", "income"]
Compare = Literal["previous_year", "previous_period"]

UNCATEGORIZED = "uncategorized"
UNASSIGNED = "unassigned"
UNTAGGED = "untagged"
MAX_GROUPS = 200


class NotFound(ValueError):
    """A filter names something that doesn't exist or that the person can't see."""


@dataclass
class Group:
    id: str
    label: str
    color: str | None = None
    icon: str | None = None
    cents: int = 0
    count: int = 0
    # {"YYYY-MM": [cents, transaction count]}
    months: dict[str, list[int]] = field(default_factory=lambda: defaultdict(lambda: [0, 0]))


@dataclass(frozen=True)
class Filters:
    """Conditions for the optional filters, the category's kept apart."""

    others: list
    category: list

    @property
    def all(self) -> list:
        return [*self.others, *self.category]


@dataclass
class Tally:
    """One period's figures, in cents as stored (spending is positive)."""

    groups: dict[str, Group]
    month_cents: dict[str, int]
    transaction_count: int
    currencies: set[str]

    @property
    def total_cents(self) -> int:
        return sum(self.month_cents.values())


def dollars(cents: int) -> float:
    return float(from_cents(cents))


def share_percent(cents: int, total_cents: int) -> float | None:
    return round(cents / total_cents * 100, 1) if total_cents > 0 else None


def _between(start_date: date, end_date: date) -> list:
    """Both days included. Transaction datetimes are naive household-local."""
    return [
        Transaction.transaction_date >= datetime.combine(start_date, time.min),
        Transaction.transaction_date < datetime.combine(end_date + timedelta(days=1), time.min),
    ]


def _check_dates(start_date: date, end_date: date) -> None:
    if end_date < start_date:
        raise ValueError("end_date must be on or after start_date.")
    if start_date.year < 1900 or end_date.year > 2100:
        raise ValueError("Dates must be between 1900 and 2100.")


def month_keys(start_date: date, end_date: date) -> list[str]:
    """Every "YYYY-MM" from the start date's month to the end date's."""
    first = start_date.year * 12 + start_date.month - 1
    last = end_date.year * 12 + end_date.month - 1
    return [f"{index // 12:04d}-{index % 12 + 1:02d}" for index in range(first, last + 1)]


def _ends_month(day: date) -> bool:
    return (day + timedelta(days=1)).day == 1


def compared_range(start_date: date, end_date: date, compare: Compare) -> tuple[date, date]:
    """The earlier dates that ``start_date`` to ``end_date`` are compared with."""
    if compare == "previous_year":
        a_year = relativedelta(years=1)
        # relativedelta turns 29 February into 28 February; day=31 is the month's last day.
        end = end_date - a_year + (relativedelta(day=31) if _ends_month(end_date) else relativedelta())
        return start_date - a_year, end
    end = start_date - timedelta(days=1)
    if start_date.day == 1 and _ends_month(end_date):
        return start_date - relativedelta(months=len(month_keys(start_date, end_date))), end
    return start_date - (end_date - start_date) - timedelta(days=1), end


def filter_conditions(
    db: Session,
    account_id: str | None = None,
    category_id: str | None = None,
    member_id: str | None = None,
    tag_id: str | None = None,
) -> Filters:
    """An id that does not exist and one the caller may not see give the same error."""
    others, category_conditions = [], []
    if account_id is not None:
        if db.query(Account.id).filter(Account.id == account_id).first() is None:
            raise NotFound("Account not found.")
        others.append(Transaction.account_id == account_id)
    if category_id == UNCATEGORIZED:
        category_conditions.append(TransactionSplit.category_id.is_(None))
    elif category_id is not None:
        category = db.get(Category, category_id)
        if category is None:
            raise NotFound("Category not found.")
        if category.type == CategoryType.TRANSFER:
            raise ValueError("Transfer categories are neither income nor spending, so they are never counted here.")
        category_conditions.append(TransactionSplit.category_id == category_id)
    if member_id == UNASSIGNED:
        others.append(Transaction.is_unassigned())
    elif member_id is not None:
        if db.get(HouseholdMember, member_id) is None:
            raise NotFound("Household member not found.")
        others.append(Transaction.assigned_member_id == member_id)
    if tag_id is not None:
        household = current_household_id(db)
        if db.query(Tag.id).filter(Tag.id == tag_id, Tag.household_id == household).first() is None:
            raise NotFound("Tag not found.")
        # EXISTS, not a join: a join would repeat a transaction's rows per tag.
        # Correlated to the transaction alone: grouping by tag joins the tag links too.
        others.append(
            exists()
            .where(
                TransactionTag.transaction_id == Transaction.id,
                TransactionTag.tag_id == tag_id,
                TransactionTag.household_id == household,
            )
            .correlate(Transaction)
        )
    return Filters(others, category_conditions)


def has_records(db: Session, start_date: date, end_date: date, filters: Filters) -> bool:
    """Whether any income or spending is recorded then, whatever its category."""
    query = (
        select(TransactionSplit.id)
        .join(Transaction, TransactionSplit.transaction_id == Transaction.id)
        .join(Account, Transaction.account_id == Account.id)
        .outerjoin(Category, TransactionSplit.category_id == Category.id)
        .where(*_between(start_date, end_date), split_kind_case() != "TRANSFER", *filters.others)
        .limit(1)
    )
    return db.execute(query).first() is not None


def tally(
    db: Session,
    start_date: date,
    end_date: date,
    group_by: GroupBy,
    kind: Kind,
    filters: Filters,
    rates: Mapping[str, Decimal],
) -> Tally:
    """One period's groups and month totals. Call inside ``detail_scope``."""
    conditions = [*_between(start_date, end_date), split_kind_case() == kind.upper(), *filters.all]
    year = extract("year", Transaction.transaction_date).label("year")
    month = extract("month", Transaction.transaction_date).label("month")
    cents = func.sum(TransactionSplit.amount_cents).label("cents")
    count = func.count(func.distinct(Transaction.id)).label("txn_count")

    def from_splits(*columns):
        return (
            db.query(*columns)
            .select_from(TransactionSplit)
            .join(Transaction, TransactionSplit.transaction_id == Transaction.id)
            .join(Account, Transaction.account_id == Account.id)
            .outerjoin(Category, TransactionSplit.category_id == Category.id)
        )

    def grouped(*keys, joins: tuple = ()) -> list:
        query = from_splits(*keys, Account.currency.label("currency"), year, month, cents, count)
        for target, onclause in joins:
            query = query.outerjoin(target, onclause)
        return query.filter(*conditions).group_by(*keys, Account.currency, year, month).all()

    category_rows = grouped(
        TransactionSplit.category_id.label("key"),
        Category.name.label("label"),
        Category.color.label("color"),
        Category.icon.label("icon"),
    )
    if group_by == "category":
        rows = category_rows
    elif group_by == "account":
        rows = grouped(Account.id.label("key"), Account.name.label("label"))
    elif group_by == "member":
        rows = grouped(
            # The member's own id: empty when the assigned member no longer exists.
            HouseholdMember.id.label("key"),
            HouseholdMember.name.label("label"),
            joins=((HouseholdMember, Transaction.assigned_member_id == HouseholdMember.id),),
        )
    elif group_by == "tag":
        household = current_household_id(db)
        rows = grouped(
            Tag.id.label("key"),
            Tag.name.label("label"),
            Tag.color.label("color"),
            joins=(
                (
                    TransactionTag,
                    and_(TransactionTag.transaction_id == Transaction.id, TransactionTag.household_id == household),
                ),
                (Tag, and_(Tag.id == TransactionTag.tag_id, Tag.household_id == household)),
            ),
        )
    elif group_by == "payee":
        rows = grouped(func.coalesce(func.nullif(Transaction.normalized_payee, ""), Transaction.raw_payee).label("key"))
    else:
        rows = grouped()

    # A transaction split over several categories, or with several tags, counts
    # once in each, so the overall count is not the sum of the group counts.
    if group_by in ("category", "tag"):
        transaction_count = from_splits(func.count(func.distinct(Transaction.id))).filter(*conditions).scalar() or 0
    else:
        transaction_count = sum(row.txn_count for row in rows)

    sign = -1 if kind == "expense" else 1

    def converted(row) -> int:
        return sign * household_amount_cents(int(row.cents or 0), row.currency, rates)

    def month_label(row) -> str:
        return f"{int(row.year):04d}-{int(row.month):02d}"

    # The dashboard converts foreign amounts per category and month; doing the
    # same here keeps the total equal to the dashboard's, to the cent.
    month_cents: dict[str, int] = defaultdict(int)
    for row in category_rows:
        month_cents[month_label(row)] += converted(row)

    fallbacks = {
        "category": (UNCATEGORIZED, "Uncategorized"),
        "member": (UNASSIGNED, "Unassigned"),
        "account": (UNASSIGNED, "Unassigned"),
        "tag": (UNTAGGED, "Untagged"),
    }
    groups: dict[str, Group] = {}
    for row in rows:
        when = month_label(row)
        color = icon = None
        if group_by == "month":
            key, label = when, when
        elif group_by == "payee":
            key = label = row.key
        else:
            fallback_id, fallback = fallbacks[group_by]
            key, label = row.key or fallback_id, row.label or fallback
            if group_by in ("category", "tag"):
                color = row.color
            if group_by == "category":
                icon = row.icon
        group = groups.setdefault(key, Group(key, label, color, icon))
        amount = converted(row)
        group.cents += amount
        group.count += row.txn_count
        group.months[when][0] += amount
        group.months[when][1] += row.txn_count

    if group_by == "month":
        for group in groups.values():
            group.cents = month_cents[group.id]
    return Tally(groups, month_cents, transaction_count, {row.currency for row in rows})


def pair_groups(current: Mapping[str, Group], previous: Mapping[str, Group]) -> list[tuple[Group, Group | None]]:
    """Each group of either period with its earlier figures, largest first."""
    pairs = []
    for key in current.keys() | previous.keys():
        before = previous.get(key)
        group = current.get(key) or Group(key, before.label, before.color, before.icon)
        pairs.append((group, before))
    pairs.sort(key=lambda p: (-p[0].cents, -(p[1].cents if p[1] else 0), p[0].label, p[0].id))
    return pairs


def analyze_spending(
    db: Session,
    start_date: date,
    end_date: date,
    group_by: GroupBy,
    *,
    kind: Kind = "expense",
    account_id: str | None = None,
    category_id: str | None = None,
    member_id: str | None = None,
    tag_id: str | None = None,
    compare_to: Compare | None = None,
    by_month: bool = False,
    limit: int = 25,
) -> dict[str, Any]:
    """Total and per-group amounts for one kind of cash flow.

    Amounts are positive for normal income or spending; a refund (or an income
    clawback) lowers its group and can make it negative.
    ``sum(groups) + other + rounding_adjustment == total``, to the cent, except
    for tags, whose groups overlap.

    ``compare_to`` adds the same figures for earlier dates, including groups
    only those have. Months are matched by position.
    """
    _check_dates(start_date, end_date)
    limit = max(1, min(limit, MAX_GROUPS))

    with detail_scope():
        filters = filter_conditions(db, account_id, category_id, member_id, tag_id)
        rates = load_rates(db)
        current = tally(db, start_date, end_date, group_by, kind, filters, rates)
        earlier = previous_start = previous_end = previous_has_records = None
        if compare_to:
            previous_start, previous_end = compared_range(start_date, end_date, compare_to)
            earlier = tally(db, previous_start, previous_end, group_by, kind, filters, rates)
            previous_has_records = has_records(db, previous_start, previous_end, filters)

    total_cents = current.total_cents
    earlier_groups = earlier.groups if earlier else {}
    counterpart: dict[str, str] = {}
    if earlier and group_by == "month":
        counterpart = dict(zip(month_keys(start_date, end_date), month_keys(previous_start, previous_end), strict=False))
        earlier_groups = {
            when: Group(when, when, cents=earlier.groups[before].cents)
            for when, before in counterpart.items()
            if before in earlier.groups
        }
    pairs = pair_groups(current.groups, earlier_groups)

    if group_by == "month":
        pairs.sort(key=lambda p: p[0].id)
        # Over the limit, the most recent months are the ones listed.
        shown, rest = pairs[-limit:], pairs[:-limit]
    else:
        shown, rest = pairs[:limit], pairs[limit:]

    def month_series(members: list[Group]) -> list[dict[str, Any]]:
        merged: dict[str, list[int]] = defaultdict(lambda: [0, 0])
        for member in members:
            for when, (amount, txns) in member.months.items():
                merged[when][0] += amount
                merged[when][1] += txns
        return [
            {"month": when, "total": dollars(amount), "transaction_count": txns}
            for when, (amount, txns) in sorted(merged.items())
        ]

    def figures(members: list[tuple[Group, Group | None]]) -> dict[str, Any]:
        groups = [group for group, _ in members]
        amount = sum(g.cents for g in groups)
        out: dict[str, Any] = {
            "total": dollars(amount),
            "transaction_count": sum(g.count for g in groups),
            "share_percent": share_percent(amount, total_cents),
        }
        if compare_to:
            out["previous_total"] = dollars(sum(before.cents for _, before in members if before))
        if by_month and group_by != "month":
            out["months"] = month_series(groups)
        return out

    def listed(pair: tuple[Group, Group | None]) -> dict[str, Any]:
        out = {"id": pair[0].id, "label": pair[0].label, **figures([pair])}
        if compare_to and group_by == "month":
            out["previous_month"] = counterpart.get(pair[0].id)
        return out

    result: dict[str, Any] = {
        "start_date": start_date,
        "end_date": end_date,
        "kind": kind,
        "group_by": group_by,
        "scope": "detail",
        "total": dollars(total_cents),
        "transaction_count": current.transaction_count,
        "groups": [listed(pair) for pair in shown],
        "other": {"group_count": len(rest), **figures(rest)} if rest else None,
        # Cents lost or gained by converting foreign currency group by group.
        "rounding_adjustment": dollars(
            0 if group_by == "tag" else total_cents - sum(g.cents for g in current.groups.values())
        ),
        "unconverted_currencies": unconverted(current.currencies | (earlier.currencies if earlier else set()), rates),
    }
    if group_by == "tag":
        result["groups_overlap"] = True
    if earlier:
        result.update(
            previous_start=previous_start,
            previous_end=previous_end,
            previous_total=dollars(earlier.total_cents),
            previous_has_records=previous_has_records,
        )
    return result
