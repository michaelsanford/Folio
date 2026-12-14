import calendar
from datetime import date, datetime, timedelta
import math

from dateutil.relativedelta import relativedelta

from app.core.money import from_cents
from app.models.account import REVOLVING_TYPES, Account, LoanCompounding, PaymentFrequency
from app.models.loan_term import LoanPrepayment, LoanTerm, PrepaymentType
from app.schemas.loans import (
    AmortizationScheduleResponse,
    AmortizationScheduleRow,
    LoanPrepaymentResponse,
    LoanRenewalDraft,
    LoanSplitSuggestion,
    LoanTermSummary,
)


PAYMENTS_PER_YEAR: dict[PaymentFrequency, int] = {
    PaymentFrequency.MONTHLY: 12,
    PaymentFrequency.SEMI_MONTHLY: 24,
    PaymentFrequency.BIWEEKLY: 26,
    PaymentFrequency.ACCELERATED_BIWEEKLY: 26,
    PaymentFrequency.WEEKLY: 52,
    PaymentFrequency.ACCELERATED_WEEKLY: 52,
}

# Accelerated payments are the monthly payment split into this many parts.
_ACCELERATED_SPLIT: dict[PaymentFrequency, int] = {
    PaymentFrequency.ACCELERATED_BIWEEKLY: 2,
    PaymentFrequency.ACCELERATED_WEEKLY: 4,
}

MAX_PROJECTION_YEARS = 50


def payment_frequency_of(account: Account) -> PaymentFrequency:
    """The account's payment frequency; unset (or unknown) means monthly."""
    try:
        return PaymentFrequency(account.payment_frequency or PaymentFrequency.MONTHLY)
    except ValueError:
        return PaymentFrequency.MONTHLY


def periodic_rate(
    annual_rate: float,
    compounding: LoanCompounding | None = None,
    payments_per_year: int = 12,
) -> float:
    """The effective interest rate for one payment period.

    The nominal annual rate compounds at the loan's convention (monthly in the
    US, semi-annually not in advance for a Canadian fixed-rate mortgage) and
    is converted to the equivalent rate over 1/payments_per_year of a year:
    (1 + APR/m) ** (m / payments_per_year) - 1, with m compounding periods.
    Monthly compounding with monthly payments is simply APR/12.
    """
    if annual_rate <= 0 or payments_per_year <= 0:
        return 0.0
    nominal = annual_rate / 100.0
    if compounding == LoanCompounding.SEMI_ANNUAL:
        return (1.0 + nominal / 2.0) ** (2.0 / payments_per_year) - 1.0
    if payments_per_year == 12:
        return nominal / 12.0
    return (1.0 + nominal / 12.0) ** (12.0 / payments_per_year) - 1.0


def monthly_periodic_rate(annual_rate: float, compounding: LoanCompounding | None = None) -> float:
    """Convert a nominal annual rate into the effective monthly rate.

    Monthly compounding (US convention) is simply APR/12. Canadian fixed-rate
    mortgages are compounded semi-annually, not in advance, so the nominal rate is
    halved to get the semi-annual rate and then converted to its monthly
    equivalent: (1 + APR/2) ** (1/6) - 1.
    """
    return periodic_rate(annual_rate, compounding, 12)


def payment_count(term_months: int, frequency: PaymentFrequency = PaymentFrequency.MONTHLY) -> int:
    """Regular payments over the amortization: 25 years is 300 monthly or 650 bi-weekly."""
    if term_months <= 0:
        return 0
    # The epsilon keeps whole-year terms (300 x 26 / 12 = 650) from rounding up.
    return max(1, math.ceil(term_months * PAYMENTS_PER_YEAR[frequency] / 12.0 - 1e-9))


def _annuity_payment(principal: float, rate: float, periods: int) -> float:
    if principal <= 0 or periods <= 0:
        return 0.0
    if rate <= 0:
        return round(principal / periods, 2)
    return round(principal * (rate * (1 + rate) ** periods) / ((1 + rate) ** periods - 1), 2)


def calculate_monthly_payment(
    principal: float,
    annual_rate: float,
    term_months: int,
    compounding: LoanCompounding | None = None,
) -> float:
    """Calculates fixed monthly principal + interest payment using standard amortization formula."""
    if principal <= 0 or term_months <= 0:
        return 0.0
    if annual_rate <= 0:
        return principal / term_months
    return _annuity_payment(principal, monthly_periodic_rate(annual_rate, compounding), term_months)


