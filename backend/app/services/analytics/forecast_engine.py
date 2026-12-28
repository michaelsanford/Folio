from calendar import monthrange
from datetime import date, timedelta
from logging import getLogger

from sqlalchemy.orm import Session, selectinload
from app.core import clock
from app.core.money import from_cents, to_cents
from app.models.account import REVOLVING_TYPES, Account, AccountType
from app.schemas.budget import (
    CashFlowForecastEvent,
    CashFlowForecastPoint,
    CashFlowForecastResponse,
)
from app.services.loans.amortization import (
    generate_amortization_schedule,
    generate_revolving_schedule,
)
from app.services.bills.schedule import ForecastBill
from app.services.bills.service import forecast_bills
from app.services.fx import household_amount_cents, load_rates, unconverted
from app.services.analytics.engine import average_monthly_cash_flow

logger = getLogger("folio.forecast")

LIQUID_ACCOUNT_TYPES = {
    AccountType.CHECKING,
    AccountType.SAVINGS,
    AccountType.HISA,
    AccountType.CASH,
}

LOAN_ACCOUNT_TYPES = {
    AccountType.MORTGAGE,
    AccountType.VEHICLE_LOAN,
    AccountType.LINE_OF_CREDIT,
    AccountType.STUDENT_LOAN,
    AccountType.PERSONAL_LOAN,
    AccountType.OTHER_LIABILITY,
}


# Default categories a loan's payments are filed under. Once the loan's own
# schedule is in the forecast, spending in them would count the payments twice.
LOAN_PAYMENT_SLUGS = {
    AccountType.MORTGAGE: ("mortgage-principal", "mortgage-interest"),
    AccountType.VEHICLE_LOAN: ("vehicle-loan-principal", "vehicle-loan-interest"),
}
ESCROW_SLUG = "escrow"

# Everyday income and spending are averaged over this many complete months.
AVERAGED_MONTHS = 3


def _add_months(day: date, months: int, on_day: int) -> date:
    """``on_day`` of the month ``months`` after ``day``'s, or its last day if shorter."""
    index = day.year * 12 + day.month - 1 + months
    year, month = index // 12, index % 12 + 1
    return date(year, month, min(on_day, monthrange(year, month)[1]))


def _month_end(day: date) -> date:
    return _add_months(day, 0, 31)


# A bill this close to a scheduled loan payment, in amount and date, is that payment.
LOAN_MATCH_CENTS = 100
LOAN_MATCH_DAYS = 3


def _card_payment_date(today: date, due_day: int | None) -> date:
    """The next due day, today included: a payment not yet recorded is still owed.
    Without one, the end of the month."""
    if due_day is None:
        return _month_end(today)
    this_month = _add_months(today, 0, due_day)
    return this_month if this_month >= today else _add_months(today, 1, due_day)


def _is_loan_payment(bill: ForecastBill, payments: list[tuple[date, int, str]]) -> bool:
    """Whether the loans' own schedules already hold this bill."""
    return any(
        currency == bill.currency
        and abs(cents + bill.amount_cents) <= LOAN_MATCH_CENTS
        and abs((day - bill.next_date).days) <= LOAN_MATCH_DAYS
        for day, cents, currency in payments
    )


def _default_pay_date(today: date, pay_cycle: str) -> date:
    """The next payday when none is given: the 15th or month end if paid twice
    a month, otherwise Friday. Always after today, whose pay is in the balance."""
    if pay_cycle == "SEMI_MONTHLY":
        if today.day < 15:
            return today.replace(day=15)
        month_end = _month_end(today)
        return month_end if today < month_end else _add_months(today, 1, 15)
    return today + timedelta(days=(4 - today.weekday()) % 7 or 7)  # 4 = Friday


def _pay_dates(first: date, today: date, end_date: date, pay_cycle: str) -> set[date]:
    dates: set[date] = set()
    cursor, step = first, 0
    while cursor <= end_date:
        if cursor >= today:
            dates.add(cursor)
        step += 1
        if pay_cycle == "BI_WEEKLY":
            cursor += timedelta(days=14)
        elif pay_cycle == "SEMI_MONTHLY":  # 15th and last day of the month
            cursor = _month_end(cursor) if cursor.day <= 15 else _add_months(cursor, 1, 15)
        else:  # MONTHLY: counted from the first, so the 31st survives a short month
            cursor = _add_months(first, step, first.day)
    return dates


