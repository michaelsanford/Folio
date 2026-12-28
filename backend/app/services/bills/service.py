"""The household's bills: what the history shows, merged with what people said.

Bills name payees and accounts, so everything here runs in detail scope: other
people's totals-only and private accounts are absent (core/visibility.py).

A bill only found in the history has no row. ``recurring_items`` holds the ones
someone confirmed, dismissed or entered by hand.
"""
from __future__ import annotations

import logging
import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core import clock
from app.core.closed_accounts import AccountClosedError
from app.core.config import settings
from app.core.household import current_household_id
from app.core.log_safety import safe
from app.core.money import from_cents, to_cents
from app.core.visibility import detail_scope
from app.models.account import TERM_LOAN_TYPES, Account
from app.models.category import Category
from app.models.recurring_item import Cadence, RecurringItem, RecurringStatus
from app.models.transaction import Transaction, TransactionSplit
from app.schemas.bill import BillCreate, BillDecision, BillResponse, BillsResponse, BillUpdate
from app.services.analytics.classification import split_kind_case
from app.services.bills import detect
from app.services.bills.schedule import PER_YEAR, ForecastBill, dates_between, next_on_or_after
from app.services.categorization.normalizer import normalize_payee
from app.services.fx import household_amount_cents, load_rates, unconverted

logger = logging.getLogger("folio.bills")

FOUND = "FOUND"
CONFIRMED = RecurringStatus.CONFIRMED.value
DISMISSED = RecurringStatus.DISMISSED.value
MANUAL = RecurringStatus.MANUAL.value

# Room for the " ~2" that tells two bills of one payee apart.
_MAX_PAYEE_KEY = 240
# How far a price may be from a saved one and still be taken as the same bill.
_SAME_PRICE_RATIO = 1.35
# How close to its date a charge must be to count as a manual bill's.
_CLAIM_DAYS = 4
_PAST_DAYS = 366
_FUTURE_DAYS = 750

# Shopping habits, however regular they look. One can still be entered by hand.
_HABITS = frozenset({"groceries", "restaurants", "fast-food", "coffee-shops", "alcohol-bars", "fuel", "shopping"})

Group = tuple[str, str]  # account id, payee key


class BillError(Exception):
    """A request the bills refuse; routers turn it into an HTTP error."""

    def __init__(self, status_code: int, detail: str):
        self.status_code = status_code
        self.detail = detail
        super().__init__(detail)


@dataclass
class _Bill:
    account: object  # id, name, currency
    item_key: str
    name: str
    category_id: str | None
    amount_cents: int  # positive
    cadence: Cadence
    status: str
    anchor: date
    next_date: date | None
    last_date: date | None = None
    id: str | None = None
    category_slug: str | None = None
    varies: bool = False
    previous_cents: int | None = None
    increased_on: date | None = None
    stopped: bool = False
    ids: frozenset[str] = frozenset()

    @property
    def yearly_cents(self) -> int:
        return self.amount_cents * PER_YEAR[self.cadence]

    @property
    def counted(self) -> bool:
        return self.status != DISMISSED and not self.stopped

    def response(self) -> BillResponse:
        return BillResponse(
            id=self.id,
            account_id=self.account.id,
            account_name=self.account.name,
            item_key=self.item_key,
            name=self.name,
            category_id=self.category_id,
            amount=from_cents(self.amount_cents),
            currency=self.account.currency,
            cadence=self.cadence,
            status=self.status,
            next_date=self.next_date,
            last_date=self.last_date,
            yearly_cost=from_cents(self.yearly_cents),
            amount_varies=self.varies,
            previous_amount=None if self.previous_cents is None else from_cents(self.previous_cents),
            increased_on=self.increased_on,
            has_stopped=self.stopped,
            charge_count=len(self.ids),
        )


# ------------------------------------------------------------------- loading


def _clean_key(text: str) -> str:
    return " ".join(text.split()).casefold()[:_MAX_PAYEE_KEY].strip()


def _accounts(db: Session) -> dict[str, object]:
    rows = db.execute(
        select(Account.id, Account.name, Account.currency, Account.type).where(Account.is_active.is_(True))
    )
    return {row.id: row for row in rows}


def _rows(db: Session) -> list[RecurringItem]:
    return list(
        db.scalars(
            select(RecurringItem)
            .where(RecurringItem.household_id == current_household_id(db))
            .order_by(RecurringItem.created_at, RecurringItem.id)
        )
    )


