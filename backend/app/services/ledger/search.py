"""Reading the ledger's search box."""
from __future__ import annotations

import re

# The amount columns are 32-bit integers of cents.
MAX_CENTS = 2**31 - 1

# Optional sign and "$" either side of digits and separators.
_SHAPE = re.compile(r"[-+\u2212]?\s*\$?\s*[-+\u2212]?\s*([0-9.,'\u2019\s]+?)\s*\$?")
_GROUPED = re.compile(r"[1-9][0-9]{0,2}([ .,])[0-9]{3}(?:\1[0-9]{3})*")


def parse_amount_search(text: str) -> int | None:
    """The size in cents of an amount someone typed, or None if it isn't one.

    The sign is dropped: a search finds money in and out alike. The last point
    or comma is the decimal when one or two digits follow it; with three it
    groups thousands ("1,234" is 1234.00, "12,34" is 12.34).
    """
    # The length limit keeps a pasted wall of digits away from int().
    match = _SHAPE.fullmatch(text.strip()) if len(text) <= 32 else None
    if not match:
        return None
    # Any space or apostrophe groups thousands.
    body = re.sub(r"[\s'\u2019]", " ", match.group(1))

    whole, fraction = body, ""
    decimal = re.fullmatch(r"(.*)([.,])([0-9]{1,2})", body)
    if decimal:
        whole, separator, fraction = decimal.groups()
        if separator in whole:
            return None
    if not (whole.isdigit() or _GROUPED.fullmatch(whole) or (not whole and fraction)):
        return None

    cents = int(re.sub(r"[^0-9]", "", whole) or 0) * 100 + int(fraction.ljust(2, "0") or 0)
    return cents if cents <= MAX_CENTS else None


def like_pattern(text: str) -> str:
    """A "contains" pattern for LIKE ... ESCAPE '\\' that takes the text literally."""
    escaped = text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"