def calculate_payment(
    principal: float,
    annual_rate: float,
    term_months: int,
    compounding: LoanCompounding | None = None,
    frequency: PaymentFrequency = PaymentFrequency.MONTHLY,
) -> float:
    """The regular principal + interest payment at the given frequency.

    Regular frequencies amortize the loan over the same term with more,
    smaller payments. Accelerated ones are the monthly payment halved
    (bi-weekly) or quartered (weekly), as Canadian lenders compute them: the
    extra month's worth paid each year goes to principal.
    """
    if principal <= 0 or term_months <= 0:
        return 0.0
    split = _ACCELERATED_SPLIT.get(frequency)
    if split:
        monthly = calculate_monthly_payment(principal, annual_rate, term_months, compounding)
        return round(monthly / split, 2)
    if frequency == PaymentFrequency.MONTHLY:
        return calculate_monthly_payment(principal, annual_rate, term_months, compounding)
    per_year = PAYMENTS_PER_YEAR[frequency]
    return _annuity_payment(
        principal,
        periodic_rate(annual_rate, compounding, per_year),
        payment_count(term_months, frequency),
    )


def step_payment_date(anchor: date, steps: int, frequency: PaymentFrequency) -> date:
    """Shift an anchor date by ``steps`` payment intervals (positive, zero, or negative)."""
    if steps == 0:
        return anchor
    if frequency == PaymentFrequency.SEMI_MONTHLY:
        if anchor.day <= 15:
            m, r = divmod(steps, 2)
            return anchor + relativedelta(months=m, days=15 * r)
        first_day = anchor.day - 15
        second_day = anchor.day
        m, r = divmod(1 + steps, 2)
        target_month = date(anchor.year, anchor.month, 1) + relativedelta(months=m)
        if r == 0:
            return date(target_month.year, target_month.month, first_day)
        last_day = calendar.monthrange(target_month.year, target_month.month)[1]
        return date(target_month.year, target_month.month, min(second_day, last_day))
    if frequency in (PaymentFrequency.BIWEEKLY, PaymentFrequency.ACCELERATED_BIWEEKLY):
        return anchor + timedelta(weeks=2 * steps)
    if frequency in (PaymentFrequency.WEEKLY, PaymentFrequency.ACCELERATED_WEEKLY):
        return anchor + timedelta(weeks=steps)
    return anchor + relativedelta(months=steps)


def payment_date(start: datetime, period: int, frequency: PaymentFrequency) -> datetime:
    """When the given payment (1-based) falls, counting from the loan's start."""
    shifted = step_payment_date(start.date(), period, frequency)
    return datetime(shifted.year, shifted.month, shifted.day, start.hour, start.minute, start.second)


def _expand_lump_sums(
    prepayments: list[LoanPrepayment],
    start_date: date,
    horizon_end: date,
) -> list[tuple[date, float, str | None]]:
    """Expand LUMP_SUM and ANNUAL_LUMP_SUM rules into sorted (date, amount, note) tuples."""
    if horizon_end < start_date:
        return []
    events: list[tuple[date, float, str | None]] = []
    for prep in prepayments:
        amt = float(from_cents(prep.amount_cents))
        if amt <= 0:
            continue
        if prep.type == PrepaymentType.LUMP_SUM:
            if start_date <= prep.effective_date <= horizon_end:
                events.append((prep.effective_date, amt, prep.note))
        elif prep.type == PrepaymentType.ANNUAL_LUMP_SUM:
            end_bound = min(prep.end_date, horizon_end) if prep.end_date else horizon_end
            if end_bound < prep.effective_date or end_bound < start_date:
                continue
            start_yr = max(start_date.year, prep.effective_date.year)
            for yr in range(start_yr, end_bound.year + 1):
                max_day = calendar.monthrange(yr, prep.effective_date.month)[1]
                d = date(yr, prep.effective_date.month, min(prep.effective_date.day, max_day))
                if prep.effective_date <= d <= end_bound and start_date <= d <= horizon_end:
                    events.append((d, amt, prep.note))
    events.sort(key=lambda item: item[0])
    return events


