"""Which units of each lot the recorded sales took (average cost).

A sale comes out of every lot held on its date, in proportion to what was left
of each, so what remains costs the average of what was held. The result depends
only on the lots and the sales, never on the order they were typed in.
"""
from collections.abc import Iterable, Mapping
from datetime import date
from decimal import ROUND_DOWN, Decimal

from sqlalchemy.orm import Session

from app.models.investment import Holding, InvestmentActivity, InvestmentActivityType

# The scale of the quantity columns.
UNIT = Decimal("0.00000001")


class NotEnoughUnits(ValueError):
    """A sale is for more units than were held on its date."""

    def __init__(self, sale: InvestmentActivity, held: Decimal) -> None:
        self.sale = sale
        self.held = held
        super().__init__(f"Only {held.normalize():f} units were held on {sale.trade_date}.")


def closed_by(lots: Iterable, sales: Iterable[InvestmentActivity], *, strict: bool = True) -> dict[str, Decimal]:
    """Units each lot (by id) has lost to ``sales``.

    Raises NotEnoughUnits for a sale the lots of its date can't cover, unless
    ``strict`` is off, when it takes what there is.
    """
    # Not by entry order, so re-recording the same things gives the same split.
    lots = sorted(lots, key=lambda lot: (lot.trade_date, Decimal(lot.quantity), lot.cost_basis_cents, lot.id))
    closed = {lot.id: Decimal(0) for lot in lots}
    # created_at is naive once read back, aware on a row just added.
    for sale in sorted(sales, key=lambda s: (s.trade_date, s.created_at.replace(tzinfo=None), s.id)):
        left = {
            lot.id: remaining
            for lot in lots
            if lot.trade_date <= sale.trade_date and (remaining := Decimal(lot.quantity) - closed[lot.id]) > 0
        }
        held = sum(left.values(), Decimal(0))
        wanted = abs(Decimal(sale.quantity or 0))
        if wanted > held:
            if strict:
                raise NotEnoughUnits(sale, held)
            wanted = held
        if not wanted:
            continue
        taken = {i: (wanted * units / held).quantize(UNIT, rounding=ROUND_DOWN) for i, units in left.items()}
        # What rounding down left over, from the last lot with room for it.
        spare = wanted - sum(taken.values(), Decimal(0))
        for i in reversed(list(left)):
            extra = min(spare, left[i] - taken[i])
            taken[i] += extra
            spare -= extra
        for i, units in taken.items():
            closed[i] += units
    return closed


def replay_sales(holding: Holding, sales: Iterable[InvestmentActivity]) -> None:
    """Write onto the holding's lots what ``sales`` (the ones that reduce it) took.

    The lots must be flushed. Raises NotEnoughUnits before changing any of them.
    """
    closed = closed_by(holding.lots, sales)
    for lot in holding.lots:
        if Decimal(lot.closed_quantity or 0) != closed[lot.id]:
            lot.closed_quantity = closed[lot.id]


def applied_sales(
    db: Session, holdings: Iterable[Holding], activities: Iterable[InvestmentActivity] | None = None
) -> dict[tuple[str, str], list[InvestmentActivity]]:
    """The sales taken out of these holdings' lots, by (account, security), in one query.

    ``activities``: all of the accounts' activity, when already loaded.
    """
    account_ids = {h.account_id for h in holdings}
    found: dict[tuple[str, str], list[InvestmentActivity]] = {}
    if not account_ids:
        return found
    if activities is None:
        activities = db.query(InvestmentActivity).filter(
            InvestmentActivity.account_id.in_(account_ids),
            InvestmentActivity.type == InvestmentActivityType.SELL,
            InvestmentActivity.reduces_holding.is_(True),
        )
    for sale in activities:
        if sale.type == InvestmentActivityType.SELL and sale.reduces_holding:
            found.setdefault((sale.account_id, sale.security_id), []).append(sale)
    return found


def closed_as_of(
    db: Session,
    holdings: Iterable[Holding],
    as_of: date,
    activities: Iterable[InvestmentActivity] | None = None,
) -> Mapping[str, Decimal]:
    """What each lot had lost by ``as_of``, for holdings whose lots sales reduce.

    ``closed_quantity`` also counts later sales. Worked out in memory: the rows
    are never touched. Lots not named here keep their stored figure.
    """
    # A sale that reduced a lot left it partly closed: without one, nothing to ask.
    holdings = [h for h in holdings if any(lot.closed_quantity for lot in h.lots)]
    sales = applied_sales(db, holdings, activities)
    closed: dict[str, Decimal] = {}
    for h in holdings:
        if mine := sales.get((h.account_id, h.security_id)):
            closed.update(closed_by(h.lots, [s for s in mine if s.trade_date <= as_of], strict=False))
    return closed
