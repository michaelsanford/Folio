"""Published figures for typical Canadian families, shipped with Folio.

Nothing is fetched while the app runs: ``scripts/update_comparison_data.py``
rewrites ``data/statcan.json`` when Statistics Canada has newer figures.
"""
import json
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from app.schemas.comparison import AgeGroup, ComparisonSource, FamilyType, Region, RowKey

_DATA = Path(__file__).parent / "data" / "statcan.json"
_TABLE_URL = "https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid={}"


@dataclass(frozen=True)
class TypicalAmount:
    """The median among the families that have one, None when not published."""

    median: float | None
    holders_percentage: float | None
    less_reliable: bool


@lru_cache(maxsize=1)
def _data() -> dict:
    return json.loads(_DATA.read_text(encoding="utf-8"))


def survey_source() -> ComparisonSource:
    return ComparisonSource(
        name="Statistics Canada, Survey of Financial Security",
        period=_data()["survey"]["period"],
        url=_TABLE_URL.format("1110001601"),
    )


def typical_amounts(region: Region, age_group: AgeGroup, family_type: FamilyType) -> dict[RowKey, TypicalAmount]:
    group = _data()["survey"]["groups"][f"{region}/{age_group}/{family_type}"]
    return {key: TypicalAmount(*published) for key, published in group.items()}


def typical_debt_share(age_group: AgeGroup) -> tuple[float, ComparisonSource]:
    """What families in the age group owe as a percentage of what they own, Canada-wide."""
    published = _data()["debt_share"]
    source = ComparisonSource(
        name="Statistics Canada, Distributions of household economic accounts",
        period=published["period"],
        url=_TABLE_URL.format("3610066401"),
    )
    return published["values"][age_group], source


def typical_saving_rate() -> tuple[float, ComparisonSource]:
    """The household saving rate for all of Canada, seasonally adjusted."""
    published = _data()["saving_rate"]
    source = ComparisonSource(
        name="Statistics Canada, Current and capital accounts of households",
        period=published["period"],
        url=_TABLE_URL.format("3610011201"),
    )
    return published["value"], source