def _charges(db: Session, account_ids: list[str], today: date) -> dict[Group, list[detect.Charge]]:
    """Money out of these accounts that isn't a transfer, by account and payee."""
    if not account_ids:
        return {}
    since = datetime.combine(today - timedelta(days=detect.HISTORY_DAYS), time.min)
    until = datetime.combine(today + timedelta(days=1), time.min)
    query = (
        select(
            Transaction.id,
            Transaction.account_id,
            Transaction.transaction_date,
            Transaction.raw_payee,
            Transaction.normalized_payee,
            Transaction.amount_cents,
            split_kind_case().label("kind"),
            TransactionSplit.amount_cents.label("split_cents"),
            TransactionSplit.category_id,
            Category.slug,
        )
        .join(Transaction.splits)
        .outerjoin(Category, TransactionSplit.category_id == Category.id)
        .where(
            Transaction.account_id.in_(account_ids),
            Transaction.amount_cents < 0,
            Transaction.transaction_date >= since,
            Transaction.transaction_date < until,
        )
    )
    transfers: set[str] = set()
    # transaction id -> its row for the largest split, which names the category.
    largest: dict[str, object] = {}
    for row in db.execute(query):
        if row.kind == "TRANSFER":
            transfers.add(row.id)
        held = largest.get(row.id)
        if held is None or (abs(row.split_cents), row.category_id or "") > (abs(held.split_cents), held.category_id or ""):
            largest[row.id] = row

    names: dict[str, str] = {}
    groups: dict[Group, list[detect.Charge]] = defaultdict(list)
    for txn_id, row in largest.items():
        if txn_id in transfers:
            continue
        name = row.normalized_payee
        if not name:
            name = names.get(row.raw_payee)
            if name is None:
                name = names[row.raw_payee] = normalize_payee(row.raw_payee) or row.raw_payee
        key = _clean_key(name)
        if key:
            groups[(row.account_id, key)].append(
                detect.Charge(
                    id=txn_id,
                    day=row.transaction_date.date(),
                    amount_cents=-row.amount_cents,
                    payee=name[:255],
                    category_id=row.category_id,
                    category_slug=row.slug,
                )
            )
    return groups


# ------------------------------------------------------------- manual claims


def _claims(
    rows: list[RecurringItem], groups: dict[Group, list[detect.Charge]], today: date
) -> dict[str, dict[date, detect.Charge]]:
    """The charges each hand-entered bill stands for, by the due date each pays: one of
    the payee it is named after at about its price, else one of its exact amount
    from anyone. The payee alone isn't enough: a warehouse membership is not the
    groceries bought there. None is claimed twice."""
    manual = [r for r in rows if r.status == MANUAL]
    claimed: dict[str, dict[date, detect.Charge]] = {r.id: {} for r in manual}
    if not manual:
        return claimed
    taken: set[str] = set()
    start = today - timedelta(days=detect.RECENT_DAYS)

    def claim(row: RecurringItem, candidates: list[detect.Charge], window: int) -> None:
        if not candidates:
            return
        paid = claimed[row.id]
        # A charge may come early, so dates just ahead can be paid already.
        for due in dates_between(row.anchor_date, Cadence(row.cadence), start, today + timedelta(days=window)):
            close = [c for c in candidates if c.id not in taken and abs((c.day - due).days) <= window]
            if due in paid or not close:
                continue
            charge = min(close, key=lambda c: (abs((c.day - due).days), c.day, c.id))
            taken.add(charge.id)
            paid[due] = charge

    by_amount: dict[tuple[str, int], list[detect.Charge]] = defaultdict(list)
    for (account_id, _), charges in groups.items():
        for charge in charges:
            by_amount[(account_id, charge.amount_cents)].append(charge)

    for row in manual:
        price = max(1, abs(row.amount_cents))
        same_payee = [
            c
            for key in {_clean_key(row.name), _clean_key(normalize_payee(row.name))}
            for c in groups.get((row.account_id, key), ())
            if price / _SAME_PRICE_RATIO <= c.amount_cents <= price * _SAME_PRICE_RATIO
        ]
        claim(row, same_payee, detect.TOLERANCE[Cadence(row.cadence)])
    for row in manual:
        price = abs(row.amount_cents)
        near = [c for a in (price - 1, price, price + 1) for c in by_amount.get((row.account_id, a), ())]
        claim(row, near, _CLAIM_DAYS)
    return claimed


