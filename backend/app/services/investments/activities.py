"""Recording, changing and undoing investment activity: the one place for API and MCP.

An activity can do two things besides being a record:

* a **sale** takes its units out of the position's lots at average cost
  (``reduces_holding``, see ``lots``);
* it can move the account's **cash** position, with a lot of its own in the
  account's cash holding (``Lot.activity_id``). A purchase paid with that cash
  owns both its lot and the negative cash lot.

Everything here flushes only; the caller revalues and commits, or rolls back.
Refusals are 422s with a code and a sentence for the person.
"""
from datetime import date
from decimal import Decimal

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from app.core import clock
from app.core.closed_accounts import AccountClosedError
from app.core.config import settings
from app.core.money import from_cents, round_half_up_cents, to_cents
from app.models.account import Account
from app.models.investment import (
    AssetClass,
    Holding,
    InvestmentActivity,
    InvestmentActivityType,
    Lot,
    Security,
)
from app.schemas.investment import (
    InvestmentActivityCreate,
    InvestmentActivityResponse,
    InvestmentActivityUpdate,
    LotCreate,
)
from app.services.investments.lots import UNIT, NotEnoughUnits, applied_sales, replay_sales
from app.services.investments.securities import (
    find_security,
    get_or_create_cash_security,
    get_or_create_security,
)

Kind = InvestmentActivityType

# Money in is positive, money out negative.
_MONEY_IN = (Kind.CONTRIBUTION, Kind.DIVIDEND, Kind.SELL)


def _refuse(code: str, message: str, **extra) -> HTTPException:
    return HTTPException(status_code=422, detail={"code": code, "message": message, **extra})


def _units(quantity: Decimal) -> str:
    return f"{quantity.normalize():,f}"


def _money(cents: int, account: Account) -> str:
    return f"{from_cents(cents):,.2f} {account.currency or settings.DEFAULT_CURRENCY}"


def _open_account(db: Session, account_id: str) -> Account:
    """The account, locked so two changes can't both spend the same cash or units."""
    db.flush()
    db.execute(select(Account.id).where(Account.id == account_id).with_for_update())
    account = db.query(Account).filter(Account.id == account_id).one()
    # Said first: a closed account's answer is not "not enough cash".
    if not account.is_active:
        raise AccountClosedError()
    return account


def _holding(db: Session, account_id: str, security_id: str | None) -> Holding | None:
    if security_id is None:
        return None
    return (
        db.query(Holding)
        .filter(Holding.account_id == account_id, Holding.security_id == security_id)
        .first()
    )


# ------------------------------------------------------------------- positions


def replay_holding(
    db: Session, holding: Holding, saving: InvestmentActivity | None = None, *, sale_changed: bool = False
) -> None:
    """Take the holding's sales out of its lots again, after either has changed.

    With no sales left to take, the lots are only touched when a sale just went
    (``sale_changed``): otherwise there is nothing of ours in them to undo.
    """
    db.flush()
    sales = applied_sales(db, [holding]).get((holding.account_id, holding.security_id), [])
    if not sales and not sale_changed:
        return
    try:
        replay_sales(holding, sales)
    except NotEnoughUnits as exc:
        symbol, day = holding.security.symbol, exc.sale.trade_date
        held = _units(exc.held)
        if saving is not None and exc.sale.id == saving.id:
            message = f"Only {held} units of {symbol} were held on {day}."
        else:
            message = (
                f"The sale on {day} depends on these units: only {held} units of {symbol} would be held "
                f"then, and it sold {_units(abs(Decimal(exc.sale.quantity or 0)))}."
            )
        raise _refuse("not_enough_units", message, held=f"{exc.held.normalize():f}", date=day.isoformat()) from exc
    db.flush()


def release_sales(db: Session, account_id: str, security_id: str, *, cash_confirmed: bool = False) -> None:
    """The position's lots are being replaced or removed: its sales stay as
    records, so a later replay can't take their units out a second time.

    ``cash_confirmed``: the account's cash is as stated too (a holdings
    import), so deleting such a sale must not take its proceeds out, nor
    deleting a purchase put back what it cost.
    """
    sales = (
        db.query(InvestmentActivity)
        .filter(
            InvestmentActivity.account_id == account_id,
            InvestmentActivity.security_id == security_id,
            InvestmentActivity.reduces_holding.is_(True),
        )
        .all()
    )
    for sale in sales:
        sale.reduces_holding = False
    if cash_confirmed:
        purchases = db.scalars(
            select(InvestmentActivity.id).where(
                InvestmentActivity.account_id == account_id,
                InvestmentActivity.security_id == security_id,
                InvestmentActivity.type == Kind.BUY,
            )
        ).all()
        for lot in _linked_lots(db, account_id, [*(sale.id for sale in sales), *purchases]):
            if _is_cash_lot(lot):
                lot.activity_id = None
    db.flush()


