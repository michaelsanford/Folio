from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session, selectinload
from app.core import clock
from app.core.database import get_db
from app.core.money import from_cents, to_cents
from app.core.visibility import visible_account_ids
from app.models.account import LIABILITY_TYPES, Account, AccountType
from app.models.goal import Goal, GoalType, join_category_ids, split_category_ids
from app.models.household import HouseholdMember
from app.schemas.goal import (
    GoalCreate,
    GoalUpdate,
    GoalResponse,
    EmergencyFundCalcRequest,
    EmergencyFundCalcResponse,
    CraSummaryResponse,
)
from app.services.analytics.engine import net_worth_now
from app.services.fx import household_amount_cents, load_rates, unconverted
from app.services.goals.cra_rules import (
    ContributionBook,
    calculate_emergency_fund,
    first_owner,
    get_cra_contribution_summary,
    plan_window,
    rrsp_contribution_year,
)

router = APIRouter(prefix="/goals", tags=["Goals"])

# Goals whose progress is the year's contributions, never an account balance.
_CONTRIBUTION_GOALS = {
    GoalType.TFSA_ANNUAL: AccountType.TFSA,
    GoalType.FHSA_ANNUAL: AccountType.FHSA,
    GoalType.RRSP_ANNUAL: AccountType.RRSP,
    GoalType.RESP_ANNUAL: AccountType.RESP,
}


def _goal_year(goal: Goal) -> int:
    day = goal.target_date or clock.today()
    return rrsp_contribution_year(day) if goal.type == GoalType.RRSP_ANNUAL else day.year


@dataclass(frozen=True)
class _GoalContext:
    """What working out ``effective_current_amount`` needs, loaded once for a list."""

    accounts: dict[str, Account] = field(default_factory=dict)
    visible: set[str] = field(default_factory=set)
    rates: dict[str, Decimal] = field(default_factory=dict)
    net_worth_cents: int = 0
    net_worth_unconverted: str | None = None
    book: ContributionBook | None = None


def _goal_context(goals: list[Goal], db: Session) -> _GoalContext:
    """Linked accounts (one IN lookup), the visible account ids, the exchange
    rates, the net worth and the registered contributions (once each) for
    ``goals``."""
    linked_ids = {g.linked_account_id for g in goals if g.linked_account_id}
    follows_net_worth = any(g.type == GoalType.NET_WORTH for g in goals)
    counted = [g for g in goals if g.type in _CONTRIBUTION_GOALS]
    if not linked_ids and not follows_net_worth and not counted:
        return _GoalContext()
    rates = load_rates(db)
    accounts, visible = {}, set()
    if linked_ids:
        linked = db.query(Account).options(selectinload(Account.owners)).filter(Account.id.in_(linked_ids))
        accounts = {a.id: a for a in linked.all()}
        visible = visible_account_ids(db)
    net_worth_cents, no_rate = 0, []
    if follows_net_worth:
        # The router counts others' "totals only" accounts, as the dashboard
        # does, so their currencies are named here just as they are there.
        worth = net_worth_now(db, rates)
        net_worth_cents = worth.net_cents
        no_rate = unconverted([a.currency for a in worth.accounts], rates)
    book = None
    if counted:
        plans = {_CONTRIBUTION_GOALS[g.type] for g in counted}
        through: date = max(plan_window(_CONTRIBUTION_GOALS[g.type], _goal_year(g))[1] for g in counted)
        book = ContributionBook(db, plans, through)
    return _GoalContext(accounts, visible, rates, net_worth_cents, no_rate[0] if no_rate else None, book)


def _counted_accounts(goal: Goal, context: _GoalContext) -> tuple[str | None, list[Account]]:
    """Whose contributions the goal counts (None: everyone's) and in which
    accounts. Room is personal, so all of a person's accounts of the plan count;
    an RESP goal linked to one counts that one."""
    plan = _CONTRIBUTION_GOALS[goal.type]
    linked = context.accounts.get(goal.linked_account_id) if goal.linked_account_id else None
    person = goal.owner_member_id or (first_owner(linked) if linked else None)
    accounts = context.book.of(plan)
    if plan == AccountType.RESP:
        if linked and linked.type == plan:
            return person, [linked]
        # Often opened jointly, so any owner's.
        return person, [a for a in accounts if person is None or person in a.owner_member_ids]
    return person, [a for a in accounts if person is None or first_owner(a) == person]