def _manual_bill(row: RecurringItem, account, paid: dict[date, detect.Charge], today: date) -> _Bill:
    cadence = Cadence(row.cadence)
    next_date = next_on_or_after(row.anchor_date, cadence, max(today, row.anchor_date))
    # Already paid: on to the following date.
    while next_date in paid:
        next_date = next_on_or_after(row.anchor_date, cadence, next_date + timedelta(days=1))
    # Late rather than skipped: expected today, for as long as a found bill is
    # (detect.next_expected).
    grace = today - timedelta(days=detect.TOLERANCE[cadence] + 2)
    missed = dates_between(row.anchor_date, cadence, max(grace, row.anchor_date), today - timedelta(days=1))
    if missed and missed[-1] not in paid and not any(due > missed[-1] for due in paid):
        next_date = today
    return _Bill(
        account=account,
        id=row.id,
        item_key=row.item_key,
        name=row.name,
        category_id=row.category_id,
        amount_cents=abs(row.amount_cents),
        cadence=cadence,
        status=MANUAL,
        anchor=row.anchor_date,
        next_date=next_date,
        last_date=max((c.day for c in paid.values()), default=None),
        ids=frozenset(c.id for c in paid.values()),
    )


# -------------------------------------------------------------------- merging


def _price_gap(series: detect.Series, row: RecurringItem) -> float:
    low, high = sorted((series.amount_cents, max(1, abs(row.amount_cents))))
    return high / max(1, low)


def _assign_keys(
    payee: str, found: list[detect.Series], saved: list[RecurringItem]
) -> list[tuple[str, detect.Series]]:
    """A key for each bill of one payee. Saved keys follow their price, so a
    decision stays with its bill when another starts or stops."""
    keys: dict[int, str] = {}
    pairs = sorted(
        (_price_gap(series, row), i, row.item_key)
        for i, series in enumerate(found)
        for row in saved
    )
    alone = len(found) == 1 and len(saved) == 1
    used: set[str] = set()
    for gap, i, key in pairs:
        if i not in keys and key not in used and (alone or gap <= _SAME_PRICE_RATIO):
            keys[i] = key
            used.add(key)
    used.update(row.item_key for row in saved)
    number = 1
    for i in range(len(found)):
        while i not in keys:
            key = payee if number == 1 else f"{payee} ~{number}"
            number += 1
            if key not in used:
                keys[i] = key
    return [(keys[i], series) for i, series in enumerate(found)]


def _payee_of(item_key: str) -> str:
    head, mark, number = item_key.rpartition(" ~")
    return head if mark and number.isdigit() else item_key


def _from_history(
    account, key: str, series: detect.Series, row: RecurringItem | None, today: date
) -> _Bill:
    status = row.status if row is not None else FOUND
    cadence = Cadence(row.cadence) if status == CONFIRMED else series.cadence
    stopped = detect.is_stopped(series.last_date, cadence, today)
    bill = _Bill(
        account=account,
        item_key=key,
        name=series.name,
        category_id=series.category_id,
        category_slug=series.category_slug,
        amount_cents=series.amount_cents,
        cadence=cadence,
        status=status,
        anchor=series.anchor,
        next_date=None if stopped else detect.next_expected(series.anchor, series.last_date, cadence, today),
        last_date=series.last_date,
        varies=series.varies,
        previous_cents=series.previous_cents,
        increased_on=series.increased_on,
        stopped=stopped,
        ids=series.ids,
    )
    if row is not None:
        bill.id, bill.name, bill.category_id = row.id, row.name, row.category_id
    return bill


def _from_row(account, row: RecurringItem, today: date) -> _Bill:
    """A confirmed or dismissed bill the history no longer shows."""
    cadence = Cadence(row.cadence)
    stopped = detect.is_stopped(row.anchor_date, cadence, today)
    return _Bill(
        account=account,
        id=row.id,
        item_key=row.item_key,
        name=row.name,
        category_id=row.category_id,
        amount_cents=abs(row.amount_cents),
        cadence=cadence,
        status=row.status,
        anchor=row.anchor_date,
        next_date=None if stopped else detect.next_expected(row.anchor_date, row.anchor_date, cadence, today),
        stopped=stopped,
    )


