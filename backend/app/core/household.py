"""Which household the current work is for. The only place that decides it."""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.household_unit import Household


def current_household_id(db: Session) -> str:
    """The household's id. With one household per install, that is the first one.

    Creates it when missing (flush only), as after importing an export from
    before households existed.
    """
    found = db.scalars(select(Household.id).order_by(Household.created_at, Household.id).limit(1)).first()
    if found is not None:
        return found
    household = Household()
    db.add(household)
    db.flush()
    return household.id