# ------------------------------------------------------------------------ cash


def _cash_holding(db: Session, account: Account) -> Holding | None:
    security = get_or_create_cash_security(db, account.currency or settings.DEFAULT_CURRENCY)
    return _holding(db, account.id, security.id)


def cash_cents(db: Session, account: Account) -> int:
    """Uninvested cash in the account's own currency."""
    holding = _cash_holding(db, account)
    if holding is None:
        return 0
    return round_half_up_cents(
        sum((Decimal(lot.quantity) - Decimal(lot.closed_quantity) for lot in holding.lots), Decimal(0)) * 100
    )


def _add_cash(db: Session, account: Account, activity: InvestmentActivity) -> None:
    holding = _cash_holding(db, account)
    if holding is None and account.current_balance_cents:
        # A first holding makes the account worth its holdings: this cash alone
        # would replace the balance.
        if db.query(Holding.id).filter(Holding.account_id == account.id).first() is None:
            raise _refuse(
                "balance_without_holdings",
                f"This account’s balance of {_money(account.current_balance_cents, account)} isn’t split into "
                "holdings, so its cash can’t be tracked. Record this without changing cash, or add its holdings first.",
            )
    if holding is None:
        security = get_or_create_cash_security(db, account.currency or settings.DEFAULT_CURRENCY)
        holding = Holding(account_id=account.id, security=security)
        db.add(holding)
    cents = activity.amount_cents - activity.fee_cents
    holding.lots.append(
        Lot(
            trade_date=activity.trade_date,
            quantity=from_cents(cents),
            cost_basis_cents=cents,
            fee_cents=0,
            is_snapshot=False,
            activity_id=activity.id,
        )
    )
    db.flush()


def _linked_lots(db: Session, account_id: str, activity_ids: list[str]) -> list[Lot]:
    if not activity_ids:
        return []
    return (
        db.query(Lot)
        .join(Holding, Lot.holding_id == Holding.id)
        .options(joinedload(Lot.holding).joinedload(Holding.security))
        .filter(Holding.account_id == account_id, Lot.activity_id.in_(activity_ids))
        .all()
    )


def _is_cash_lot(lot: Lot) -> bool:
    return lot.holding.security.asset_class == AssetClass.CASH


def _remove_lots(db: Session, lots: list[Lot]) -> list[Holding]:
    holdings: dict[str, Holding] = {}
    for lot in lots:
        holding = lot.holding
        holdings[holding.id] = holding
        holding.lots.remove(lot)  # delete-orphan
    db.flush()
    return list(holdings.values())


def _drop_empty(db: Session, holding: Holding | None) -> None:
    if holding is not None and not holding.lots:
        db.delete(holding)
        db.flush()


# ------------------------------------------------------------------ validation


def _check_values(
    kind: InvestmentActivityType, trade_date: date, amount: Decimal, fee: Decimal, quantity: Decimal | None
) -> None:
    if trade_date > clock.today():
        raise _refuse("date_in_future", "Choose today or an earlier date.")
    cents = to_cents(amount)
    name = {Kind.SELL: "sale", Kind.BUY: "purchase"}.get(kind, kind.value.lower())
    if kind == Kind.SELL:
        if cents < 0:
            raise _refuse("amount_sign", "The amount of a sale can't be negative.")
        if quantity is None or quantity <= 0:
            raise _refuse("quantity_required", "Say how many units were sold.")
    elif kind in _MONEY_IN:
        if cents <= 0:
            raise _refuse("amount_sign", f"The amount of a {name} must be positive: it is money coming in.")
    elif cents >= 0:
        raise _refuse("amount_sign", f"The amount of a {name} must be negative: it is money going out.")
    if fee < 0:
        raise _refuse("fee_negative", "The commission can't be negative.")


