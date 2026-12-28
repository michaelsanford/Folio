"""The categories Folio starts a household with, and how to tell them apart."""
from __future__ import annotations

from app.models.category import Category, CategoryType

# Flat: categories have no subcategories. Each has one colour and one icon
# (core/category_style.py). Seeding matches on slug, so renaming a default here
# never renames a household's existing category.
_E, _I, _T = CategoryType.EXPENSE, CategoryType.INCOME, CategoryType.TRANSFER
DEFAULT_CATEGORIES = [
    # Income
    {"name": "Salary and paycheques", "slug": "salary", "color": "green", "icon": "banknote", "type": _I},
    {"name": "Investment dividends", "slug": "investments", "color": "green", "icon": "trending-up", "type": _I},
    {"name": "Government benefits (CRA, CCB, CPP)", "slug": "government-benefits", "color": "teal", "icon": "landmark", "type": _I},
    {"name": "Other income", "slug": "other-income", "color": "green", "icon": "piggy-bank", "type": _I},
    # Housing and utilities
    {"name": "Mortgage principal", "slug": "mortgage-principal", "color": "indigo", "icon": "house", "type": _E},
    {"name": "Mortgage interest", "slug": "mortgage-interest", "color": "indigo", "icon": "percent", "type": _E},
    {"name": "Property tax and insurance", "slug": "escrow", "color": "indigo", "icon": "building-2", "type": _E},
    {"name": "Utilities", "slug": "utilities", "color": "sky", "icon": "zap", "type": _E},
    {"name": "Internet and mobile phone", "slug": "telecom", "color": "cyan", "icon": "wifi", "type": _E},
    {"name": "Home maintenance and repairs", "slug": "home-maintenance", "color": "brown", "icon": "wrench", "type": _E, "is_rollover": True},
    # Transportation
    {"name": "Vehicle loan principal", "slug": "vehicle-loan-principal", "color": "blue", "icon": "car", "type": _E},
    {"name": "Vehicle loan interest", "slug": "vehicle-loan-interest", "color": "blue", "icon": "percent", "type": _E},
    {"name": "Gas and fuel", "slug": "fuel", "color": "blue", "icon": "fuel", "type": _E},
    {"name": "Transit, tolls and rideshare", "slug": "transportation", "color": "blue", "icon": "bus", "type": _E},
    {"name": "Auto insurance", "slug": "auto-insurance", "color": "blue", "icon": "shield", "type": _E},
    {"name": "Auto maintenance and service", "slug": "auto-maintenance", "color": "blue", "icon": "wrench", "type": _E, "is_rollover": True},
    # Food and dining
    {"name": "Groceries", "slug": "groceries", "color": "olive", "icon": "shopping-cart", "type": _E},
    {"name": "Restaurants and takeout", "slug": "restaurants", "color": "magenta", "icon": "utensils", "type": _E, "is_rollover": True},
    {"name": "Coffee shops", "slug": "coffee-shops", "color": "brown", "icon": "coffee", "type": _E},
    {"name": "Fast food", "slug": "fast-food", "color": "magenta", "icon": "utensils", "type": _E},
    {"name": "Beer, wine and liquor", "slug": "alcohol-bars", "color": "plum", "icon": "party-popper", "type": _E},
    # Personal and lifestyle
    {"name": "Shopping", "slug": "shopping", "color": "violet", "icon": "shopping-bag", "type": _E, "is_rollover": True},
    {"name": "Subscriptions and streaming", "slug": "subscriptions", "color": "violet", "icon": "tv", "type": _E},
    {"name": "Health and medical", "slug": "health-medical", "color": "teal", "icon": "heart-pulse", "type": _E},
    {"name": "Childcare and daycare", "slug": "childcare", "color": "sky", "icon": "baby", "type": _E, "is_rollover": True},
    {"name": "Education and tuition", "slug": "education", "color": "indigo", "icon": "graduation-cap", "type": _E},
    {"name": "Pets and vet", "slug": "pets", "color": "brown", "icon": "paw-print", "type": _E, "is_rollover": True},
    {"name": "Travel and vacation", "slug": "travel", "color": "cyan", "icon": "plane", "type": _E, "is_rollover": True},
    {"name": "Bank fees and charges", "slug": "bank-fees", "color": "slate", "icon": "receipt-text", "type": _E},
    # Transfers
    {"name": "Credit card payment", "slug": "cc-payment", "color": "slate", "icon": "credit-card", "type": _T},
    {"name": "Account transfer", "slug": "internal-transfer", "color": "slate", "icon": "repeat", "type": _T},
]

_SLUGS = frozenset(definition["slug"] for definition in DEFAULT_CATEGORIES)


def is_built_in(category: Category) -> bool:
    """Seeding matches on slug, so a deleted one of these may be added again."""
    return category.slug in _SLUGS