def _recurring_extra_on(prepayments: list[LoanPrepayment], on_date: date) -> float:
    """Sum active RECURRING_EXTRA prepayment amounts applicable on ``on_date``."""
    total = 0.0
    for prep in prepayments:
        if prep.type != PrepaymentType.RECURRING_EXTRA:
            continue
        if prep.effective_date <= on_date and (prep.end_date is None or on_date <= prep.end_date):
            total += float(from_cents(prep.amount_cents))
    return round(total, 2)


def _grid_anchor_and_first_forward(
    checkpoint_date: date,
    next_payment_date: date | None,
    frequency: PaymentFrequency,
) -> tuple[date, int]:
    """Find (anchor, k) such that step(anchor, k, freq) is the first payment strictly after checkpoint_date."""
    if next_payment_date is None:
        return checkpoint_date, 1
    anchor = next_payment_date
    k = 0
    if anchor > checkpoint_date:
        for _ in range(5000):
            prev_d = step_payment_date(anchor, k - 1, frequency)
            if prev_d <= checkpoint_date:
                break
            k -= 1
    else:
        for _ in range(5000):
            k += 1
            if step_payment_date(anchor, k, frequency) > checkpoint_date:
                break
    return anchor, k


def _project_segment(
    *,
    start_date: date,
    checkpoint_date: date,
    checkpoint_balance: float,
    next_payment_date: date | None,
    annual_rate: float,
    compounding: LoanCompounding,
    frequency: PaymentFrequency,
    regular_pi: float,
    escrow: float,
    prepayments: list[LoanPrepayment],
    stop_after_date: date | None = None,
    term_id: str | None = None,
    fixed_total_periods: int | None = None,
    include_past: bool = True,
) -> tuple[list[AmortizationScheduleRow], bool]:
    """Build schedule rows for one term, anchored at (checkpoint_date, checkpoint_balance)."""
    per_year = PAYMENTS_PER_YEAR[frequency]
    rate = periodic_rate(annual_rate, compounding, per_year)
    max_periods = fixed_total_periods if fixed_total_periods is not None else MAX_PROJECTION_YEARS * per_year
    anchor, first_k = _grid_anchor_and_first_forward(checkpoint_date, next_payment_date, frequency)

    # Bound the lump-sum expansion horizon generously.
    horizon_end = stop_after_date or step_payment_date(anchor, first_k + max_periods + 2, frequency)
    forward_lumps = _expand_lump_sums(prepayments, checkpoint_date + timedelta(days=1), horizon_end)
    lump_idx = 0

    forward_rows: list[AmortizationScheduleRow] = []
    remaining = round(checkpoint_balance, 2)
    neg_amort = False

    def _emit_lumps_up_to(limit_date: date, *, inclusive: bool) -> bool:
        nonlocal lump_idx, remaining
        while lump_idx < len(forward_lumps) and remaining > 0:
            lump_d, lump_amt, note = forward_lumps[lump_idx]
            if (lump_d > limit_date) if inclusive else (lump_d >= limit_date):
                break
            lump_idx += 1
            applied = round(min(remaining, lump_amt), 2)
            if applied <= 0:
                continue
            remaining = max(0.0, round(remaining - applied, 2))
            forward_rows.append(
                AmortizationScheduleRow(
                    period=0,
                    payment_date=lump_d.isoformat(),
                    payment=0.0,
                    principal=0.0,
                    interest=0.0,
                    escrow=0.0,
                    total_payment=applied,
                    remaining_balance=remaining,
                    row_type="LUMP_SUM",
                    extra_principal=applied,
                    term_id=term_id,
                    note=note,
                )
            )
        return remaining <= 0

    for step_offset in range(max_periods):
        if remaining <= 0:
            break
        k = first_k + step_offset
        pay_d = step_payment_date(anchor, k, frequency)
        if stop_after_date is not None and pay_d > stop_after_date:
            _emit_lumps_up_to(stop_after_date, inclusive=True)
            break

        # Lump sums strictly before this regular payment date
        if _emit_lumps_up_to(pay_d, inclusive=False):
            break

        interest_payment = round(remaining * rate, 2) if rate > 0 else 0.0
        recurring_extra = _recurring_extra_on(prepayments, pay_d)
        if step_offset == 0 and rate > 0 and (regular_pi + recurring_extra) <= interest_payment:
            neg_amort = True

        principal_payment = round(regular_pi - interest_payment, 2)
        is_final_fixed = fixed_total_periods is not None and (step_offset + 1 == fixed_total_periods)

        if principal_payment >= remaining or is_final_fixed:
            principal_payment = remaining
            payment_pi = round(principal_payment + interest_payment, 2)
            extra_applied = 0.0
            remaining = 0.0
        else:
            payment_pi = regular_pi
            remaining_after_reg = round(remaining - principal_payment, 2)
            if remaining_after_reg <= 0:
                extra_applied = 0.0
                remaining = 0.0
            else:
                extra_applied = round(min(remaining_after_reg, recurring_extra), 2) if recurring_extra > 0 else 0.0
                remaining = max(0.0, round(remaining_after_reg - extra_applied, 2))

        forward_rows.append(
            AmortizationScheduleRow(
                period=0,
                payment_date=pay_d.isoformat(),
                payment=payment_pi,
                principal=principal_payment,
                interest=interest_payment,
                escrow=escrow,
                total_payment=round(payment_pi + extra_applied + escrow, 2),
                remaining_balance=remaining,
                row_type="PAYMENT",
                extra_principal=extra_applied,
                term_id=term_id,
            )
        )

        # Lump sums on the exact same date apply after the scheduled payment
        _emit_lumps_up_to(pay_d, inclusive=True)

    if stop_after_date is not None and remaining > 0:
        _emit_lumps_up_to(stop_after_date, inclusive=True)

    # Backward projection to start_date (only when checkpoint is strictly after start_date)
    backward_rows: list[AmortizationScheduleRow] = []
    if include_past and checkpoint_date > start_date:
        past_lumps = _expand_lump_sums(prepayments, start_date + timedelta(days=1), checkpoint_date)
        past_lump_idx = len(past_lumps) - 1
        b_after = round(checkpoint_balance, 2)
        upper_bound = checkpoint_date

        def _undo_lumps_down_to(lower_date: date, *, lower_inclusive: bool) -> None:
            nonlocal past_lump_idx, b_after
            while past_lump_idx >= 0:
                lump_d, lump_amt, note = past_lumps[past_lump_idx]
                if lump_d > upper_bound:
                    past_lump_idx -= 1
                    continue
                if (lump_d < lower_date) if lower_inclusive else (lump_d <= lower_date):
                    break
                past_lump_idx -= 1
                applied = round(lump_amt, 2)
                backward_rows.append(
                    AmortizationScheduleRow(
                        period=0,
                        payment_date=lump_d.isoformat(),
                        payment=0.0,
                        principal=0.0,
                        interest=0.0,
                        escrow=0.0,
                        total_payment=applied,
                        remaining_balance=b_after,
                        row_type="LUMP_SUM",
                        extra_principal=applied,
                        term_id=term_id,
                        note=note,
                    )
                )
                b_after = round(b_after + applied, 2)

        back_k = first_k - 1
        for _ in range(MAX_PROJECTION_YEARS * per_year):
            pay_d = step_payment_date(anchor, back_k, frequency)
            if pay_d <= start_date:
                break
            _undo_lumps_down_to(pay_d, lower_inclusive=False)

            extra = _recurring_extra_on(prepayments, pay_d)
            b_before = (
                round((b_after + regular_pi + extra) / (1.0 + rate), 2)
                if rate > 0
                else round(b_after + regular_pi + extra, 2)
            )
            interest = round(b_before * rate, 2) if rate > 0 else 0.0
            principal = round(regular_pi - interest, 2)
            backward_rows.append(
                AmortizationScheduleRow(
                    period=0,
                    payment_date=pay_d.isoformat(),
                    payment=regular_pi,
                    principal=principal,
                    interest=interest,
                    escrow=escrow,
                    total_payment=round(regular_pi + extra + escrow, 2),
                    remaining_balance=b_after,
                    row_type="PAYMENT",
                    extra_principal=extra,
                    term_id=term_id,
                )
            )
            b_after = b_before
            upper_bound = pay_d
            back_k -= 1

        _undo_lumps_down_to(start_date, lower_inclusive=False)
        backward_rows.reverse()

    return backward_rows + forward_rows, neg_amort


