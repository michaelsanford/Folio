from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.schemas.analytics import DashboardAnalyticsResponse
from app.schemas.comparison import AgeGroup, ComparisonResponse, FamilyType, Region
from app.services.analytics.engine import get_dashboard_analytics
from app.services.comparison.engine import get_comparison

router = APIRouter(prefix="/analytics", tags=["Analytics"])


@router.get("/dashboard", response_model=DashboardAnalyticsResponse)
def get_dashboard(
    year: int | None = Query(None, description="Target year"),
    month: int | None = Query(None, description="Target month (1-12)"),
    exclude_account_id: list[str] = Query(
        default_factory=list, max_length=100, description="Accounts to leave out of every figure"
    ),
    db: Session = Depends(get_db),
):
    return get_dashboard_analytics(db, year, month, exclude_account_ids=exclude_account_id)


@router.get("/comparison", response_model=ComparisonResponse)
def get_household_comparison(age_group: AgeGroup, region: Region, family_type: FamilyType, db: Session = Depends(get_db)):
    """The household next to typical Canadian families.

    Takes only the group to compare with. The birth year and postal code it
    comes from stay in the person's own preferences and are never sent here.
    """
    return get_comparison(db, age_group, region, family_type)