def _to_goal_response(goal: Goal, db: Session, context: _GoalContext | None = None) -> GoalResponse:
    context = context or _goal_context([goal], db)
    accounts, visible, rates = context.accounts, context.visible, context.rates
    # If linked to an account, current balance is drawn from the account
    no_rate_for: str | None = None
    follows_net_worth = goal.type == GoalType.NET_WORTH
    tracked: dict = {}
    counted: list[Account] = []
    if goal.type in _CONTRIBUTION_GOALS:
        year = _goal_year(goal)
        start, end = plan_window(_CONTRIBUTION_GOALS[goal.type], year)
        person, counted = _counted_accounts(goal, context)
        tracked = {
            "tracks_contributions": bool(counted),
            "tracked_year": year,
            "tracked_start": start,
            "tracked_end": end,
            "tracked_member_id": person,
        }

    if counted:
        missing = unconverted([a.currency for a in counted], rates)
        no_rate_for = missing[0] if missing else None
        effective_current = float(from_cents(context.book.cents(counted, start, end, rates)))
    elif follows_net_worth:
        effective_current = float(from_cents(context.net_worth_cents))
    elif goal.linked_account_id and not tracked:
        acc = accounts.get(goal.linked_account_id)
        # The target is in the household currency, so the balance is converted.
        missing = unconverted([acc.currency], rates) if acc else []
        no_rate_for = missing[0] if missing else None
        effective_current = (
            float(from_cents(household_amount_cents(acc.current_balance_cents, acc.currency, rates))) if acc else 0.0
        )
        if acc and not missing and goal.type == GoalType.DEBT_PAYOFF and acc.type in LIABILITY_TYPES:
            # The target is the debt to clear and the balance is what is still
            # owed, so progress is what has been paid off so far.
            effective_current = max(0.0, float(from_cents(goal.target_amount_cents)) - effective_current)
    else:
        effective_current = float(from_cents(goal.current_amount_cents)) if goal.current_amount_cents is not None else 0.0

    target = float(from_cents(goal.target_amount_cents))
    progress = round((float(effective_current) / target * 100.0), 1) if target > 0 else 0.0

    if follows_net_worth:
        progress = max(progress, 0.0)  # owing more than is owned

    return GoalResponse(
        id=goal.id,
        name=goal.name,
        type=goal.type,
        target_amount=target,
        current_amount=float(from_cents(goal.current_amount_cents)) if goal.current_amount_cents is not None else None,
        effective_current_amount=round(effective_current, 2),
        progress_percentage=min(progress, 999.0),
        unconverted_currency=context.net_worth_unconverted
        if follows_net_worth
        else no_rate_for if counted or goal.linked_account_id in visible else None,
        **tracked,
        target_date=goal.target_date,
        emergency_fund_months=goal.emergency_fund_months,
        excluded_category_ids=split_category_ids(goal.excluded_category_ids) or None,
        linked_account_id=goal.linked_account_id
        if goal.linked_account_id and goal.linked_account_id in visible
        else None,
        owner_member_id=goal.owner_member_id,
        notes=goal.notes,
        created_at=goal.created_at,
        updated_at=goal.updated_at,
    )


def _check_links(db: Session, data: dict, goal: Goal | None = None) -> None:
    """A newly set owner must exist, and a newly linked account be one the
    person sees in detail: the goal shows its balance. A net worth goal follows
    every account, so it takes no linked one."""
    if data.get("type", goal.type if goal else None) == GoalType.NET_WORTH:
        data["linked_account_id"] = None
    owner = data.get("owner_member_id")
    if owner is not None and (goal is None or owner != goal.owner_member_id):
        if db.get(HouseholdMember, owner) is None:
            raise HTTPException(status_code=404, detail="Household member not found")
    account = data.get("linked_account_id")
    if account is not None and (goal is None or account != goal.linked_account_id):
        if account not in visible_account_ids(db):
            raise HTTPException(status_code=404, detail="Account not found")