def minimum_payment(account: Account, balance: float) -> float:
    """The minimum monthly payment on a revolving line at the given balance.

    Interest-only unless the account sets a percentage of the balance, and even
    then never less than the month's interest, so a minimum payment can't let
    the balance grow.
    """
    if balance <= 0:
        return 0.0
    rate = monthly_periodic_rate(
        account.interest_rate or 0.0, account.compounding or LoanCompounding.MONTHLY
    )
    interest = round(balance * rate, 2)
    pct = account.minimum_payment_percent
    if not pct:
        return interest
    return max(interest, round(balance * pct / 100.0, 2))


def generate_revolving_schedule(account: Account, months: int = 12) -> AmortizationScheduleResponse:
    """Projects a line of credit forward, paying the minimum each month.

    A revolving line has no maturity or original principal, so the projection
    starts from today's balance and assumes no new draws. Interest-only keeps
    the balance flat; a percentage minimum pays it down slowly.
    """
    annual_rate = account.interest_rate or 0.0
    compounding = account.compounding or LoanCompounding.MONTHLY
    monthly_rate = monthly_periodic_rate(annual_rate, compounding)
    balance = abs(float(from_cents(account.current_balance_cents or 0)))
    start = datetime.now()

    rows: list[AmortizationScheduleRow] = []
    total_interest = 0.0
    first_payment = minimum_payment(account, balance)
    for period in range(1, months + 1):
        if balance <= 0:
            break
        interest = round(balance * monthly_rate, 2)
        payment = min(minimum_payment(account, balance), round(balance + interest, 2))
        principal = round(payment - interest, 2)
        balance = max(0.0, round(balance - principal, 2))
        total_interest += interest
        rows.append(
            AmortizationScheduleRow(
                period=period,
                payment_date=(start + relativedelta(months=period)).strftime("%Y-%m-%d"),
                payment=payment,
                principal=principal,
                interest=interest,
                escrow=0.0,
                total_payment=payment,
                remaining_balance=balance,
            )
        )

    total_interest_rounded = round(total_interest, 2)
    return AmortizationScheduleResponse(
        account_id=account.id,
        account_name=account.name,
        original_principal=None,
        current_balance=float(from_cents(account.current_balance_cents)),
        interest_rate=annual_rate,
        compounding=compounding.value,
        loan_term_months=None,
        payment=first_payment,
        payment_frequency=PaymentFrequency.MONTHLY.value,
        payments_per_year=12,
        monthly_payment=first_payment,
        escrow_payment=0.0,
        total_interest=total_interest_rounded,
        total_cost=round(sum(r.payment for r in rows), 2),
        payoff_date=rows[-1].payment_date if rows and rows[-1].remaining_balance <= 0 else None,
        schedule=rows,
        is_revolving=True,
        minimum_payment_percent=account.minimum_payment_percent,
        today_balance=float(from_cents(account.current_balance_cents)),
        remaining_interest=total_interest_rounded,
        remaining_payments=len(rows),
    )


