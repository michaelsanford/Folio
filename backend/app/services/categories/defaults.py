"""The categories Folio starts a household with, and how to tell them apart."""
from __future__ import annotations

from app.models.category import Category, CategoryType

# Flat: categories have no subcategories. Each has one colour and one icon
# (core/category_style.py). Seeding matches on slug, so renaming a default here
# never renames a household's existing category.
_E, _I, _T = CategoryType.EXPENSE, CategoryType.INCOME, CategoryType.TRANSFER
DEFAULT_CATEGORIES = [
    # Income
    {"name": "Salary", "slug": "salary", "color": "green", "icon": "banknote", "type": _I},
    {"name": "Gov benefits", "slug": "government-benefits", "color": "teal", "icon": "landmark", "type": _I},
    {"name": "Other income", "slug": "other-income", "color": "green", "icon": "piggy-bank", "type": _I},
    # Housing and utilities
    {"name": "Mortgage", "slug": "mortgage-principal", "color": "indigo", "icon": "house", "type": _E},
    {"name": "Property tax", "slug": "escrow", "color": "indigo", "icon": "building-2", "type": _E},
    {"name": "Utilities", "slug": "utilities", "color": "sky", "icon": "zap", "type": _E},
    {"name": "Telecom", "slug": "telecom", "color": "cyan", "icon": "wifi", "type": _E},
    {"name": "Home maintenance", "slug": "home-maintenance", "color": "brown", "icon": "wrench", "type": _E, "is_rollover": True},
    {"name": "Home improvements", "slug": "home-improvements", "color": "brown", "icon": "house", "type": _E, "is_rollover": True},
    {"name": "Furniture", "slug": "furniture", "color": "brown", "icon": "sofa", "type": _E, "is_rollover": True},
    {"name": "Pool", "slug": "pool", "color": "sky", "icon": "droplet", "type": _E, "is_rollover": True},
    # Transportation
    {"name": "Vehicle loan", "slug": "vehicle-loan-principal", "color": "blue", "icon": "car", "type": _E},
    {"name": "Fuel", "slug": "fuel", "color": "blue", "icon": "fuel", "type": _E},
    {"name": "Transit", "slug": "transportation", "color": "blue", "icon": "bus", "type": _E},
    {"name": "Home & auto insurance", "slug": "auto-insurance", "color": "blue", "icon": "shield", "type": _E},
    {"name": "Auto maintenance", "slug": "auto-maintenance", "color": "blue", "icon": "wrench", "type": _E, "is_rollover": True},
    # Food
    {"name": "Groceries", "slug": "groceries", "color": "olive", "icon": "shopping-cart", "type": _E},
    {"name": "Dining", "slug": "restaurants", "color": "magenta", "icon": "utensils", "type": _E, "is_rollover": True},
    {"name": "Coffee", "slug": "coffee-shops", "color": "brown", "icon": "coffee", "type": _E},
    {"name": "Alcohol", "slug": "alcohol-bars", "color": "plum", "icon": "party-popper", "type": _E},
    # Personal and lifestyle
    {"name": "Shopping", "slug": "shopping", "color": "violet", "icon": "shopping-bag", "type": _E, "is_rollover": True},
    {"name": "Clothing", "slug": "clothing", "color": "magenta", "icon": "shirt", "type": _E, "is_rollover": True},
    {"name": "Electronics", "slug": "electronics", "color": "cyan", "icon": "smartphone", "type": _E, "is_rollover": True},
    {"name": "Software", "slug": "software", "color": "indigo", "icon": "smartphone", "type": _E},
    {"name": "Office supplies", "slug": "office-supplies", "color": "slate", "icon": "briefcase", "type": _E},
    {"name": "Subscriptions", "slug": "subscriptions", "color": "violet", "icon": "tv", "type": _E},
    {"name": "Gaming", "slug": "gaming", "color": "violet", "icon": "gamepad-2", "type": _E},
    {"name": "Health", "slug": "health-medical", "color": "teal", "icon": "heart-pulse", "type": _E},
    {"name": "Childcare", "slug": "childcare", "color": "sky", "icon": "baby", "type": _E, "is_rollover": True},
    {"name": "Education", "slug": "education", "color": "indigo", "icon": "graduation-cap", "type": _E},
    {"name": "Donation", "slug": "donation", "color": "plum", "icon": "hand-heart", "type": _E},
    {"name": "Travel", "slug": "travel", "color": "cyan", "icon": "plane", "type": _E, "is_rollover": True},
    {"name": "Bank fees", "slug": "bank-fees", "color": "slate", "icon": "receipt-text", "type": _E},
    # Transfers
    {"name": "Credit card payment", "slug": "cc-payment", "color": "slate", "icon": "credit-card", "type": _T},
    {"name": "Account transfer", "slug": "internal-transfer", "color": "slate", "icon": "repeat", "type": _T},
]

_SLUGS = frozenset(definition["slug"] for definition in DEFAULT_CATEGORIES)


def is_built_in(category: Category) -> bool:
    """Seeding matches on slug, so a deleted one of these may be added again."""
    return category.slug in _SLUGS
