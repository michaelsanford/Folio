"""Helpers shared by the CSV, OFX and PDF statement parsers."""
from __future__ import annotations

import calendar
import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from sqlalchemy.orm import Session

from app.schemas.ingestion import ParsedRowError, ParsedTransactionItem
from app.services.categorization.normalizer import normalize_payee
from app.services.categorization.transfer_matcher import PAYMENT_WORDS_RE
from app.services.ingestion.deduplication import generate_transaction_hash


class HashSequencer:
    """Assigns dedup fingerprints with an occurrence ordinal.

    Two genuinely separate purchases with the same date, amount and payee in
    one statement (two coffees, two transit fares) used to share one
    fingerprint, so the second was silently dropped as a duplicate. The first
    occurrence keeps the exact historical fingerprint -- so previously imported
    rows still de-duplicate -- and later ones get ``|1``, ``|2``, ...
    """

    def __init__(self) -> None:
        self._seen: dict[str, int] = {}

    def next_hash(self, scope: str, iso_date: str, amount: float, raw_payee: str) -> str:
        return self.next_entry(scope, iso_date, amount, raw_payee)[0]

    def next_entry(self, scope: str, iso_date: str, amount: float, raw_payee: str) -> tuple[str, int]:
        """The fingerprint and the ordinal it was made with."""
        base = generate_transaction_hash(scope, iso_date, amount, raw_payee)
        ordinal = self._seen.get(base, 0)
        self._seen[base] = ordinal + 1
        if ordinal == 0:
            return base, 0
        return generate_transaction_hash(scope, iso_date, amount, raw_payee, ordinal=ordinal), ordinal


def classify_preview_items(
    db: Session,
    items: list[ParsedTransactionItem],
    account_types: list[str | None],
) -> None:
    """Classify every preview row with one batched, side-effect-free pass.

    Replaces a per-row ``classify_transaction`` call, which re-loaded the rules,
    categories and history for every row and could commit Bedrock-learned rules
    from a mere preview. ``persist=False``: nothing is written.
    """
    if not items:
        return
    # Imported lazily: the engine imports app.api.rules, which must not load at
    # parser-import time.
    from app.services.categorization.engine import ClassificationEngine

    results = ClassificationEngine.classify_batch(
        db,
        [
            {
                "raw_payee": item.raw_payee,
                "amount": item.amount,
                "account_id": item.account_id,
                "account_type": acc_type,
                "notes": item.notes,
                "date": item.transaction_date,
            }
            for item, acc_type in zip(items, account_types)
        ],
        persist=False,
    )
    for item, res in zip(items, results):
        item.normalized_payee = res.normalized_payee or normalize_payee(item.raw_payee)
        if res.matched:
            item.suggested_category_id = res.category_id
            item.suggested_category_name = res.category_name
            item.suggested_category_color = res.category_color
            item.confidence_score = res.confidence
            item.classification_tier = res.tier.value
            item.classification_reason = res.reason
        else:
            item.confidence_score = 0.5


def row_error(row_number: int | None, field: str, value: object, message: str) -> ParsedRowError:
    return ParsedRowError(
        row_number=row_number,
        field=field,
        value=str(value)[:200] if value is not None else None,
        message=message,
    )


class StatementFormatError(ValueError):
    """The file cannot be read safely; the message is shown to the person importing it."""


@dataclass(frozen=True)
class PrintedAmount:
    """An amount as the statement prints it: its sign, and its CR/DR marker if any."""

    value: float
    marker: Literal["CR", "DR"] | None = None


_MINUS_SIGNS = str.maketrans(dict.fromkeys("\u2212\u2013\u2014\u2012\ufe63\uff0d", "-"))
_DATE_LIKE_RE = re.compile(r"^\d{1,4}[/\-.]\d{1,2}[/\-.]\d{1,4}$")
_MARKER_RE = re.compile(r"\s*(CR|DR|OD)\.?$", re.IGNORECASE)
_CURRENCY_RE = re.compile(r"CAD|USD|EUR|GBP|(?:CA|US|C|U)(?=\$)|[$\u20ac\u00a3\u00a5]", re.IGNORECASE)
_SPACES_RE = re.compile(r"[\s'\u2019]+")
# The largest amount a transaction can hold (integer cents, 32 bits).
_MAX_AMOUNT = Decimal(2**31 - 1) / 100