def _term_compounding(term: LoanTerm, account: Account) -> LoanCompounding:
    return term.compounding or account.compounding or LoanCompounding.MONTHLY


def _term_frequency(term: LoanTerm) -> PaymentFrequency:
    try:
        return PaymentFrequency(term.payment_frequency or PaymentFrequency.MONTHLY)
    except ValueError:
        return PaymentFrequency.MONTHLY


def _term_regular_payment(term: LoanTerm, account: Account) -> float:
    if term.payment_cents:
        return float(from_cents(term.payment_cents))
    compounding = _term_compounding(term, account)
    frequency = _term_frequency(term)
    checkpoint_bal = float(from_cents(term.balance_as_of_cents))
    return calculate_payment(
        checkpoint_bal,
        term.interest_rate or 0.0,
        term.amortization_months or term.term_months,
        compounding,
        frequency,
    )


def generate_amortization_schedule(
    account: Account,
    *,
    as_of_today: date | None = None,
) -> AmortizationScheduleResponse:
    """Generate a payment-by-payment amortization schedule for a mortgage or term loan.

    When the account has ``LoanTerm`` rows, each term is anchored to its
    ``balance_as_of_date`` / ``balance_as_of`` checkpoint and projected both
    backward to ``start_date`` and forward toward payoff. Loans without terms
    fall back to the account's legacy columns. Any ``LoanPrepayment`` rules
    are applied in both paths.
    """
    if account.type in REVOLVING_TYPES:
        return generate_revolving_schedule(account)

    today = as_of_today or date.today()
    today_str = today.isoformat()
    prepayments = list(account.prepayments or [])
    terms = sorted(list(account.terms or []), key=lambda t: t.start_date)

    schedule_rows: list[AmortizationScheduleRow] = []
    term_summaries: list[LoanTermSummary] = []
    neg_amort = False

    if terms:
        for idx, term in enumerate(terms):
            compounding = _term_compounding(term, account)
            frequency = _term_frequency(term)
            regular_pi = _term_regular_payment(term, account)
            escrow = float(from_cents(term.escrow_cents or 0))
            checkpoint_bal = float(from_cents(term.balance_as_of_cents))
            stop_after = terms[idx + 1].start_date if idx + 1 < len(terms) else None

            seg_rows, seg_neg = _project_segment(
                start_date=term.start_date,
                checkpoint_date=term.balance_as_of_date,
                checkpoint_balance=checkpoint_bal,
                next_payment_date=term.next_payment_date,
                annual_rate=term.interest_rate or 0.0,
                compounding=compounding,
                frequency=frequency,
                regular_pi=regular_pi,
                escrow=escrow,
                prepayments=prepayments,
                stop_after_date=stop_after,
                term_id=term.id,
            )
            neg_amort = neg_amort or seg_neg
            schedule_rows.extend(seg_rows)

            maturity = term.start_date + relativedelta(months=term.term_months)
            maturity_str = maturity.isoformat()
            term_summaries.append(
                LoanTermSummary(
                    id=term.id,
                    start_date=term.start_date.isoformat(),
                    maturity_date=maturity_str,
                    balance_as_of_date=term.balance_as_of_date.isoformat(),
                    balance_as_of=checkpoint_bal,
                    interest_rate=term.interest_rate,
                    compounding=compounding.value,
                    payment_frequency=frequency.value,
                    payment=regular_pi,
                    escrow=escrow,
                    term_months=term.term_months,
                    amortization_months=term.amortization_months,
                    interest_in_term=round(
                        sum(r.interest for r in seg_rows if r.payment_date <= maturity_str), 2
                    ),
                )
            )

        active_term = terms[-1]
        active_compounding = _term_compounding(active_term, account)
        active_frequency = _term_frequency(active_term)
        active_per_year = PAYMENTS_PER_YEAR[active_frequency]
        active_pi = _term_regular_payment(active_term, account)
        active_escrow = float(from_cents(active_term.escrow_cents or 0))
        active_rate = active_term.interest_rate or 0.0
        active_term_months = active_term.term_months
        checkpoint_date = active_term.balance_as_of_date
        checkpoint_bal = float(from_cents(active_term.balance_as_of_cents))
        term_start_date_str = active_term.start_date.isoformat()
        term_maturity_date_str = (active_term.start_date + relativedelta(months=active_term.term_months)).isoformat()
        orig_principal_out = (
            float(from_cents(account.loan_original_principal_cents))
            if account.loan_original_principal_cents
            else checkpoint_bal
        )
        base_principal_for_cost = schedule_rows[0].remaining_balance + schedule_rows[0].principal + schedule_rows[0].extra_principal if schedule_rows else checkpoint_bal
    else:
        principal = float(
            from_cents(account.loan_original_principal_cents or account.current_balance_cents or 0)
        )
        active_rate = account.interest_rate or 0.0
        active_term_months = account.loan_term_months or 360
        active_escrow = float(from_cents(account.escrow_payment_cents or 0))
        active_compounding = account.compounding or LoanCompounding.MONTHLY
        active_frequency = payment_frequency_of(account)
        active_per_year = PAYMENTS_PER_YEAR[active_frequency]
        stored_pi = float(from_cents(account.monthly_payment_cents or 0))
        active_pi = stored_pi or calculate_payment(
            principal, active_rate, active_term_months, active_compounding, active_frequency
        )
        start_dt = (account.loan_origination_date or datetime.now()).date()
        # Preserve fixed period count for legacy loans without prepayments so
        # rounding differences never shorten/lengthen an untouched schedule.
        fixed_periods = None if prepayments else payment_count(active_term_months, active_frequency)
        schedule_rows, neg_amort = _project_segment(
            start_date=start_dt,
            checkpoint_date=start_dt,
            checkpoint_balance=principal,
            next_payment_date=None,
            annual_rate=active_rate,
            compounding=active_compounding,
            frequency=active_frequency,
            regular_pi=active_pi,
            escrow=active_escrow,
            prepayments=prepayments,
            fixed_total_periods=fixed_periods,
            include_past=False,
        )
        checkpoint_date = start_dt
        checkpoint_bal = principal
        term_start_date_str = None
        term_maturity_date_str = None
        orig_principal_out = principal
        base_principal_for_cost = principal

    # Number regular PAYMENT rows sequentially 1..N; LUMP_SUM rows keep period=0.
    period_counter = 0
    for row in schedule_rows:
        if row.row_type == "PAYMENT":
            period_counter += 1
            row.period = period_counter

    total_interest = round(sum(r.interest for r in schedule_rows), 2)
    total_escrow = round(sum(r.escrow for r in schedule_rows), 2)
    payoff_date = (
        schedule_rows[-1].payment_date
        if schedule_rows
        else (checkpoint_date + relativedelta(months=active_term_months)).isoformat()
    )

    past_or_today = [r for r in schedule_rows if r.payment_date <= today_str]
    today_balance = past_or_today[-1].remaining_balance if past_or_today else checkpoint_bal
    future_rows = [r for r in schedule_rows if r.payment_date > today_str]
    remaining_interest = round(sum(r.interest for r in future_rows), 2)
    remaining_payments = sum(1 for r in future_rows if r.row_type == "PAYMENT")
    total_prepayments = round(sum(r.extra_principal for r in future_rows), 2)

    baseline_payoff_date: str | None = None
    interest_saved = 0.0
    months_saved = 0

    if total_prepayments > 0 and not neg_amort:
        # Compare forward projection from the active checkpoint with no prepayments.
        if terms:
            active_term = terms[-1]
            base_rows, base_neg = _project_segment(
                start_date=active_term.start_date,
                checkpoint_date=active_term.balance_as_of_date,
                checkpoint_balance=float(from_cents(active_term.balance_as_of_cents)),
                next_payment_date=active_term.next_payment_date,
                annual_rate=active_term.interest_rate or 0.0,
                compounding=active_compounding,
                frequency=active_frequency,
                regular_pi=active_pi,
                escrow=active_escrow,
                prepayments=[],
                include_past=False,
            )
        else:
            start_dt = (account.loan_origination_date or datetime.now()).date()
            base_rows, base_neg = _project_segment(
                start_date=start_dt,
                checkpoint_date=start_dt,
                checkpoint_balance=checkpoint_bal,
                next_payment_date=None,
                annual_rate=active_rate,
                compounding=active_compounding,
                frequency=active_frequency,
                regular_pi=active_pi,
                escrow=active_escrow,
                prepayments=[],
                include_past=False,
            )
        if base_rows and not base_neg:
            baseline_payoff_date = base_rows[-1].payment_date
            baseline_rem_interest = round(
                sum(r.interest for r in base_rows if r.payment_date > today_str), 2
            )
            interest_saved = max(0.0, round(baseline_rem_interest - remaining_interest, 2))
            if payoff_date and baseline_payoff_date:
                days_saved = (date.fromisoformat(baseline_payoff_date) - date.fromisoformat(payoff_date)).days
                months_saved = max(0, round(days_saved / 30.4375))

    return AmortizationScheduleResponse(
        account_id=account.id,
        account_name=account.name,
        original_principal=orig_principal_out,
        current_balance=float(from_cents(account.current_balance_cents)),
        interest_rate=active_rate,
        compounding=active_compounding.value,
        loan_term_months=active_term_months,
        payment=active_pi,
        payment_frequency=active_frequency.value,
        payments_per_year=active_per_year,
        monthly_payment=round(active_pi * active_per_year / 12.0, 2),
        escrow_payment=active_escrow,
        total_interest=total_interest,
        total_cost=round(base_principal_for_cost + total_interest + total_escrow, 2),
        payoff_date=payoff_date,
        schedule=schedule_rows,
        today_balance=today_balance,
        balance_as_of_date=checkpoint_date.isoformat(),
        balance_as_of=checkpoint_bal,
        term_start_date=term_start_date_str,
        term_maturity_date=term_maturity_date_str,
        remaining_interest=remaining_interest,
        remaining_payments=remaining_payments,
        total_prepayments=total_prepayments,
        baseline_payoff_date=baseline_payoff_date,
        interest_saved_by_prepayments=interest_saved,
        months_saved_by_prepayments=months_saved,
        negative_amortization=neg_amort,
        terms=term_summaries,
        prepayments=[LoanPrepaymentResponse.model_validate(p) for p in prepayments],
    )