def project_cash_flow(
    db: Session,
    days: int = 60,
    pay_cycle: str = "BI_WEEKLY",  # "BI_WEEKLY", "SEMI_MONTHLY", "MONTHLY", "NONE"
    pay_amount: float | None = None,
    next_pay_date: date | None = None,
) -> CashFlowForecastResponse:
    """
    Simulates day-by-day cash flow for the household over the requested horizon.
    Factors in Canadian bi-weekly or semi-monthly payroll cycles, scheduled mortgage
    and vehicle loan amortization dates, recurring bills, what is owed on credit
    cards, and everyday spending.

    Nothing may count twice. A bill's past charges, and loan payments, leave the
    everyday average. A bill that is a scheduled loan's payment is left to the
    loan. A card's balance is past spending, paid once on its due date; what will
    be bought on it later is in the average or a bill, on the day it is bought.

    Pay (unless given) and everyday spending come from the average of the last
    complete months (``average_monthly_cash_flow``). With no complete month yet
    both are zero, and ``averaged_months`` is 0 so the page can say so.
    """
    today = clock.today()
    end_date = today + timedelta(days=days)

    # 1. Starting liquid balance
    liquid_accounts = (
        db.query(Account)
        .filter(Account.is_active.is_(True), Account.type.in_(LIQUID_ACCOUNT_TYPES))
        .all()
    )
    rates = load_rates(db)
    starting_balance_cents = sum(
        household_amount_cents(a.current_balance_cents, a.currency, rates) for a in liquid_accounts
    )
    current_running_balance = float(from_cents(starting_balance_cents))

    # 2. Scheduled loan / mortgage payments. A loan with nothing owed is paid off.
    loans = (
        db.query(Account)
        .options(selectinload(Account.terms), selectinload(Account.prepayments))
        .filter(
            Account.is_active.is_(True),
            Account.type.in_(LOAN_ACCOUNT_TYPES),
            Account.current_balance_cents != 0,
        )
        .all()
    )
    scheduled_loan_payments: dict[date, list[tuple[str, float, str, str, str | None]]] = {}
    failed_loans: list[str] = []
    scheduled_account_ids: set[str] = set()
    scheduled_slugs: set[str] = set()
    loan_ledgers: set[str] = set()
    revolving_ledgers: set[str] = set()
    # What a bill is compared with: every upcoming payment, in the loan's currency.
    loan_payments: list[tuple[date, int, str]] = []
    for loan in loans:
        revolving = loan.type in REVOLVING_TYPES
        if not revolving and loan.current_balance_cents < 0:
            continue  # Overpaid: the lender owes, not the household.
        try:
            sched_resp = (
                generate_revolving_schedule(loan, months=days // 28 + 2)
                if revolving
                else generate_amortization_schedule(loan)
            )
            upcoming = [
                (day, row)
                for row in sched_resp.schedule
                if (day := date.fromisoformat(row.payment_date)) >= today
            ]
        except Exception:
            # One loan that can't be computed must not take the forecast down,
            # but the forecast is wrong without it: say which one is missing.
            logger.exception("Loan %s left out of the cash flow forecast", loan.id)
            failed_loans.append(loan.name)
            continue
        if not upcoming or unconverted([loan.currency], rates):
            continue
        scheduled_slugs.update(LOAN_PAYMENT_SLUGS.get(loan.type, ()))
        if any(row.escrow for _, row in upcoming):
            scheduled_slugs.add(ESCROW_SLUG)
        (revolving_ledgers if revolving else loan_ledgers).add(loan.id)
        loan_payments.extend((day, to_cents(row.total_payment), loan.currency) for day, row in upcoming)
        if not revolving:
            # Payments received and interest charged on the loan's own ledger
            # are the other side of the same payments.
            scheduled_account_ids.add(loan.id)
        for day, row in upcoming:
            if day <= end_date:
                payment_cents = household_amount_cents(to_cents(row.total_payment), loan.currency, rates)
                scheduled_loan_payments.setdefault(day, []).append(
                    (loan.name, float(from_cents(payment_cents)), loan.type, row.row_type, row.note)
                )

    # 3. Bills on their dates, except loan payments scheduled above. The past
    # charges of either kind leave the everyday average below.
    scheduled_bills: dict[date, list[tuple[ForecastBill, float]]] = {}
    billed_ids: set[str] = set()
    bill_currencies: set[str] = set()
    for bill in forecast_bills(db, today):
        bill_currencies.add(bill.currency)
        if unconverted([bill.currency], rates):
            continue
        # What a line of credit is charged can be interest its schedule already
        # holds, or a purchase: leave both to the everyday average, which
        # excludes the interest by category.
        if bill.account_id in revolving_ledgers:
            continue
        billed_ids |= bill.transaction_ids
        if (
            bill.account_id in loan_ledgers
            or bill.category_slug in scheduled_slugs
            or _is_loan_payment(bill, loan_payments)
        ):
            continue
        amount = float(from_cents(-household_amount_cents(bill.amount_cents, bill.currency, rates)))
        for day in bill.dates_through(end_date):
            scheduled_bills.setdefault(day, []).append((bill, amount))

    # 4. What is owed on cards today, paid once
    cards = (
        db.query(Account)
        .filter(
            Account.is_active.is_(True),
            Account.type == AccountType.CREDIT_CARD,
            Account.current_balance_cents > 0,
        )
        .order_by(Account.name, Account.id)
        .all()
    )
    card_payments: dict[date, list[tuple[str, float]]] = {}
    for card in cards:
        if not unconverted([card.currency], rates):
            owed = float(from_cents(household_amount_cents(card.current_balance_cents, card.currency, rates)))
            card_payments.setdefault(_card_payment_date(today, card.payment_due_day), []).append((card.name, owed))

    # 5. A typical month, without the loan payments and bills scheduled above
    average = average_monthly_cash_flow(
        db,
        rates,
        AVERAGED_MONTHS,
        exclude_account_ids=scheduled_account_ids,
        exclude_expense_slugs=scheduled_slugs,
        exclude_expense_ids=billed_ids,
    )

    # Estimate payroll if not provided ("NONE": no paycheque at all)
    pay_is_estimate = pay_cycle != "NONE" and (pay_amount is None or pay_amount <= 0)
    if pay_cycle == "NONE":
        pay_amount = 0.0
    elif pay_is_estimate:
        monthly_income = max(0.0, float(from_cents(average.income_cents)))
        if pay_cycle == "BI_WEEKLY":
            pay_amount = round((monthly_income * 12.0) / 26.0, 2)
        elif pay_cycle == "SEMI_MONTHLY":
            pay_amount = round(monthly_income / 2.0, 2)
        else:
            pay_amount = round(monthly_income, 2)

    pay_dates: set[date] = set()
    next_payday: date | None = None
    if pay_cycle != "NONE":
        first_payday = next_pay_date or _default_pay_date(today, pay_cycle)
        # Two months hold every cycle's next payday, however short the window.
        paydays = _pay_dates(first_payday, today, max(end_date, today + timedelta(days=62)), pay_cycle)
        next_payday = min(paydays, default=first_payday)
        pay_dates = {day for day in paydays if day <= end_date}

    # 6. Daily baseline non-debt expenses
    monthly_expenses = float(from_cents(average.expenses_cents))
    daily_spend = round(monthly_expenses / 30.0, 2) if monthly_expenses > 0 else 0.0

    # 7. Project day-by-day
    points: list[CashFlowForecastPoint] = []
    events: list[CashFlowForecastEvent] = []
    lowest_balance = current_running_balance
    lowest_date = today.isoformat()

    for i in range(days + 1):
        current_date = today + timedelta(days=i)
        daily_inflow = 0.0
        daily_outflow = 0.0
        notes: list[str] = []

        if current_date in pay_dates and pay_amount > 0:
            daily_inflow += pay_amount
            notes.append(f"Payroll: +${pay_amount:,.2f}")
            events.append(
                CashFlowForecastEvent(
                    date=current_date.isoformat(),
                    description="Paycheque",
                    amount=pay_amount,
                    event_type="INCOME",
                )
            )

        if current_date in scheduled_loan_payments:
            for loan_name, pmt, loan_type, row_type, note in scheduled_loan_payments[current_date]:
                daily_outflow += pmt
                if row_type == "LUMP_SUM":
                    desc = f"{loan_name} Lump Sum" + (f" ({note})" if note else "")
                else:
                    desc = f"{loan_name} Payment"
                notes.append(f"{desc}: -${pmt:,.2f}")
                events.append(
                    CashFlowForecastEvent(
                        date=current_date.isoformat(),
                        description=desc,
                        amount=pmt,
                        event_type="MORTGAGE" if loan_type == AccountType.MORTGAGE else "LOAN",
                        account_name=loan_name,
                    )
                )

        dated = [("BILL", bill.name, bill.account_name, amount) for bill, amount in scheduled_bills.get(current_date, ())]
        dated += [("CARD", f"{name} balance", name, owed) for name, owed in card_payments.get(current_date, ())]
        for event_type, description, account_name, amount in dated:
            daily_outflow += amount
            notes.append(f"{description}: -${amount:,.2f}")
            events.append(
                CashFlowForecastEvent(
                    date=current_date.isoformat(),
                    description=description,
                    amount=amount,
                    event_type=event_type,
                    account_name=account_name,
                )
            )

        # Baseline daily living expense
        if daily_spend > 0:
            daily_outflow += daily_spend

        daily_net = round(daily_inflow - daily_outflow, 2)
        current_running_balance = round(current_running_balance + daily_net, 2)

        if current_running_balance < lowest_balance:
            lowest_balance = current_running_balance
            lowest_date = current_date.isoformat()

        points.append(
            CashFlowForecastPoint(
                date=current_date.isoformat(),
                projected_balance=current_running_balance,
                daily_net=daily_net,
                notes=notes,
            )
        )

    starting_dollars = float(from_cents(starting_balance_cents))
    return CashFlowForecastResponse(
        start_date=today.isoformat(),
        end_date=end_date.isoformat(),
        days=days,
        starting_balance=starting_dollars,
        lowest_projected_balance=lowest_balance,
        lowest_balance_date=lowest_date,
        is_overdraft_risk=lowest_balance < 0.0,
        points=points,
        events=events,
        unconverted_currencies=unconverted(
            [*(a.currency for a in (*liquid_accounts, *loans, *cards)), *bill_currencies, *average.currencies], rates
        ),
        averaged_months=average.months,
        loans_not_included=sorted(failed_loans),
        pay_amount=pay_amount,
        pay_is_estimate=pay_is_estimate,
        next_pay_date=next_payday.isoformat() if next_payday else None,
        daily_spending=daily_spend,
        cards_without_due_day=[
            card.name
            for card in cards
            if card.payment_due_day is None and not unconverted([card.currency], rates)
        ],
    )
