"""Single initial-load payload for the SPA.

The frontend used to fan out four requests on load (accounts, categories,
dashboard analytics, household members). On Lambda each one paid its own
invocation, auth check and S3 freshness HEAD. This returns the same four
datasets, produced by the same route functions, in one response.

Response shape::

    {
      "accounts":          [AccountResponse, ...],          # == GET /api/accounts
      "categories":        [CategoryResponse, ...],         # == GET /api/categories
      "analytics":         DashboardAnalyticsResponse,      # == GET /api/analytics/dashboard
      "household_members": [HouseholdMemberResponse, ...],  # == GET /api/household/members
      "limits":            {"max_upload_mb": int, "reads_photos": bool},
      "me":                MeResponse,                      # == GET /api/people/me
      "people":            [PersonSummary, ...],            # names for created_by / updated_by
      "closed_through_year": int | None,                    # transactions up to Dec 31 are locked
      "preferences":       PreferencesResponse,             # == GET /api/me/preferences
      "mcp_enabled":       bool,
      "fx_rates":          {"CAD": 1.0, "USD": float, ...}, # household currency per unit; no entry = no rate yet
      "demo_data_available": bool                           # the caller may load the demo data
    }

Preferences ride along so start-up is one request: a second request at the
same moment can start a second server on a cold start, which costs seconds.
"""
from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.api.accounts import list_accounts
from app.api.categories import list_categories
from app.api.household import list_household_members
from app.api.people import me_response, people_summaries
from app.api.preferences import preferences_for
from app.core.actor import Actor, authorize
from app.core.config import settings
from app.core.period_lock import closed_through_year
from app.core.database import get_db
from app.core.visibility import totals_scope
from app.schemas.account import AccountResponse
from app.schemas.analytics import DashboardAnalyticsResponse
from app.schemas.category import CategoryResponse
from app.schemas.household import HouseholdMemberResponse
from app.schemas.people import MeResponse, PersonSummary
from app.schemas.preferences import PreferencesResponse
from app.services.analytics.engine import get_dashboard_analytics
from app.services.fx import load_rates

router = APIRouter(tags=["Bootstrap"])


class BootstrapLimits(BaseModel):
    max_upload_mb: int
    reads_photos: bool = False  # receipts that are pictures can be made searchable


class BootstrapResponse(BaseModel):
    accounts: list[AccountResponse]
    categories: list[CategoryResponse]
    analytics: DashboardAnalyticsResponse
    household_members: list[HouseholdMemberResponse]
    limits: BootstrapLimits
    me: MeResponse
    people: list[PersonSummary]
    closed_through_year: int | None = None
    preferences: PreferencesResponse
    mcp_enabled: bool = True
    fx_rates: dict[str, float] = {}
    demo_data_available: bool = False


@router.get("/bootstrap", response_model=BootstrapResponse)
def get_bootstrap(
    exclude_account_id: list[str] = Query(
        default_factory=list, max_length=100, description="Accounts the dashboard leaves out"
    ),
    db: Session = Depends(get_db),
    actor: Actor = Depends(authorize),
):
    # Arguments are passed explicitly: called directly, a parameter whose
    # default is a FastAPI Query(...) marker would receive the marker itself.
    # Same as GET /analytics/dashboard with no year/month (current month): sums
    # only, so accounts others share as "totals only" count too. The rest of
    # this response names accounts and stays in the detail scope.
    with totals_scope():
        analytics = get_dashboard_analytics(db, None, None, exclude_account_ids=exclude_account_id)
    # A plain dict: FastAPI validates it against BootstrapResponse with
    # from_attributes, exactly as each individual route serializes ORM rows.
    return {
        "accounts": list_accounts(is_active=None, account_type=None, owner_member_id=None, db=db),
        "categories": list_categories(db=db),
        "analytics": analytics,
        "household_members": list_household_members(db=db),
        "limits": {"max_upload_mb": settings.MAX_UPLOAD_MB, "reads_photos": settings.FOLIO_RECEIPT_READING},
        "me": me_response(actor),
        "people": people_summaries(db),
        "closed_through_year": closed_through_year(db),
        "preferences": preferences_for(db, actor.user_key),
        "mcp_enabled": settings.FOLIO_MCP_ENABLED,
        "fx_rates": {settings.DEFAULT_CURRENCY.upper(): 1.0, **load_rates(db)},
        # The same two conditions as POST /maintenance/seed-demo-data.
        "demo_data_available": actor.is_owner and not settings.is_production,
    }