def build_renewal_draft(account: Account, *, as_of_today: date | None = None) -> LoanRenewalDraft:
    """Pre-fill a new LoanTerm at the maturity of the current term (or today for legacy loans)."""
    sched = generate_amortization_schedule(account, as_of_today=as_of_today)
    current = account.current_term
    today = as_of_today or date.today()

    if current is not None:
        maturity_date = current.start_date + relativedelta(months=current.term_months)
        compounding = _term_compounding(current, account)
        frequency = _term_frequency(current)
        interest_rate = current.interest_rate
        term_months = current.term_months
        escrow = float(from_cents(current.escrow_cents)) if current.escrow_cents is not None else None
        payment = float(from_cents(current.payment_cents)) if current.payment_cents else sched.payment
    else:
        maturity_date = today
        compounding = account.compounding or LoanCompounding.MONTHLY
        frequency = payment_frequency_of(account)
        interest_rate = account.interest_rate or 0.0
        term_months = account.loan_term_months or 60
        escrow = float(from_cents(account.escrow_payment_cents)) if account.escrow_payment_cents else None
        payment = sched.payment or None

    maturity_str = maturity_date.isoformat()
    up_to_maturity = [r for r in sched.schedule if r.payment_date <= maturity_str]
    balance_at_maturity = (
        up_to_maturity[-1].remaining_balance
        if up_to_maturity
        else float(from_cents(account.current_balance_cents or 0))
    )

    remaining_amort: int | None = None
    if sched.payoff_date:
        payoff_dt = date.fromisoformat(sched.payoff_date)
        if payoff_dt > maturity_date:
            remaining_amort = max(1, round((payoff_dt - maturity_date).days / 30.4375))

    after_maturity_payment = next(
        (r for r in sched.schedule if r.row_type == "PAYMENT" and r.payment_date > maturity_str),
        None,
    )
    next_pay = (
        date.fromisoformat(after_maturity_payment.payment_date)
        if after_maturity_payment
        else step_payment_date(maturity_date, 1, frequency)
    )

    return LoanRenewalDraft(
        start_date=maturity_date,
        balance_as_of_date=maturity_date,
        balance_as_of=round(balance_at_maturity, 2),
        next_payment_date=next_pay,
        interest_rate=interest_rate,
        compounding=compounding,
        payment_frequency=frequency,
        payment=payment,
        escrow=escrow,
        term_months=term_months,
        amortization_months=remaining_amort,
    )


