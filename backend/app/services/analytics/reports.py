"""The Reports screen: one kind of cash flow over a date range, by group and by month.

The figures and their visibility rules are ``spending``'s.
"""
from __future__ import annotations

from datetime import date

from dateutil.relativedelta import relativedelta
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.visibility import detail_scope
from app.schemas.report import ReportGroup, ReportMonth, ReportOther, ReportResponse
from app.services.analytics import spending
from app.services.analytics.spending import Compare, Group, Kind, dollars
from app.services.fx import load_rates, unconverted

MAX_MONTHS = 120


def _check_range(start: date, end: date) -> None:
    if end < start:
        raise ValueError("The end date must be on or after the start date.")
    if start.year < 1900 or end.year > 2100:
        raise ValueError("Choose dates between 1900 and 2100.")
    apart = relativedelta(end.replace(day=1), start.replace(day=1))
    if apart.years * 12 + apart.months >= MAX_MONTHS:
        raise ValueError("Choose a range of 10 years (120 months) or less.")


def get_report(
    db: Session,
    start: date,
    end: date,
    group_by: spending.GroupBy,
    *,
    kind: Kind = "expense",
    compare: Compare | None = None,
    account_id: str | None = None,
    category_id: str | None = None,
    member_id: str | None = None,
    tag_id: str | None = None,
) -> ReportResponse:
    _check_range(start, end)
    previous_start = previous_end = previous = had_records = None

    # The router counts others' totals-only accounts; a report must not.
    with detail_scope():
        filters = spending.filter_conditions(db, account_id, category_id, member_id, tag_id)
        rates = load_rates(db)
        current = spending.tally(db, start, end, group_by, kind, filters, rates)
        if compare:
            previous_start, previous_end = spending.compared_range(start, end, compare)
            previous = spending.tally(db, previous_start, previous_end, group_by, kind, filters, rates)
            had_records = spending.has_records(db, previous_start, previous_end, filters)

    total_cents = current.total_cents
    pairs = spending.pair_groups(current.groups, previous.groups if previous else {})
    shown, rest = pairs[: spending.MAX_GROUPS], pairs[spending.MAX_GROUPS :]

    def before_dollars(groups: list[Group | None]) -> float | None:
        return dollars(sum(g.cents for g in groups if g)) if previous else None

    def listed(group: Group, before: Group | None) -> ReportGroup:
        return ReportGroup(
            id=group.id,
            label=group.label,
            color=group.color,
            icon=group.icon,
            total=dollars(group.cents),
            previous_total=before_dollars([before]),
            transaction_count=group.count,
            share_percent=spending.share_percent(group.cents, total_cents),
        )

    earlier_months = spending.month_keys(previous_start, previous_end) if previous else []

    def month_point(position: int, month: str) -> ReportMonth:
        counterpart = earlier_months[position] if position < len(earlier_months) else None
        return ReportMonth(
            month=month,
            total=dollars(current.month_cents.get(month, 0)),
            previous_month=counterpart,
            previous_total=dollars(previous.month_cents.get(counterpart, 0)) if counterpart else None,
        )

    return ReportResponse(
        start=start,
        end=end,
        kind=kind,
        group_by=group_by,
        previous_start=previous_start,
        previous_end=previous_end,
        total=dollars(total_cents),
        previous_total=dollars(previous.total_cents) if previous else None,
        transaction_count=current.transaction_count,
        groups=[listed(group, before) for group, before in shown],
        other=ReportOther(
            group_count=len(rest),
            total=dollars(sum(group.cents for group, _ in rest)),
            previous_total=before_dollars([before for _, before in rest]),
        )
        if rest
        else None,
        groups_overlap=group_by == "tag",
        months=[month_point(i, month) for i, month in enumerate(spending.month_keys(start, end))],
        previous_has_records=had_records,
        currency=settings.DEFAULT_CURRENCY.upper(),
        unconverted_currencies=unconverted(current.currencies | (previous.currencies if previous else set()), rates),
    )
