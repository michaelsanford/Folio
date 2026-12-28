"""The few things on the dashboard worth a look.

Items name accounts, bills and loans, so they are all worked out in detail
scope: nothing about accounts others keep private or share as totals only, not
even through a count or the shortfall. Over budget is the exception: it shows
the Budget page's figures, in that page's totals scope (others' totals-only
spending counts, private accounts don't).
"""
from __future__ import annotations

import logging
import traceback
from collections.abc import Callable
from datetime import date, timedelta

from dateutil.relativedelta import relativedelta
from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.core import clock
from app.core.config import settings
from app.core.money import from_cents, to_cents
from app.core.visibility import detail_scope, totals_scope
from app.models.account import TERM_LOAN_TYPES, Account, AccountType
from app.models.category import CategoryType
from app.models.transaction import Transaction
from app.schemas.attention import (
    AttentionItem,
    AttentionResponse,
    OverBudget,
    PriceIncrease,
    Shortfall,
    StaleAccount,
    TermEnding,
    Uncategorized,
)
from app.services.analytics.forecast_engine import project_cash_flow
from app.services.bills.schedule import PER_YEAR
from app.services.bills.service import DISMISSED, list_bills
from app.services.budgeting.summary import budget_response
from app.services.loans.amortization import generate_amortization_schedule

logger = logging.getLogger("folio.attention")

STALE_DAYS = 45
TERM_ENDING_DAYS = 120
PRICE_INCREASE_DAYS = 60
_MIN_OVER_CENTS = 100
# A loan whose last payment falls this soon after its term is repaid by the term.
_LAST_PAYMENT_SLACK = timedelta(days=31)

# Accounts that normally see something every month. Not cash: it is often
# kept by hand, now and then.
_EVERYDAY_TYPES = (
    AccountType.CHECKING,
    AccountType.SAVINGS,
    AccountType.HISA,
    AccountType.CREDIT_CARD,
    AccountType.LINE_OF_CREDIT,
)


def get_attention(
    db: Session,
    *,
    days: int = 60,
    pay_cycle: str = "BI_WEEKLY",
    pay_amount: float | None = None,
    next_pay_date: date | None = None,
) -> AttentionResponse:
    """The items, most pressing first. The arguments are the forecast's."""
    today = clock.today()

    def part(name: str, find: Callable[[], list]) -> list:
        try:
            with detail_scope():
                return find()
        except Exception as exc:
            # A failed statement leaves the transaction unusable for the rest.
            db.rollback()
            _report_failure(name, exc)
            return []

    shortfall = part("shortfall", lambda: _shortfall(db, days, pay_cycle, pay_amount, next_pay_date))
    terms = part("term_ending", lambda: _terms(db, today))
    over = part("over_budget", lambda: _over_budget(db, today))
    prices = part("price_increase", lambda: _price_increases(db, today))
    stale = part("stale_account", lambda: _stale_accounts(db, today))
    uncategorized = part("uncategorized", lambda: _uncategorized(db))

    items: list[AttentionItem] = [
        *shortfall,
        *(t for t in terms if t.days < 0),
        *over,
        *(t for t in terms if t.days >= 0),
        *prices,
        *stale,
        *uncategorized,
    ]
    return AttentionResponse(items=items, currency=settings.DEFAULT_CURRENCY)


def _report_failure(part: str, exc: Exception) -> None:
    """Log what broke and where, but not the message: it can hold amounts or payees."""
    logger.error(
        "Needs attention: %s left out after %s\n%s",
        part,
        type(exc).__name__,
        "".join(traceback.format_tb(exc.__traceback__)),
    )


def _shortfall(
    db: Session, days: int, pay_cycle: str, pay_amount: float | None, next_pay_date: date | None
) -> list[Shortfall]:
    forecast = project_cash_flow(
        db, days=days, pay_cycle=pay_cycle, pay_amount=pay_amount, next_pay_date=next_pay_date
    )
    nothing_to_go_on = forecast.averaged_months == 0 and not forecast.events
    if forecast.lowest_projected_balance >= 0 or nothing_to_go_on:
        return []
    # The lowest can be today's starting balance, with no later day below zero.
    first = next(
        (p.date for p in forecast.points if p.projected_balance < 0), forecast.lowest_balance_date
    )
    return [
        Shortfall(
            date=forecast.lowest_balance_date,
            first_date=first,
            lowest_balance=forecast.lowest_projected_balance,
        )
    ]


