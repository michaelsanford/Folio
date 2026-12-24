"""Income or spending over any date range, grouped by category, payee, member, account or month.

Counts exactly what the dashboard counts: the same ``split_kind_case``
(transfers and transfer categories left out, refunds netted against their
category, uncategorized rows classified by sign), inactive accounts included,
and each account's currency converted with the stored rates.

Scope: always *detail*, even if a caller entered ``totals_scope``. The
dashboard counts others' TOTALS accounts, which is safe for a whole month but
not here: with free date ranges and filters, subtracting two results would
isolate a single hidden transaction. So for someone who cannot see every
account, these totals can be lower than the dashboard's.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from typing import Any, Literal

from sqlalchemy import extract, func
from sqlalchemy.orm import Session

from app.core.money import from_cents
from app.core.visibility import detail_scope
from app.models.account import Account
from app.models.category import Category, CategoryType
from app.models.household import HouseholdMember
from app.models.transaction import Transaction, TransactionSplit
from app.services.analytics.classification import split_kind_case
from app.services.fx import household_amount_cents, load_rates, unconverted

GroupBy = Literal["category", "payee", "member", "account", "month"]
Kind = Literal["expense", "income"]

UNCATEGORIZED = "uncategorized"
UNASSIGNED = "unassigned"
MAX_GROUPS = 200


@dataclass
class _Group:
    id: str
    label: str
    cents: int = 0
    count: int = 0
    # {"YYYY-MM": [cents, transaction count]}
    months: dict[str, list[int]] = field(default_factory=lambda: defaultdict(lambda: [0, 0]))


def _dollars(cents: int) -> float:
    return float(from_cents(cents))


def _day_bounds(start_date: date, end_date: date) -> tuple[datetime, datetime]:
    """[start, end) covering both days. Transaction datetimes are naive household-local."""
    if end_date < start_date:
        raise ValueError("end_date must be on or after start_date.")
    if start_date.year < 1900 or end_date.year > 2100:
        raise ValueError("Dates must be between 1900 and 2100.")
    return datetime.combine(start_date, time.min), datetime.combine(end_date + timedelta(days=1), time.min)


def _filters(
    db: Session, account_id: str | None, category_id: str | None, member_id: str | None
) -> list:
    """Conditions for the optional filters. An id that does not exist and one the
    caller may not see give the same error."""
    conditions = []
    if account_id is not None:
        if db.query(Account.id).filter(Account.id == account_id).first() is None:
            raise ValueError("Account not found.")
        conditions.append(Transaction.account_id == account_id)
    if category_id == UNCATEGORIZED:
        conditions.append(TransactionSplit.category_id.is_(None))
    elif category_id is not None:
        category = db.get(Category, category_id)
        if category is None:
            raise ValueError("Category not found.")
        if category.type == CategoryType.TRANSFER:
            raise ValueError("Transfer categories are neither income nor spending, so they are never counted here.")
        conditions.append(TransactionSplit.category_id == category_id)
    if member_id == UNASSIGNED:
        conditions.append(Transaction.is_unassigned())
    elif member_id is not None:
        if db.get(HouseholdMember, member_id) is None:
            raise ValueError("Household member not found.")
        conditions.append(Transaction.assigned_member_id == member_id)
    return conditions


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
    by_month: bool = False,
    limit: int = 25,
) -> dict[str, Any]:
    """Total and per-group amounts for one kind of cash flow.

    Amounts are positive for normal income or spending; a refund (or an income
    clawback) lowers its group and can make it negative.
    ``sum(groups) + other + rounding_adjustment == total``, to the cent.
    """
    start, end = _day_bounds(start_date, end_date)
    limit = max(1, min(limit, MAX_GROUPS))

    with detail_scope():
        conditions = [
            Transaction.transaction_date >= start,
            Transaction.transaction_date < end,
            split_kind_case() == kind.upper(),
            *_filters(db, account_id, category_id, member_id),
        ]
        rates = load_rates(db)
        year = extract("year", Transaction.transaction_date).label("year")
        month = extract("month", Transaction.transaction_date).label("month")
        cents = func.sum(TransactionSplit.amount_cents).label("cents")
        count = func.count(func.distinct(Transaction.id)).label("txn_count")

        def grouped(*keys, with_members: bool = False) -> list:
            query = (
                db.query(*keys, Account.currency.label("currency"), year, month, cents, count)
                .select_from(TransactionSplit)
                .join(Transaction, TransactionSplit.transaction_id == Transaction.id)
                .join(Account, Transaction.account_id == Account.id)
                .outerjoin(Category, TransactionSplit.category_id == Category.id)
            )
            if with_members:
                query = query.outerjoin(HouseholdMember, Transaction.assigned_member_id == HouseholdMember.id)
            return query.filter(*conditions).group_by(*keys, Account.currency, year, month).all()

        category_rows = grouped(
            TransactionSplit.category_id.label("key"), Category.name.label("label")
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
                with_members=True,
            )
        elif group_by == "payee":
            rows = grouped(func.coalesce(func.nullif(Transaction.normalized_payee, ""), Transaction.raw_payee).label("key"))
        else:
            rows = grouped()

        # A transaction split over several categories counts once in each, so the
        # overall count is not the sum of the category counts.
        if group_by == "category":
            transaction_count = (
                db.query(func.count(func.distinct(Transaction.id)))
                .select_from(TransactionSplit)
                .join(Transaction, TransactionSplit.transaction_id == Transaction.id)
                .join(Account, Transaction.account_id == Account.id)
                .outerjoin(Category, TransactionSplit.category_id == Category.id)
                .filter(*conditions)
                .scalar()
                or 0
            )
        else:
            transaction_count = sum(row.txn_count for row in rows)

    sign = -1 if kind == "expense" else 1

    def converted(row) -> int:
        return sign * household_amount_cents(int(row.cents or 0), row.currency, rates)

    def month_label(row) -> str:
        return f"{int(row.year):04d}-{int(row.month):02d}"

    # The dashboard converts foreign amounts per category and month; doing the
    # same here keeps the total equal to the dashboard's, to the cent.
    month_totals: dict[str, int] = defaultdict(int)
    for row in category_rows:
        month_totals[month_label(row)] += converted(row)
    total_cents = sum(month_totals.values())

    groups: dict[str, _Group] = {}
    for row in rows:
        when = month_label(row)
        if group_by == "month":
            key, label = when, when
        elif group_by == "payee":
            key = label = row.key
        else:
            fallback_id, fallback = (
                (UNCATEGORIZED, "Uncategorized") if group_by == "category" else (UNASSIGNED, "Unassigned")
            )
            key, label = row.key or fallback_id, row.label or fallback
        group = groups.setdefault(key, _Group(key, label))
        amount = converted(row)
        group.cents += amount
        group.count += row.txn_count
        group.months[when][0] += amount
        group.months[when][1] += row.txn_count

    if group_by == "month":
        for group in groups.values():
            group.cents = month_totals[group.id]
        ordered = sorted(groups.values(), key=lambda g: g.id)
        # Over the limit, the most recent months are the ones listed.
        shown, rest = ordered[-limit:], ordered[:-limit]
    else:
        ordered = sorted(groups.values(), key=lambda g: (-g.cents, g.label, g.id))
        shown, rest = ordered[:limit], ordered[limit:]

    def share(amount: int) -> float | None:
        return round(amount / total_cents * 100, 1) if total_cents > 0 else None

    def month_series(members: list[_Group]) -> list[dict[str, Any]]:
        merged: dict[str, list[int]] = defaultdict(lambda: [0, 0])
        for member in members:
            for when, (amount, txns) in member.months.items():
                merged[when][0] += amount
                merged[when][1] += txns
        return [
            {"month": when, "total": _dollars(amount), "transaction_count": txns}
            for when, (amount, txns) in sorted(merged.items())
        ]

    def figures(members: list[_Group]) -> dict[str, Any]:
        amount = sum(g.cents for g in members)
        out: dict[str, Any] = {
            "total": _dollars(amount),
            "transaction_count": sum(g.count for g in members),
            "share_percent": share(amount),
        }
        if by_month and group_by != "month":
            out["months"] = month_series(members)
        return out

    return {
        "start_date": start_date,
        "end_date": end_date,
        "kind": kind,
        "group_by": group_by,
        "scope": "detail",
        "total": _dollars(total_cents),
        "transaction_count": transaction_count,
        "groups": [{"id": g.id, "label": g.label, **figures([g])} for g in shown],
        "other": {"group_count": len(rest), **figures(rest)} if rest else None,
        # Cents lost or gained by converting foreign currency group by group.
        "rounding_adjustment": _dollars(total_cents - sum(g.cents for g in ordered)),
        "unconverted_currencies": unconverted({row.currency for row in rows}, rates),
    }