def _quantity(value: Decimal | None) -> Decimal | None:
    return None if value is None else value.quantize(UNIT)


def _check_cash(db: Session, account: Account, before: int, *, deleting: bool = False) -> None:
    after = cash_cents(db, account)
    if after >= 0 or after >= before:
        return
    if deleting:
        message = (
            f"This can’t be deleted because its money has since been used. Cash in this account is "
            f"{_money(before, account)}, and deleting this would take out {_money(before - after, account)}."
        )
    else:
        message = f"There is only {_money(before, account)} of cash in this account."
    raise _refuse("not_enough_cash", message, available=float(from_cents(before)))


# ------------------------------------------------------------------- operations


def create_activity(db: Session, account: Account, payload: InvestmentActivityCreate) -> InvestmentActivity:
    account = _open_account(db, account.id)
    quantity = _quantity(payload.quantity)
    _check_values(payload.type, payload.trade_date, payload.amount, payload.fee, quantity)

    security = None
    if payload.symbol and payload.symbol.strip():
        security = get_or_create_security(db, payload.symbol, currency=account.currency)
    holding = None
    selling = payload.type == Kind.SELL
    if selling:
        if security is None:
            raise _refuse("symbol_required", "Say which position was sold.")
        if security.asset_class == AssetClass.CASH:
            raise _refuse("cannot_sell_cash", "Cash can't be sold. Record a withdrawal instead.")
        if payload.adjust_holding:
            holding = _holding(db, account.id, security.id)
            if holding is None:
                raise _refuse("not_held", f"This account doesn’t hold {security.symbol}.")

    affects_cash = payload.affects_cash
    if affects_cash is None:
        affects_cash = holding is not None
    if affects_cash and payload.type == Kind.BUY:
        raise _refuse(
            "buy_is_record_only",
            "A purchase recorded here doesn’t move cash. Add the holding and pay with cash instead.",
        )

    before = cash_cents(db, account) if affects_cash else 0
    activity = InvestmentActivity(
        account_id=account.id,
        security_id=security.id if security else None,
        type=payload.type,
        trade_date=payload.trade_date,
        quantity=quantity,
        amount_cents=to_cents(payload.amount),
        fee_cents=to_cents(payload.fee),
        notes=payload.notes,
        reduces_holding=True if holding is not None else None,
    )
    db.add(activity)
    db.flush()
    if holding is not None:
        replay_holding(db, holding, activity, sale_changed=True)
    if affects_cash:
        _add_cash(db, account, activity)
        _check_cash(db, account, before)
    return activity


def buy_with_cash(
    db: Session, account: Account, security: Security, lots: list[LotCreate]
) -> InvestmentActivity:
    """The BUY that pays for ``lots`` from the account's cash and owns them.

    The caller adds the purchased lots with this activity's id.
    """
    account = _open_account(db, account.id)
    if security.asset_class == AssetClass.CASH:
        raise _refuse("cannot_buy_cash", "Cash can't be bought with cash.")
    if not lots:
        raise _refuse("quantity_required", "Say what was bought.")
    day = max(lot.trade_date for lot in lots)
    if day > clock.today():
        raise _refuse("date_in_future", "Choose today or an earlier date.")
    cost = sum(to_cents(lot.cost_basis) for lot in lots)
    fee = sum(to_cents(lot.fee) for lot in lots)
    before = cash_cents(db, account)
    if cost + fee > before:
        raise _refuse(
            "not_enough_cash",
            f"There is only {_money(before, account)} of cash in this account.",
            available=float(from_cents(before)),
        )
    activity = InvestmentActivity(
        account_id=account.id,
        security_id=security.id,
        type=Kind.BUY,
        trade_date=day,
        quantity=_quantity(sum((lot.quantity for lot in lots), Decimal(0))),
        amount_cents=-cost,
        fee_cents=fee,
    )
    db.add(activity)
    db.flush()
    _add_cash(db, account, activity)
    return activity


