"""The colours and icons a category can take, as the design system names them.

A category has exactly one colour (a ``cat-*`` token in every theme) and one
icon (a Lucide icon name). The frontend mirrors these lists in
``frontend/src/constants/categoryStyle.ts``.
"""
from typing import Literal, get_args

CategoryColor = Literal[
    "green", "teal", "cyan", "sky", "blue", "indigo",
    "violet", "plum", "magenta", "brown", "olive", "slate",
]

CategoryIcon = Literal[
    "shopping-cart", "shopping-bag", "utensils", "coffee", "car", "fuel",
    "bus", "train-front", "plane", "house", "sofa", "zap",
    "droplet", "flame", "wifi", "smartphone", "tv", "paw-print",
    "heart-pulse", "pill", "baby", "graduation-cap", "book-open", "dumbbell",
    "shirt", "scissors", "gift", "party-popper", "film", "music",
    "gamepad-2", "ticket", "wrench", "shield", "banknote", "briefcase",
    "hand-heart", "sprout", "repeat", "credit-card", "percent", "building-2",
    "landmark", "piggy-bank", "receipt-text", "trending-up",
]

CATEGORY_COLORS: tuple[str, ...] = get_args(CategoryColor)
CATEGORY_ICONS: tuple[str, ...] = get_args(CategoryIcon)

DEFAULT_COLOR: CategoryColor = "slate"
DEFAULT_ICON: CategoryIcon = "receipt-text"