def _terms(db: Session, today: date) -> list[TermEnding]:
    loans = db.scalars(
        select(Account)
        .options(selectinload(Account.terms), selectinload(Account.prepayments))
        .where(
            Account.is_active.is_(True),
            Account.type.in_(TERM_LOAN_TYPES),
            Account.current_balance_cents > 0,
        )
    )
    found = []
    for loan in loans:
        latest = max(loan.terms, key=lambda t: t.start_date, default=None)
        # A latest term still to start means the current one has its renewal.
        if latest is None or latest.start_date > today:
            continue
        end = latest.start_date + relativedelta(months=latest.term_months)
        days = (end - today).days
        if days > TERM_ENDING_DAYS:
            continue
        payoff = date.fromisoformat(generate_amortization_schedule(loan, as_of_today=today).payoff_date)
        # Once that time is past, a balance still owed says it wasn't repaid.
        if payoff <= end + _LAST_PAYMENT_SLACK and today <= end + _LAST_PAYMENT_SLACK:
            continue
        found.append(TermEnding(account_id=loan.id, account_name=loan.name, end_date=end, days=days))
    return sorted(found, key=lambda t: (t.days, t.account_name.casefold(), t.account_id))


def _over_budget(db: Session, today: date) -> list[OverBudget]:
    with totals_scope():
        budget = budget_response(db, today.year, today.month)
    found = [
        OverBudget(
            category_id=item.category_id,
            category_name=item.category.name,
            spent=item.actual_amount,
            available=item.available_amount,
            over=-item.remaining_amount,
        )
        for item in budget.items
        if item.category is not None
        and item.category.type == CategoryType.EXPENSE
        and item.planned_amount > 0
        and -to_cents(item.remaining_amount) >= _MIN_OVER_CENTS
    ]
    return sorted(found, key=lambda o: (-o.over, o.category_name.casefold(), o.category_id))


def _price_increases(db: Session, today: date) -> list[PriceIncrease]:
    found = []
    for bill in list_bills(db).items:
        if bill.status == DISMISSED or bill.has_stopped or bill.increased_on is None:
            continue
        if (today - bill.increased_on).days > PRICE_INCREASE_DAYS:
            continue
        rise = to_cents(bill.amount) - to_cents(bill.previous_amount)
        found.append(
            PriceIncrease(
                account_id=bill.account_id,
                item_key=bill.item_key,
                name=bill.name,
                previous_amount=bill.previous_amount,
                amount=bill.amount,
                currency=bill.currency,
                increased_on=bill.increased_on,
                yearly_increase=from_cents(rise * PER_YEAR[bill.cadence]),
            )
        )
    return sorted(found, key=lambda p: (-p.yearly_increase, p.name.casefold(), p.account_id, p.item_key))


def _stale_accounts(db: Session, today: date) -> list[StaleAccount]:
    newest = func.max(Transaction.transaction_date)
    rows = db.execute(
        select(Account.id, Account.name, newest.label("newest"))
        .join(Transaction, Transaction.account_id == Account.id)
        .where(
            Account.is_active.is_(True),
            Account.type.in_(_EVERYDAY_TYPES),
            Account.current_balance_cents != 0,
        )
        .group_by(Account.id, Account.name)
        .having(newest < today - timedelta(days=STALE_DAYS - 1))
        .order_by(newest, Account.name, Account.id)
    )
    return [
        StaleAccount(
            account_id=row.id,
            account_name=row.name,
            last_date=row.newest.date(),
            days=(today - row.newest.date()).days,
        )
        for row in rows
    ]


def _uncategorized(db: Session) -> list[Uncategorized]:
    # The ledger's own query, so the count is the total its filter shows.
    from app.api.transactions import query_transactions

    _, count = query_transactions(
        db,
        account_id=None,
        category_id=None,
        assigned_member_id=None,
        start_date=None,
        end_date=None,
        status=None,
        search=None,
        is_uncategorized=True,
        min_amount=None,
        max_amount=None,
        sort_by="transaction_date",
        sort_order="desc",
        offset=0,
        limit=0,
    )
    return [Uncategorized(count=count)] if count else []
