"""UI appearance preferences stored per user (GET/PUT /me/preferences)."""
from datetime import date, datetime, timezone
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_serializer, field_validator

from app.schemas.comparison import FamilyType, Region

NavTab = Literal[
    "dashboard", "accounts", "ledger", "budgeting", "goals",
    "reports", "loans", "investments", "ingestion", "rules",
]


class NumberFormatPreferences(BaseModel):
    model_config = ConfigDict(extra="forbid")

    preset: Literal["en-CA", "fr-CA", "accounting", "custom"]
    negative_style: Literal["minus", "parentheses"]
    # " " (NO-BREAK SPACE) is the fr-CA "space" separator; ASCII " " is refused.
    group_separator: Literal[",", ".", " ", "'", ""]
    decimal_separator: Literal[".", ","]
    symbol_position: Literal["before", "after"]
    symbol_space: bool


class AvatarPreferences(BaseModel):
    """The person's avatar: a chosen glyph, or a drawing made from a seed."""

    model_config = ConfigDict(extra="forbid")

    style: Literal["glyph", "cards", "guilloche", "candles"]
    # Glyph family: an icon name and an index into the theme's tints.
    glyph: Annotated[str, StringConstraints(pattern=r"^[A-Za-z]{1,32}$")] | None = None
    tint: Annotated[int, Field(ge=0, le=7)] | None = None
    # Drawn families: a rolled seed; absent means "from your email".
    seed: Annotated[str, StringConstraints(pattern=r"^[a-z0-9]{1,16}$")] | None = None


class ForecastPreferences(BaseModel):
    """What the person last chose on the cash flow forecast."""

    model_config = ConfigDict(extra="forbid")

    days: Literal[30, 60, 90] | None = None
    pay_cycle: Literal["BI_WEEKLY", "SEMI_MONTHLY", "MONTHLY", "NONE"] | None = None
    # Absent: use the estimate from past months.
    pay_amount: Annotated[float, Field(gt=0, le=10_000_000, allow_inf_nan=False)] | None = None
    # A payday to count the others from; it may be in the past.
    next_pay_date: date | None = None


class UiPreferences(BaseModel):
    """Every field is optional; an unset field means "use the app default"."""

    model_config = ConfigDict(extra="forbid")

    theme: Literal[
        "folio-emerald", "amoled", "bloomberg", "editorial", "rose-pine",
        "everforest", "solarized", "kanagawa", "catppuccin", "nord",
        "gruvbox", "tokyo-night", "dracula", "campbell", "high-contrast",
    ] | None = None
    color_mode: Literal["light", "dark", "system"] | None = None
    type_style: Literal["broadsheet", "friendly", "terminal"] | None = None
    number_format: NumberFormatPreferences | None = None
    sidebar_collapsed: bool | None = None
    # Accounts left out of the dashboard. Stored as exclusions so a new account
    # shows up until the user hides it.
    dashboard_hidden_account_ids: list[Annotated[str, StringConstraints(max_length=64)]] | None = Field(
        None, max_length=100
    )
    avatar: AvatarPreferences | None = None
    # Optional table columns and details the person has switched on, per table
    # (the "Show" chips). Absent: the table's defaults.
    table_columns: dict[
        Literal["ledger"],
        Annotated[
            list[Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_-]{0,31}$")]],
            Field(max_length=12),
        ],
    ] | None = None
    dashboard_accounts_view: Literal["chart", "list"] | None = None
    forecast: ForecastPreferences | None = None
    # About the person, for the dashboard's comparison with typical families.
    # Only they can read them. The postal code is its first three characters.
    birth_year: Annotated[int, Field(ge=1900, le=2100)] | None = None
    postal_prefix: Annotated[
        str, StringConstraints(pattern=r"^[ABCEGHJ-NPRSTVXY][0-9][ABCEGHJ-NPRSTV-Z]$")
    ] | None = None
    # Compare with this region instead of the postal code's province.
    comparison_region: Region | None = None
    family_type: FamilyType | None = None
    # They have a workplace pension whose value isn't in Folio.
    pension_not_counted: bool | None = None
    # Custom ordering of navigation tabs; top 5 appear in the mobile bottom bar.
    nav_order: list[NavTab] | None = Field(None, max_length=16)

    @field_validator("nav_order")
    @classmethod
    def _unique_nav_order(cls, value: list[NavTab] | None) -> list[NavTab] | None:
        if value is not None and len(value) != len(set(value)):
            raise ValueError("nav_order must not contain duplicates")
        return value


class PreferencesResponse(BaseModel):
    preferences: UiPreferences
    updated_at: datetime | None = None

    @field_validator("updated_at")
    @classmethod
    def _assume_utc(cls, value: datetime | None) -> datetime | None:
        # SQLite drops the offset; stored values are always UTC.
        if value is not None and value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value

    @field_serializer("preferences")
    def _omit_unset(self, value: UiPreferences) -> dict[str, Any]:
        # Unset fields are absent, but updated_at stays (null when never saved).
        return value.model_dump(mode="json", exclude_none=True)