def suggest_loan_split(account: Account, payment_amount: float | None = None) -> LoanSplitSuggestion:
    """
    Given a loan account and payment amount, computes the breakdown:
    Principal + Interest + Escrow, for one payment at the account's frequency.
    """
    revolving = account.type in REVOLVING_TYPES
    current_term = None if revolving else account.current_term

    if current_term is not None:
        annual_rate = current_term.interest_rate or 0.0
        compounding = _term_compounding(current_term, account)
        frequency = _term_frequency(current_term)
        per_year = PAYMENTS_PER_YEAR[frequency]
        escrow = float(from_cents(current_term.escrow_cents or 0))
        stored_pi = _term_regular_payment(current_term, account)
    else:
        annual_rate = account.interest_rate or 0.0
        compounding = account.compounding or LoanCompounding.MONTHLY
        per_year = 12 if revolving else PAYMENTS_PER_YEAR[payment_frequency_of(account)]
        escrow = float(from_cents(account.escrow_payment_cents or 0))
        stored_pi = float(from_cents(account.monthly_payment_cents or 0))

    rate = periodic_rate(annual_rate, compounding, per_year)
    current_balance = abs(float(from_cents(account.current_balance_cents or 0)))
    interest_amount = round(current_balance * rate, 2)

    if payment_amount:
        total_pmt = payment_amount
    elif revolving:
        total_pmt = minimum_payment(account, abs(current_balance))
    else:
        # Stored payment is principal + interest; add escrow and active recurring extra.
        extra = _recurring_extra_on(list(account.prepayments or []), date.today())
        total_pmt = stored_pi + escrow + extra
    principal_amount = max(0.0, round(total_pmt - interest_amount - escrow, 2))

    return LoanSplitSuggestion(
        principal_amount=principal_amount,
        interest_amount=interest_amount,
        escrow_amount=escrow,
    )
