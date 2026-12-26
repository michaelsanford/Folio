"""How the household compares with typical Canadian families (GET /analytics/comparison)."""
from typing import Literal

from pydantic import BaseModel

AgeGroup = Literal["under_35", "35_44", "45_54", "55_64", "65_plus"]
FamilyType = Literal["family", "person"]
Region = Literal[
    "CA", "NL", "PE", "NS", "NB", "QC", "ON", "MB", "SK", "AB", "BC",
    "QUEBEC_CITY", "MONTREAL", "OTTAWA_GATINEAU", "TORONTO", "WINNIPEG", "CALGARY", "EDMONTON", "VANCOUVER",
]
RowKey = Literal["net_worth", "home", "mortgage", "rrsp", "tfsa", "cash"]


class ComparisonSource(BaseModel):
    name: str
    # When the figures are of: "2023", "Q3 2026".
    period: str
    url: str


class ComparisonRow(BaseModel):
    key: RowKey
    yours: float
    # Median among the families in the group that have one; None when not published.
    typical: float | None
    # Share of the group's families that have one, in percent.
    holders_percentage: float | None
    # The survey marks the median "use with caution".
    less_reliable: bool = False


class ComparisonMeasure(BaseModel):
    """A percentage of the household's next to a published one."""

    # None when there is not enough to work it out from.
    yours: float | None
    typical: float
    source: ComparisonSource


class ComparisonResponse(BaseModel):
    age_group: AgeGroup
    region: Region
    family_type: FamilyType
    source: ComparisonSource
    rows: list[ComparisonRow]
    # The same group's median net worth one age group older; None at 65 and over.
    next_age_group: AgeGroup | None
    next_typical_net_worth: float | None
    debt_share: ComparisonMeasure
    saving_rate: ComparisonMeasure
    # Complete months with records that the saving rate covers (up to 12).
    saving_rate_months: int
    # Months of average spending the household's cash covers.
    cash_months: float | None
    # Things the survey counts that the household seems to have but Folio doesn't hold.
    untracked: list[Literal["vehicle", "vehicle_loan"]] = []
    # True when some accounts are only visible to this person as totals: the
    # single rows (home, RRSP...) then leave them out, the overall ones don't.
    partial: bool = False
    unconverted_currencies: list[str] = []
