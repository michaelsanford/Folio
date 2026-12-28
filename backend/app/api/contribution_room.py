"""The signed-in person's own contribution room, from their CRA notice.

A figure hints at its owner's income, so nobody else may read it or learn that
it exists. There is no member id to pass: it is always the member the caller's
sign-in is linked to. A row is readable only by the sign-in that saved it,
because an owner can link their own sign-in to someone else's member.

Nothing here is shared with goals, the CRA summary or connected AI apps (MCP
tokens are not session tokens, so they can't call these routes).
"""
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core import clock
from app.core.actor import Actor, authorize
from app.core.database import get_db
from app.core.household import current_household_id
from app.core.money import from_cents, to_cents
from app.models.account import AccountType
from app.models.contribution_room import ContributionRoom
from app.schemas.contribution_room import (
    ContributionRoomUpdate,
    MyContributionRoomResponse,
    RoomPlanResponse,
)
from app.services.fx import load_rates, unconverted
from app.services.goals.cra_rules import ContributionBook, first_owner, plan_window, rrsp_contribution_year

router = APIRouter(prefix="/me/contribution-room", tags=["Contribution room"])

# Each plan and the first year it can have room.
_FIRST_YEAR = {AccountType.TFSA: 2009, AccountType.FHSA: 2023, AccountType.RRSP: 2009}
_PLANS = {plan.value: plan for plan in _FIRST_YEAR}


def _plan_and_year(plan: str, year: int) -> AccountType:
    found = _PLANS.get(plan.upper())
    if found is None:
        raise HTTPException(status_code=404, detail="Unknown plan")
    if not _FIRST_YEAR[found] <= year <= clock.today().year + 1:
        raise HTTPException(
            status_code=422,
            detail=f"Choose a year from {_FIRST_YEAR[found]} to {clock.today().year + 1}.",
        )
    return found


def _linked_member(actor: Actor) -> str:
    if actor.member_id is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "not_linked", "message": "Say which household member you are first."},
        )
    return actor.member_id


def _row(db: Session, member_id: str, plan: AccountType, year: int) -> ContributionRoom | None:
    return (
        db.query(ContributionRoom)
        .filter(
            ContributionRoom.member_id == member_id,
            ContributionRoom.plan == plan.value,
            ContributionRoom.year == year,
        )
        .first()
    )


def _plan_response(
    db: Session,
    actor: Actor,
    plans: dict[AccountType, int],
) -> tuple[list[RoomPlanResponse], list[str]]:
    """The caller's room and own contributions for each ``{plan: year}``."""
    member_id = actor.member_id
    windows = {plan: plan_window(plan, year) for plan, year in plans.items()}
    book = ContributionBook(db, list(plans), max(end for _, end in windows.values()))
    rates = load_rates(db)
    rows = (
        db.query(ContributionRoom)
        .filter(
            ContributionRoom.member_id == member_id,
            ContributionRoom.created_by == actor.user_key,
            ContributionRoom.year.in_(set(plans.values())),
        )
        .all()
    )
    saved = {(r.plan, r.year): r.room_cents for r in rows}
    found: list[RoomPlanResponse] = []
    currencies: list[str | None] = []
    for plan, year in plans.items():
        start, end = windows[plan]
        accounts = [a for a in book.of(plan) if first_owner(a) == member_id]
        currencies += [a.currency for a in accounts]
        contributed = book.cents(accounts, start, end, rates)
        room = saved.get((plan.value, year))
        found.append(
            RoomPlanResponse(
                plan=plan.value,
                year=year,
                window_start=start,
                window_end=end,
                room=None if room is None else float(from_cents(room)),
                contributed=float(from_cents(contributed)),
                remaining=None if room is None else float(from_cents(room - contributed)),
            )
        )
    return found, unconverted(currencies, rates)


@router.get("", response_model=MyContributionRoomResponse)
def get_my_room(
    year: int | None = Query(None, description="Defaults to each plan's current contribution year"),
    actor: Actor = Depends(authorize),
    db: Session = Depends(get_db),
):
    today = clock.today()
    shown = year if year is not None else today.year
    if year is not None:
        _plan_and_year(AccountType.TFSA.value, year)
    if actor.member_id is None:
        return MyContributionRoomResponse(linked=False, year=shown)
    plans = {
        plan: year
        if year is not None
        else rrsp_contribution_year(today) if plan == AccountType.RRSP else today.year
        for plan, first in _FIRST_YEAR.items()
        if year is None or year >= first
    }
    found, no_rate = _plan_response(db, actor, plans)
    return MyContributionRoomResponse(linked=True, year=shown, plans=found, unconverted_currencies=no_rate)


@router.put("/{plan}/{year}", response_model=RoomPlanResponse)
def put_my_room(
    plan: str,
    year: int,
    body: ContributionRoomUpdate,
    actor: Actor = Depends(authorize),
    db: Session = Depends(get_db),
):
    found = _plan_and_year(plan, year)
    member_id = _linked_member(actor)
    row = _row(db, member_id, found, year)
    if row is None:
        row = ContributionRoom(
            household_id=current_household_id(db), member_id=member_id, plan=found.value, year=year
        )
        db.add(row)
    # Whoever saves a figure owns it, whatever was there before.
    row.created_by = actor.user_key
    row.room_cents = to_cents(body.room)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Couldn't save. Try again.") from None
    return _plan_response(db, actor, {found: year})[0][0]


@router.delete("/{plan}/{year}", status_code=status.HTTP_204_NO_CONTENT)
def delete_my_room(
    plan: str,
    year: int,
    actor: Actor = Depends(authorize),
    db: Session = Depends(get_db),
):
    found = _plan_and_year(plan, year)
    member_id = _linked_member(actor)
    row = _row(db, member_id, found, year)
    if row is not None and row.created_by == actor.user_key:
        db.delete(row)
        db.commit()
    return None