@router.get("", response_model=list[GoalResponse])
def list_goals(
    owner_member_id: str | None = None,
    goal_type: Annotated[GoalType | None, Query(alias="type")] = None,
    db: Session = Depends(get_db),
):
    """Lists all household savings and CRA tracking goals."""
    query = db.query(Goal)
    if owner_member_id:
        query = query.filter(Goal.owner_member_id == owner_member_id)
    if goal_type:
        query = query.filter(Goal.type == goal_type)
    goals = query.order_by(Goal.created_at.asc()).all()
    context = _goal_context(goals, db)
    return [_to_goal_response(g, db, context) for g in goals]


@router.post("", response_model=GoalResponse, status_code=status.HTTP_201_CREATED)
def create_goal(goal_in: GoalCreate, db: Session = Depends(get_db)):
    """Creates a new savings, debt payoff, or CRA room goal."""
    data = goal_in.model_dump()
    _check_links(db, data)
    data["target_amount_cents"] = to_cents(data.pop("target_amount"))
    cur = data.pop("current_amount", None)
    data["current_amount_cents"] = to_cents(cur) if cur is not None else None
    data["excluded_category_ids"] = join_category_ids(data["excluded_category_ids"])

    goal = Goal(**data)
    db.add(goal)
    db.commit()
    db.refresh(goal)
    return _to_goal_response(goal, db)


@router.get("/emergency-fund-calc", response_model=EmergencyFundCalcResponse)
def get_emergency_fund_suggestion(
    months: int = Query(6, ge=1, le=36, description="Emergency fund duration in months"),
    lookback_months: int = Query(6, ge=1, le=24, description="Lookback window in months"),
    excluded_categories: str | None = Query(None, description="Comma-separated category IDs to exclude"),
    db: Session = Depends(get_db),
):
    """Calculates suggested emergency fund with optional category exclusions."""
    excl_list = [c.strip() for c in excluded_categories.split(",") if c.strip()] if excluded_categories else []
    return calculate_emergency_fund(
        db,
        months=months,
        lookback_months=lookback_months,
        excluded_category_ids=excl_list,
    )


@router.post("/emergency-fund-calc", response_model=EmergencyFundCalcResponse)
def post_emergency_fund_calc(req: EmergencyFundCalcRequest, db: Session = Depends(get_db)):
    """Calculates suggested emergency fund via POST payload."""
    return calculate_emergency_fund(
        db,
        months=req.months,
        lookback_months=req.lookback_months,
        excluded_category_ids=req.excluded_category_ids,
    )


@router.get("/cra-limits", response_model=CraSummaryResponse)
def get_cra_limits(
    year: int | None = Query(None, description="Tax year (defaults to current year)"),
    member_id: str | None = Query(None, description="Filter by household member ID"),
    db: Session = Depends(get_db),
):
    """Calculates TFSA and FHSA contribution room per household member."""
    return get_cra_contribution_summary(db, year=year, member_id=member_id)


@router.get("/{goal_id}", response_model=GoalResponse)
def get_goal(goal_id: str, db: Session = Depends(get_db)):
    goal = db.query(Goal).filter(Goal.id == goal_id).first()
    if not goal:
        raise HTTPException(status_code=404, detail="Goal not found")
    return _to_goal_response(goal, db)


@router.put("/{goal_id}", response_model=GoalResponse)
def update_goal(
    goal_id: str,
    goal_in: GoalUpdate,
    db: Session = Depends(get_db),
):
    goal = db.query(Goal).filter(Goal.id == goal_id).first()
    if not goal:
        raise HTTPException(status_code=404, detail="Goal not found")

    data = goal_in.model_dump(exclude_unset=True)
    _check_links(db, data, goal)
    if "target_amount" in data:
        data["target_amount_cents"] = to_cents(data.pop("target_amount"))
    if "current_amount" in data:
        cur = data.pop("current_amount")
        data["current_amount_cents"] = to_cents(cur) if cur is not None else None

    if "excluded_category_ids" in data:
        data["excluded_category_ids"] = join_category_ids(data["excluded_category_ids"])

    for key, val in data.items():
        setattr(goal, key, val)

    db.commit()
    db.refresh(goal)
    return _to_goal_response(goal, db)


@router.delete("/{goal_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_goal(goal_id: str, db: Session = Depends(get_db)):
    goal = db.query(Goal).filter(Goal.id == goal_id).first()
    if not goal:
        raise HTTPException(status_code=404, detail="Goal not found")

    db.delete(goal)
    db.commit()
    return None