def _parse_number(text: str) -> Decimal | None:
    """An unsigned number in English or French notation, or None.

    The last separator is a decimal point unless it reads as a thousands
    separator, i.e. splits the number into proper groups of three:
    ``1,234`` is 1234, while ``0,125`` and ``1234.567`` have decimals.
    """
    text = text.strip()
    if _SPACES_RE.search(text):
        # A space only ever groups thousands: "1 234,56".
        whole, *rest = re.split(r"[.,](?=\d*$)", text)
        if not re.fullmatch(r"\d{1,3}(?:[\s'\u2019]\d{3})+", whole):
            return None
        text = ".".join([_SPACES_RE.sub("", whole), *rest])
        return Decimal(text.rstrip(".")) if re.fullmatch(r"\d+(?:\.\d*)?", text) else None
    if re.fullmatch(r"[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d{0,2}(?:\.\d{3})+", text):
        return Decimal(re.sub(r"[.,]", "", text))
    match = re.fullmatch(r"(\d*|\d{1,3}(?:,\d{2,3})+(?=\.)|\d{1,3}(?:\.\d{3})+(?=,))(?:[.,](\d*))?", text)
    if match is None or not any(ch.isdigit() for ch in text):
        return None
    return Decimal(f"{re.sub(r'[.,]', '', match.group(1)) or '0'}.{match.group(2) or '0'}")


def parse_printed_amount(raw: str | None) -> PrintedAmount | None:
    """Read an amount cell. Blank (or a lone dash) is zero; unreadable text is None.

    Negative amounts may be written with a leading or trailing minus (ASCII or
    Unicode), in parentheses, or with DR. CR is money in and DR money out,
    whatever the kind of account.
    """
    text = (raw or "").translate(_MINUS_SIGNS).strip()
    if not text.strip("- "):
        return PrintedAmount(0.0)
    if _DATE_LIKE_RE.match(text):
        return None

    marker = None
    if found := _MARKER_RE.search(text):
        marker = "CR" if found.group(1).upper() == "CR" else "DR"
        text = text[: found.start()]
    text = _CURRENCY_RE.sub("", text).strip()
    negative = False
    if text.startswith("(") and text.endswith(")"):
        negative = True
        text = text[1:-1].strip()
    if text.endswith("-"):
        negative = True
        text = text[:-1].strip()
    elif text[:1] in ("-", "+"):
        negative = negative or text[0] == "-"
        text = text[1:].strip()

    number = _parse_number(text)
    if number is None or number > _MAX_AMOUNT:
        return None
    value = float(number)
    if marker:
        return PrintedAmount(-value if marker == "DR" and value else value, marker)
    return PrintedAmount(-value if negative and value else value)


# Wording of a payment received on a card, and of charges that merely mention one.
_NOT_A_PAYMENT_RE = re.compile(r"\b(?:FEES?|INTEREST|LATE|PROTECTION|INSURANCE|REVERSAL|RETURNED|FRAIS|INT[ÉE]R[ÊE]TS?|ASSURANCE)\b", re.IGNORECASE)


def _is_card_payment(payee: str) -> bool:
    return bool(PAYMENT_WORDS_RE.search(payee)) and not _NOT_A_PAYMENT_RE.search(payee)


def resolve_printed_signs(
    rows: Sequence[tuple[PrintedAmount, str]],
    *,
    owes_money: bool,
    unsigned_is_outflow: bool,
) -> list[float]:
    """Turn ``(printed amount, payee)`` rows into signed cash flow (money out is negative).

    Statements do not agree on what a plain positive amount means. A card
    usually prints purchases as positive and payments as negative or CR; a
    chequing PDF may print no signs at all (``unsigned_is_outflow``). The
    convention is read off the statement as a whole, since one row cannot tell.
    An explicit CR or DR always stands.
    """
    plain = [(p.value, payee) for p, payee in rows if p.marker is None and p.value]
    has_cr = any(p.marker == "CR" for p, _ in rows)
    has_dr = any(p.marker == "DR" for p, _ in rows)
    positive = sum(1 for value, _ in plain if value > 0)
    negative = len(plain) - positive

    if owes_money:
        charges = [value for value, payee in plain if not _is_card_payment(payee)]
        payments = [value for value, payee in plain if _is_card_payment(payee)]
        up = sum(1 for value in charges if value > 0)
        down = len(charges) - up
        negative_payment = any(value < 0 for value in payments)
        if unsigned_is_outflow:
            charges_positive = up >= down
        else:
            charges_positive = (
                up > down and (negative_payment or has_cr or (up >= 3 and up > 2 * down))
            ) or (not charges and bool(payments) and all(value < 0 for value in payments))
        # With no minus or CR anywhere, a payment is only told by its wording.
        shows_credits = has_cr or negative > 0

        def sign(value: float, payee: str) -> float:
            if not charges_positive:
                return value
            return abs(value) if not shows_credits and _is_card_payment(payee) else -value
    else:
        # A few minus signs among many plain amounts are reversals, not a
        # signed statement.
        signed = has_dr or (negative > 0 and negative * 4 >= positive)
        outflow = not signed and (unsigned_is_outflow or (has_cr and not negative))

        def sign(value: float, payee: str) -> float:
            return -value if outflow else value

    return [p.value if p.marker or not p.value else sign(p.value, payee) for p, payee in rows]