def _build(db: Session, today: date) -> list[_Bill]:
    accounts = _accounts(db)
    rows = [r for r in _rows(db) if r.account_id in accounts]
    groups = _charges(db, list(accounts), today)
    claimed = _claims(rows, groups, today)
    taken = {c.id for paid in claimed.values() for c in paid.values()}

    saved: dict[Group, list[RecurringItem]] = defaultdict(list)
    for row in rows:
        if row.status != MANUAL:
            saved[(row.account_id, _payee_of(row.item_key))].append(row)

    bills: list[_Bill] = []
    covered: set[str] = set()  # saved rows already listed, or paid through a manual bill
    used: set[str] = set(taken)
    for (account_id, payee), charges in groups.items():
        account = accounts[account_id]
        # Charges added to a loan are interest and fees: part of its schedule.
        if account.type in TERM_LOAN_TYPES:
            continue
        mine = saved.get((account_id, payee), [])
        by_key = {row.item_key: row for row in mine}
        for key, series in _assign_keys(payee, detect.find_series(charges, today), mine):
            row = by_key.get(key)
            if row is not None:
                covered.add(row.id)
            if 2 * len(series.ids & taken) > len(series.ids):
                continue
            if row is None and series.category_slug in _HABITS:
                continue
            used |= series.ids
            bill = _from_history(account, key, series, row, today)
            bill.ids -= taken
            bills.append(bill)

    for row in rows:
        account = accounts[row.account_id]
        if row.status == MANUAL:
            bills.append(_manual_bill(row, account, claimed[row.id], today))
        elif row.id not in covered:
            price = max(1, abs(row.amount_cents))
            alike = [
                c for c in groups.get((row.account_id, _payee_of(row.item_key)), ())
                if price / _SAME_PRICE_RATIO <= c.amount_cents <= price * _SAME_PRICE_RATIO
            ]
            charges = [c for c in alike if c.id not in used]
            # Paid through a hand-entered bill: listing it too would count it twice.
            if alike and all(c.id in taken for c in alike):
                continue
            if charges:
                series = detect.describe(charges, Cadence(row.cadence), False, today)
                used |= series.ids
                bills.append(_from_history(account, row.item_key, series, row, today))
            else:
                bills.append(_from_row(account, row, today))

    if any(b.id for b in bills):
        slugs = dict(db.execute(select(Category.id, Category.slug)).all())
        for bill in bills:
            if bill.id:
                bill.category_slug = slugs.get(bill.category_id)
    bills.sort(key=lambda b: (b.next_date or date.max, b.name.casefold(), b.account.id, b.item_key))
    return bills


# -------------------------------------------------------------------- reading


def list_bills(db: Session) -> BillsResponse:
    with detail_scope():
        bills = _build(db, clock.today())
        rates = load_rates(db)
    counted = [b for b in bills if b.counted]
    yearly = sum(household_amount_cents(b.yearly_cents, b.account.currency, rates) for b in counted)
    return BillsResponse(
        items=[b.response() for b in bills],
        monthly_total=from_cents(round(yearly / 12)),
        yearly_total=from_cents(yearly),
        currency=settings.DEFAULT_CURRENCY,
        unconverted_currencies=unconverted((b.account.currency for b in counted), rates),
    )


def forecast_bills(db: Session, today: date) -> list[ForecastBill]:
    """The bills still expected, for the cash flow forecast."""
    with detail_scope():
        bills = _build(db, today)
    return [
        ForecastBill(
            name=b.name,
            account_id=b.account.id,
            account_name=b.account.name,
            currency=b.account.currency,
            amount_cents=-b.amount_cents,
            cadence=b.cadence,
            next_date=b.next_date,
            anchor_date=b.anchor,
            category_slug=b.category_slug,
            transaction_ids=b.ids,
        )
        for b in bills
        if b.counted and b.amount_cents > 0 and b.next_date is not None
    ]


# -------------------------------------------------------------------- writing


def _writable_account(db: Session, account_id: str):
    row = db.execute(select(Account.id, Account.is_active).where(Account.id == account_id)).first()
    if row is None:
        raise BillError(404, "Account not found")
    if not row.is_active:
        raise AccountClosedError()


def _require_category(db: Session, category_id: str | None) -> None:
    if category_id is not None and db.scalar(select(Category.id).where(Category.id == category_id)) is None:
        raise BillError(404, "Category not found")


def _check_date(day: date, today: date) -> None:
    if not today - timedelta(days=_PAST_DAYS) <= day <= today + timedelta(days=_FUTURE_DAYS):
        raise BillError(422, "Choose a next date within the last year or the next two years.")


def _row(db: Session, bill_id: str) -> RecurringItem:
    row = db.scalars(
        select(RecurringItem).where(
            RecurringItem.household_id == current_household_id(db), RecurringItem.id == bill_id
        )
    ).first()
    if row is None:
        raise BillError(404, "Bill not found")
    return row


def _row_by_key(db: Session, account_id: str, item_key: str) -> RecurringItem | None:
    return db.scalars(
        select(RecurringItem).where(
            RecurringItem.account_id == account_id, RecurringItem.item_key == item_key
        )
    ).first()