def update_activity(db: Session, activity: InvestmentActivity, payload: InvestmentActivityUpdate) -> None:
    """Undo what the activity did and apply it as changed. Fields left out stay."""
    account = _open_account(db, activity.account_id)
    sent = payload.model_fields_set

    symbol = activity.security.symbol if activity.security else None
    given = (payload.symbol or "").strip().upper()
    same_symbol = not given or given == symbol
    if not same_symbol:
        found = find_security(db, given, account.currency)
        same_symbol = found is not None and found.id == activity.security_id
    if (
        (payload.type is not None and payload.type != activity.type)
        or (payload.account_id is not None and payload.account_id != activity.account_id)
        or not same_symbol
    ):
        raise _refuse(
            "cannot_change",
            "The type, account and symbol can’t be changed. Delete this and record it again.",
        )

    day = payload.trade_date or activity.trade_date
    amount = payload.amount if payload.amount is not None else from_cents(activity.amount_cents)
    fee = payload.fee if payload.fee is not None else from_cents(activity.fee_cents)
    quantity = _quantity(payload.quantity) if payload.quantity is not None else activity.quantity
    linked = _linked_lots(db, account.id, [activity.id])
    had_cash = any(_is_cash_lot(lot) for lot in linked)
    affects_cash = had_cash if payload.affects_cash is None else payload.affects_cash

    changed = (
        day != activity.trade_date
        or to_cents(amount) != activity.amount_cents
        or to_cents(fee) != activity.fee_cents
        or quantity != activity.quantity
        or affects_cash != had_cash
    )
    if activity.type == Kind.BUY and changed:
        raise _refuse(
            "buy_notes_only", "Only the note on a purchase can be changed. Delete it and add the holding again."
        )

    if "notes" in sent:
        activity.notes = payload.notes
    if not changed:
        db.flush()
        return

    _check_values(activity.type, day, amount, fee, quantity)
    before = cash_cents(db, account)
    cash = _remove_lots(db, [lot for lot in linked if _is_cash_lot(lot)])
    activity.trade_date = day
    activity.amount_cents = to_cents(amount)
    activity.fee_cents = to_cents(fee)
    activity.quantity = quantity
    db.flush()
    if activity.reduces_holding:
        holding = _holding(db, account.id, activity.security_id)
        if holding is not None:
            replay_holding(db, holding, activity, sale_changed=True)
    if affects_cash:
        _add_cash(db, account, activity)
    _check_cash(db, account, before)
    for holding in cash:
        _drop_empty(db, holding)


def delete_activity(db: Session, activity: InvestmentActivity) -> None:
    """Remove the activity and whatever it did."""
    account = _open_account(db, activity.account_id)
    linked = _linked_lots(db, account.id, [activity.id])
    before = cash_cents(db, account) if linked else 0
    touched = _remove_lots(db, linked)
    was_sale = bool(activity.reduces_holding)
    if was_sale:
        sold = _holding(db, account.id, activity.security_id)
        if sold is not None and sold not in touched:
            touched.append(sold)
    db.delete(activity)
    db.flush()
    for holding in touched:
        if holding.security.asset_class != AssetClass.CASH:
            replay_holding(db, holding, sale_changed=was_sale)
    if linked:
        _check_cash(db, account, before, deleting=True)
    for holding in touched:
        _drop_empty(db, holding)


# -------------------------------------------------------------------- responses


def activity_responses(db: Session, activities: list[InvestmentActivity]) -> list[InvestmentActivityResponse]:
    """What each activity is and what it did, with one query for the lots."""
    cash: set[str] = set()
    bought: set[str] = set()
    ids = [a.id for a in activities]
    for start in range(0, len(ids), 500):
        for activity_id, asset_class in (
            db.query(Lot.activity_id, Security.asset_class)
            .join(Holding, Lot.holding_id == Holding.id)
            .join(Security, Holding.security_id == Security.id)
            .filter(Lot.activity_id.in_(ids[start : start + 500]))
        ):
            (cash if asset_class == AssetClass.CASH else bought).add(activity_id)
    return [
        InvestmentActivityResponse(
            id=a.id,
            account_id=a.account_id,
            account_name=a.account.name if a.account else None,
            type=a.type,
            trade_date=a.trade_date,
            symbol=a.security.symbol if a.security else None,
            name=a.security.name if a.security else None,
            quantity=a.quantity,
            amount=float(from_cents(a.amount_cents)),
            fee=float(from_cents(a.fee_cents)),
            notes=a.notes,
            affects_cash=a.id in cash,
            reduces_holding=bool(a.reduces_holding),
            adds_holding=a.id in bought,
        )
        for a in activities
    ]
