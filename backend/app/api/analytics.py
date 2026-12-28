from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.schemas.attention import AttentionResponse
from app.schemas.analytics import DashboardAnalyticsResponse
from app.schemas.comparison import AgeGroup, ComparisonResponse, FamilyType, Region
from app.schemas.report import ReportGroupBy, ReportResponse
from app.services.analytics.attention import get_attention
from app.services.analytics.engine import get_dashboard_analytics
from app.services.analytics.reports import get_report
from app.services.analytics.spending import Compare, Kind, NotFound
from app.services.comparison.engine import get_comparison

router = APIRouter(prefix="/analytics", tags=["Analytics"])


@router.get("/dashboard", response_model=DashboardAnalyticsResponse)
def get_dashboard(
    year: int | None = Query(None, ge=2000, le=2100, description="Target year; needs a month"),
    month: int | None = Query(None, ge=1, le=12, description="Target month (1-12), of this year without one"),
    exclude_account_id: list[str] = Query(
        default_factory=list, max_length=100, description="Accounts to leave out of every figure"
    ),
    db: Session = Depends(get_db),
):
    if year is not None and month is None:
        raise HTTPException(422, "Choose a month as well as a year.")
    return get_dashboard_analytics(db, year, month, exclude_account_ids=exclude_account_id)


@router.get("/attention", response_model=AttentionResponse)
def get_needs_attention(
    days: int = Query(60, ge=7, le=180, description="Forecast horizon in days"),
    pay_cycle: str = Query("BI_WEEKLY", pattern="^(BI_WEEKLY|SEMI_MONTHLY|MONTHLY|NONE)$"),
    pay_amount: float | None = Query(None, description="Optional manual pay amount override"),
    next_pay_date: date | None = Query(None, description="Next pay date (default upcoming Friday)"),
    db: Session = Depends(get_db),
):
    """What is worth a look. Takes the forecast's choices, so a shortfall agrees with it."""
    return get_attention(
        db, days=days, pay_cycle=pay_cycle, pay_amount=pay_amount, next_pay_date=next_pay_date
    )


@router.get("/report", response_model=ReportResponse)
def get_spending_report(
    start: date = Query(..., description="First day, YYYY-MM-DD"),
    end: date = Query(..., description="Last day, YYYY-MM-DD, included"),
    group_by: ReportGroupBy = "category",
    kind: Kind = "expense",
    compare: Compare | None = None,
    account_id: str | None = None,
    category_id: str | None = Query(None, description='A category id or "uncategorized"'),
    member_id: str | None = Query(None, description='A household member id or "unassigned"'),
    tag_id: str | None = None,
    db: Session = Depends(get_db),
):
    """Income or spending over a date range, over the accounts the person sees in detail."""
    try:
        return get_report(
            db,
            start,
            end,
            group_by,
            kind=kind,
            compare=compare,
            account_id=account_id,
            category_id=category_id,
            member_id=member_id,
            tag_id=tag_id,
        )
    except NotFound as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/comparison", response_model=ComparisonResponse)
def get_household_comparison(age_group: AgeGroup, region: Region, family_type: FamilyType, db: Session = Depends(get_db)):
    """The household next to typical Canadian families.

    Takes only the group to compare with. The birth year and postal code it
    comes from stay in the person's own preferences and are never sent here.
    """
    return get_comparison(db, age_group, region, family_type)