def _saved(db: Session, bill_id: str, today: date) -> BillResponse:
    for bill in _build(db, today):
        if bill.id == bill_id:
            return bill.response()
    # A confirmed bill now paid through a hand-entered one isn't listed.
    row = _row(db, bill_id)
    account = _accounts(db).get(row.account_id)
    if account is None:
        raise BillError(404, "Bill not found")
    return _from_row(account, row, today).response()


def create_bill(db: Session, bill_in: BillCreate) -> BillResponse:
    today = clock.today()
    with detail_scope():
        _writable_account(db, bill_in.account_id)
        _require_category(db, bill_in.category_id)
        _check_date(bill_in.next_date, today)
        row = RecurringItem(
            id=str(uuid.uuid4()),
            household_id=current_household_id(db),
            account_id=bill_in.account_id,
            item_key=f"manual:{uuid.uuid4().hex}",
            name=bill_in.name,
            category_id=bill_in.category_id,
            amount_cents=-to_cents(bill_in.amount),
            cadence=bill_in.cadence.value,
            anchor_date=bill_in.next_date,
            status=MANUAL,
        )
        db.add(row)
        bill_id = row.id
        db.commit()
        logger.info("Bill %s added to account %s", safe(bill_id), safe(bill_in.account_id))
        return _saved(db, bill_id, today)


def decide_bill(db: Session, decision: BillDecision) -> BillResponse:
    """Confirm or dismiss a bill. Repeating it, or two people doing it at once,
    leaves one row with the last answer."""
    today = clock.today()
    with detail_scope():
        _writable_account(db, decision.account_id)
        row = _row_by_key(db, decision.account_id, decision.item_key)
        if row is None:
            bill = next(
                (
                    b for b in _build(db, today)
                    if b.account.id == decision.account_id and b.item_key == decision.item_key
                ),
                None,
            )
            if bill is None:
                raise BillError(404, "Bill not found")
            # The anchor keeps the usual day of the month, unless it is old.
            anchor = bill.anchor if (bill.last_date - bill.anchor).days <= 45 else bill.last_date
            row = RecurringItem(
                id=str(uuid.uuid4()),
                household_id=current_household_id(db),
                account_id=decision.account_id,
                item_key=decision.item_key,
                name=bill.name,
                category_id=bill.category_id,
                amount_cents=-bill.amount_cents,
                cadence=bill.cadence.value,
                anchor_date=anchor,
                status=decision.status,
            )
            db.add(row)
            bill_id = row.id
            try:
                db.commit()
            except IntegrityError:
                # Someone else decided it a moment ago.
                db.rollback()
                row = _row_by_key(db, decision.account_id, decision.item_key)
                if row is None:
                    raise
            else:
                logger.info("Bill %s saved as %s", safe(bill_id), safe(decision.status))
                return _saved(db, bill_id, today)
        if row.status == MANUAL:
            raise BillError(422, "A bill entered by hand can't be confirmed or dismissed. Delete it instead.")
        row.status = decision.status
        bill_id = row.id
        db.commit()
        logger.info("Bill %s saved as %s", safe(bill_id), safe(decision.status))
        return _saved(db, bill_id, today)


def update_bill(db: Session, bill_id: str, changes_in: BillUpdate) -> BillResponse:
    today = clock.today()
    with detail_scope():
        row = _row(db, bill_id)
        _writable_account(db, row.account_id)
        changes = {
            k: v for k, v in changes_in.model_dump(exclude_unset=True).items()
            if v is not None or k == "category_id"
        }
        if row.status == DISMISSED:
            raise BillError(422, "This bill was dismissed. Confirm it before changing it.")
        if row.status != MANUAL and {"amount", "next_date"} & changes.keys():
            raise BillError(
                422,
                "The amount and next date of this bill come from your transactions. "
                "Only a bill entered by hand can change them.",
            )
        if "category_id" in changes:
            _require_category(db, changes["category_id"])
            row.category_id = changes["category_id"]
        if "name" in changes:
            row.name = changes["name"]
        if "cadence" in changes:
            row.cadence = changes["cadence"].value
        if "amount" in changes:
            row.amount_cents = -to_cents(changes["amount"])
        if "next_date" in changes:
            _check_date(changes["next_date"], today)
            row.anchor_date = changes["next_date"]
        db.commit()
        logger.info("Bill %s updated", safe(bill_id))
        return _saved(db, bill_id, today)


def delete_bill(db: Session, bill_id: str) -> None:
    """Delete a hand-entered bill; a found one goes back to undecided."""
    with detail_scope():
        db.delete(_row(db, bill_id))
        db.commit()
        logger.info("Bill %s deleted", safe(bill_id))
