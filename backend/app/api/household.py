from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import exists, func, select
from sqlalchemy.orm import Session
from app.core.actor import Actor, authorize, require_owner
from app.core.batching import update_in_batches
from app.core.database import get_db
from app.core.period_lock import open_period
from app.core.visibility import unrestricted
from app.models.account import account_owners
from app.models.app_user import AppUser
from app.models.contribution_room import ContributionRoom
from app.models.goal import Goal
from app.models.household import HouseholdMember
from app.models.transaction import Transaction
from app.schemas.household import (
    HouseholdMemberCreate,
    HouseholdMemberUpdate,
    HouseholdMemberResponse,
)

router = APIRouter(prefix="/household", tags=["Household"])


@router.get("/members", response_model=list[HouseholdMemberResponse])
def list_household_members(db: Session = Depends(get_db)):
    """Returns all household members."""
    return db.query(HouseholdMember).order_by(HouseholdMember.name.asc()).all()


MEMBER_COLORS = ("#3B82F6", "#10B981", "#8B5CF6", "#F59E0B", "#EC4899", "#06B6D4", "#F97316", "#64748B")


def add_member(db: Session, name: str, relationship: str | None, color: str | None = None) -> HouseholdMember:
    """Create a member (flushed, not committed). Without a colour, the next one
    from the palette, so people tell each other apart at a glance."""
    if not color:
        color = MEMBER_COLORS[db.query(HouseholdMember).count() % len(MEMBER_COLORS)]
    member = HouseholdMember(name=name.strip(), role=relationship or "Other", color=color)
    db.add(member)
    db.flush()
    return member


@router.post("/members", response_model=HouseholdMemberResponse, status_code=status.HTTP_201_CREATED)
def create_household_member(
    member_in: HouseholdMemberCreate,
    _owner: Actor = Depends(require_owner),
    db: Session = Depends(get_db),
):
    """Creates a new household member (e.g. Self, Partner, Dependent, Roommate)."""
    member = HouseholdMember(**member_in.model_dump())
    db.add(member)
    db.commit()
    db.refresh(member)
    return member


@router.get("/members/{member_id}", response_model=HouseholdMemberResponse)
def get_household_member(member_id: str, db: Session = Depends(get_db)):
    member = db.query(HouseholdMember).filter(HouseholdMember.id == member_id).first()
    if not member:
        raise HTTPException(status_code=404, detail="Household member not found")
    return member


@router.put("/members/{member_id}", response_model=HouseholdMemberResponse)
def update_household_member(
    member_id: str,
    member_in: HouseholdMemberUpdate,
    actor: Actor = Depends(authorize),
    db: Session = Depends(get_db),
):
    # Owners edit anyone; everyone else only the member record linked to them.
    if not actor.is_owner and (actor.member_id is None or actor.member_id != member_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={"code": "owner_only", "message": "Only a household owner can do this."},
        )
    member = db.query(HouseholdMember).filter(HouseholdMember.id == member_id).first()
    if not member:
        raise HTTPException(status_code=404, detail="Household member not found")

    for field, val in member_in.model_dump(exclude_unset=True).items():
        setattr(member, field, val)

    db.commit()
    db.refresh(member)
    return member


@router.delete("/members/{member_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_household_member(
    member_id: str,
    _owner: Actor = Depends(require_owner),
    db: Session = Depends(get_db),
):
    """Delete a member. Their accounts, goals and transactions stay.

    Transactions assigned to them become unassigned, in accounts the caller
    can't see too, in bounded batches (each committed: running it again after
    a failure finishes the job). Those in a closed year are left as they were;
    readers treat an id with no member behind it as unassigned. A sign-in
    linked to them is unlinked, not removed.
    """
    member = db.query(HouseholdMember).filter(HouseholdMember.id == member_id).first()
    if not member:
        raise HTTPException(status_code=404, detail="Household member not found")

    # Every account keeps an owner: refuse while this member is the only one
    # of any. account_owners is a plain table, so private accounts count too.
    other = account_owners.alias("other")
    sole = db.execute(
        select(func.count())
        .select_from(account_owners)
        .where(account_owners.c.member_id == member_id)
        .where(
            ~exists().where(other.c.account_id == account_owners.c.account_id, other.c.member_id != member_id)
        )
    ).scalar_one()
    if sole:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "sole_owner",
                "message": "This person still owns accounts. Give those accounts another owner first.",
            },
        )

    with unrestricted():
        update_in_batches(
            db,
            Transaction,
            {"assigned_member_id": None},
            Transaction.assigned_member_id == member_id,
            open_period(db),
        )
    db.query(AppUser).filter(AppUser.member_id == member_id).update({AppUser.member_id: None})
    db.query(Goal).filter(Goal.owner_member_id == member_id).update({Goal.owner_member_id: None})
    db.query(ContributionRoom).filter(ContributionRoom.member_id == member_id).delete()

    # Their accounts stay; only the ownership links go (explicitly, rather
    # than relying on the database's ON DELETE actions).
    db.execute(account_owners.delete().where(account_owners.c.member_id == member_id))
    db.delete(member)
    db.commit()
    return None