_DAY_MONTH_RE = re.compile(r"^\s*(\d{1,2})[/\-.](\d{1,2})(?:[/\-.](?:\d{4}|\d{2}))?(?!\d|[/\-.]\d)")
# Two leap years, and two different days, to spot what a date string leaves out.
_DATE_DEFAULTS = (datetime(2000, 1, 1), datetime(2004, 2, 2))


def infer_day_first(raw_dates: Iterable[str]) -> bool:
    """Whether a file writes numeric dates day first (15/08).

    One row that is only valid one way (a number over 12) settles it for the
    whole file. With no such row, or with rows that disagree, dates are read
    month first.
    """
    day_first = month_first = False
    for raw in raw_dates:
        if match := _DAY_MONTH_RE.match(raw):
            first, second = int(match.group(1)), int(match.group(2))
            day_first = day_first or (12 < first <= 31 and 1 <= second <= 12)
            month_first = month_first or (12 < second <= 31 and 1 <= first <= 12)
    return day_first and not month_first


def infer_year(month: int, day: int, reference: date) -> date:
    """The most recent (month, day) on or before ``reference``.

    Statement lines usually omit the year. Anchoring on the statement's closing
    date handles December rows on a January statement; with no statement
    period, "nearest past date" beats silently assuming the current year (which
    produced future-dated rows for last December's purchases).
    """
    year = reference.year
    if (month, day) > (reference.month, reference.day):
        year -= 1
    # Feb 29 only exists in leap years: walk back to the nearest one.
    while month == 2 and day == 29 and not calendar.isleap(year):
        year -= 1
    return date(year, month, day)


def collect_full_dates(texts: Iterable[str], day_first: bool = False) -> list[date]:
    """Dates with an explicit year found in statement header text."""
    from dateutil import parser as date_parser

    found: list[date] = []
    patterns = (
        r"\b[A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}\b",          # January 31, 2026
        r"\b\d{1,2}\s+[A-Za-z]{3,9}\.?,?\s+\d{4}\b",          # 31 January 2026
        r"\b\d{4}[/\-.]\d{1,2}[/\-.]\d{1,2}\b",               # 2026-01-31
        r"\b\d{1,2}[/\-.]\d{1,2}[/\-.]\d{4}\b",               # 01/31/2026
    )
    for text in texts:
        for pattern in patterns:
            for match in re.finditer(pattern, text):
                try:
                    dt = date_parser.parse(
                        match.group(0), fuzzy=False,
                        dayfirst=day_first and _DAY_MONTH_RE.match(match.group(0)) is not None,
                    )
                except (ValueError, OverflowError):
                    continue
                if 1900 <= dt.year <= 2100:
                    found.append(dt.date())
    return found


def parse_statement_date(raw: str, reference: date, day_first: bool = False) -> datetime:
    """Parse a statement row date, inferring a missing year from ``reference``.

    ``day_first`` (see ``infer_day_first``) applies to numeric dates without a
    leading year only. Raises ``ValueError`` when the text is not a date, or
    names no particular day.
    """
    from dateutil import parser as date_parser

    # dateutil would also swap month and day in 2026-03-04 if asked for day first.
    day_first = day_first and _DAY_MONTH_RE.match(raw) is not None
    dt, other = (
        date_parser.parse(raw, default=default, dayfirst=day_first).replace(tzinfo=None)
        for default in _DATE_DEFAULTS
    )
    if (dt.month, dt.day) != (other.month, other.day):
        raise ValueError("incomplete date")
    if dt.year == other.year:
        if not 1900 <= dt.year <= 2100:
            raise ValueError(f"year {dt.year} out of range")
        return dt
    # The year came from the defaults: the text has none.
    inferred = infer_year(dt.month, dt.day, reference)
    return datetime(inferred.year, inferred.month, inferred.day, dt.hour, dt.minute, dt.second)
