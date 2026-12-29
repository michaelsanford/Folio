"""The total, date and taxes in a receipt's text (English and French, Canada).

Plain rules over the printed lines. A figure that is missing or in doubt is
left out: for money, a blank is better than a confident mistake.
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from datetime import date, timedelta

MAX_CENTS = 2**31 - 1

# "1 234,56", "1,234.56", "12.34"; not "9,975 %" or the middle of a longer number.
_AMOUNT = re.compile(r"(?<![\d.,-])([0-9]{1,3}(?:[ ,.][0-9]{3}){1,2}|[0-9]{1,6})\s?[.,]\s?([0-9]{2})(?![\d])(?!\s*%)(?![.,]\d)")
# 13 to 19 digits, however they are spaced: a card number, whole.
_CARD = re.compile(r"(?<![0-9])[0-9](?:[ -]?[0-9]){12,18}(?![0-9])")

_SUBTOTAL = re.compile(r"\bs\w{1,2}s?.?.?total|\btotal partiel")
_TOTAL = re.compile(r"\btotal\b|\bmontant (?:total|du)\b|\bamount due\b|\bbalance due\b")
# Totals of something else: savings, counts, taxes.
_NOT_TOTAL = re.compile(r"sav(?:ed|ings)|epargn|econom|rabais|discount|escompte|\bitems?\b|\barticles?\b|points|\btax(?:es)?\b")
_PAID = re.compile(r"\b(?:visa|mastercard|amex|interac|debit|credit|amount|montant|paye|paid|paiement|payment|comptant|cash)\b")
_FEDERAL = re.compile(r"\b(?:gst|tps)\b")
_HARMONIZED = re.compile(r"\b(?:hst|tvh)\b")
_QST = re.compile(r"\b(?:qst|tvq|tv0)\b")
_PST = re.compile(r"\b(?:pst|rst|tvp)\b")
_ANY_TAX = re.compile(r"\b(?:total )?tax(?:es)?\b")
_WORD = re.compile(r"[a-z]{3}")
_RATE_ONLY = re.compile(r"[0-9]{1,2}(?:[.,][0-9]{1,3})?\s*%")

_NOT_THE_DATE = re.compile(r"naiss|birth|livraison|deliver|expir|\bexp\b|echeance|\bdue\b|return by|retour")
_MONTHS = {
    name: number
    for number, names in enumerate(
        ("jan", "fev feb", "mar", "avr apr", "mai may", "juin jun", "juil jul", "aou aug", "sep", "oct", "nov", "dec"), 1
    )
    for name in names.split()
}
_YMD = re.compile(r"\b(20[0-9]{2})[-/.]([0-9]{1,2})[-/.]([0-9]{1,2})\b")
_XXY = re.compile(r"\b([0-9]{1,2})[-/.]([0-9]{1,2})[-/.](20[0-9]{2})\b")
_SHORT = re.compile(r"\b([0-9]{2})[-/]([0-9]{2})[-/]([0-9]{2})\b")
_DAY_MONTH = re.compile(r"\b([0-9]{1,2})(?:er)?\s+([a-z]{3,9})\.?,?\s+(20[0-9]{2})\b")
_MONTH_DAY = re.compile(r"\b([a-z]{3,9})\.?\s+([0-9]{1,2})(?:st|nd|rd|th)?,?\s+(20[0-9]{2})\b")

OLDEST = timedelta(days=366 * 10)
# How far a receipt's date may be from its transaction's to settle 03/04.
NEAR = timedelta(days=31)


@dataclass(frozen=True)
class ReceiptFields:
    total_cents: int | None = None
    date: date | None = None
    gst_cents: int | None = None
    hst_cents: int | None = None
    provincial_cents: int | None = None
    provincial_kind: str | None = None  # "QST" or "PST"
    # A single figure printed for several taxes ("GST/PST").
    tax_cents: int | None = None


def fold(text: str) -> str:
    """Lower case without accents: what searches and these rules compare."""
    decomposed = unicodedata.normalize("NFD", text.lower().replace("ø", "o").replace("œ", "oe").replace("æ", "ae"))
    return "".join(c for c in decomposed if not unicodedata.combining(c))


def without_card_numbers(text: str) -> str:
    return "\n".join(_CARD.sub("[number removed]", line) for line in text.split("\n"))


def _amounts(line: str) -> list[int]:
    found = []
    for whole, cents in _AMOUNT.findall(line):
        value = int(re.sub(r"[ ,.]", "", whole)) * 100 + int(cents)
        if value <= MAX_CENTS:
            found.append(value)
    return found


class _Lines:
    def __init__(self, text: str):
        self.lines = [fold(line).strip() for line in text.split("\n")]

    def alone(self, index: int) -> list[int]:
        """The amounts of a line that is only a figure: the label's other column."""
        if 0 <= index < len(self.lines) and not _WORD.search(self.lines[index]):
            return _amounts(self.lines[index])
        return []

    def beside(self, index: int) -> list[int]:
        """The amounts on a label's line, or below it when printed in columns,
        where the tax rate may come between."""
        if values := _amounts(self.lines[index]):
            return values
        below = index + 1
        if below < len(self.lines) and _RATE_ONLY.fullmatch(self.lines[below]):
            below += 1
        return self.alone(below)

    def first(self, wanted: re.Pattern, unless: re.Pattern | None = None) -> int | None:
        for i, line in enumerate(self.lines):
            if wanted.search(line) and not (unless and unless.search(line)):
                values = self.beside(i)
                if values:
                    return values[-1]
        return None


def _taxes(lines: _Lines) -> dict:
    federal = harmonized = provincial = combined = kind = None
    for i, line in enumerate(lines.lines):
        has_federal, has_harmonized = _FEDERAL.search(line), _HARMONIZED.search(line)
        qst, pst = _QST.search(line), _PST.search(line)
        if not (has_federal or has_harmonized or qst or pst):
            continue
        values = lines.beside(i)
        if not values:
            continue
        value = values[-1]
        if (has_federal or has_harmonized) and (qst or pst) or (has_federal and has_harmonized):
            combined = value if combined is None else combined
        elif has_federal:
            federal = value if federal is None else federal
        elif has_harmonized:
            harmonized = value if harmonized is None else harmonized
        elif provincial is None:
            provincial = value
            # Québec shops also print "TVP"; the rate tells them apart.
            kind = "QST" if qst or re.search(r"9[.,]97", " ".join(lines.lines[i : i + 2])) else "PST"
    if federal is None and harmonized is None and provincial is None and combined is None:
        combined = lines.first(_ANY_TAX, re.compile(r"total before|avant|hors"))
    return {
        "gst_cents": federal, "hst_cents": harmonized, "provincial_cents": provincial,
        "provincial_kind": kind, "tax_cents": combined,
    }


def _total(lines: _Lines, taxes: list[int]) -> int | None:
    subtotal = lines.first(_SUBTOTAL)
    paid = {
        v for i, line in enumerate(lines.lines) if _PAID.search(line) and not _TOTAL.search(line)
        for v in _amounts(line) or lines.alone(i + 1)
    }
    candidates: list[int] = []
    for i, line in enumerate(lines.lines):
        if _TOTAL.search(line) and not _SUBTOTAL.search(line) and not _NOT_TOTAL.search(line):
            # The figure can be printed just above or below its label.
            values = _amounts(line)[-1:] or sorted(lines.alone(i - 1) + lines.alone(i + 1))[-1:]
            candidates += [v for v in values if v]
    tax = sum(taxes)
    if subtotal is not None:
        exact = [v for v in {*candidates, *paid} if taxes and abs(subtotal + tax - v) <= 2]
        if exact:
            return exact[0]
        candidates = [v for v in candidates if v >= subtotal or not taxes]
    confirmed = [v for v in candidates if v in paid]
    if confirmed:
        return confirmed[-1]
    distinct = {v for v in candidates if v > tax}
    if len(distinct) == 1:
        return distinct.pop()
    if candidates:
        return None
    paid = {v for v in paid if v > max(tax, 0)}
    return paid.pop() if len(paid) == 1 else None


def _real(year: int, month: int, day: int) -> set[date]:
    try:
        return {date(year, month, day)}
    except ValueError:
        return set()


def _dates(line: str) -> set[date]:
    """Every date the first date-like text in the line could be."""
    if m := _YMD.search(line):
        y, a, b = map(int, m.groups())
        return _real(y, a, b)
    if m := _XXY.search(line):
        a, b, y = map(int, m.groups())
        return _real(y, b, a) | _real(y, a, b)
    if (m := _DAY_MONTH.search(line)) and (month := _month(m[2])):
        return _real(int(m[3]), month, int(m[1]))
    if (m := _MONTH_DAY.search(line)) and (month := _month(m[1])):
        return _real(int(m[3]), month, int(m[2]))
    if "date" in line and (m := _SHORT.search(line)):
        a, b, c = map(int, m.groups())
        return _real(2000 + a, b, c) | _real(2000 + c, b, a) | _real(2000 + c, a, b)
    return set()


def _wrong_year(found: date, near: date) -> bool:
    """The transaction's day, give or take, in another year: a blurred digit
    far more often than a receipt kept for exactly that long."""
    if abs(found - near) <= NEAR:
        return False
    return any(
        abs(same_day - near) <= NEAR
        for year in (near.year - 1, near.year, near.year + 1)
        for same_day in _real(year, found.month, min(found.day, 28))
    )


def _month(word: str) -> int | None:
    return next((n for name, n in _MONTHS.items() if word.startswith(name)), None)


def _date(lines: _Lines, near: date | None, today: date) -> date | None:
    usable = [line for line in lines.lines if not _NOT_THE_DATE.search(line)]
    for line in sorted(usable, key=lambda text: "date" not in text):
        options = {d for d in _dates(line) if today - OLDEST <= d <= today + timedelta(days=1)}
        if len(options) == 1:
            found = options.pop()
            return None if near is not None and _wrong_year(found, near) else found
        if options and near is not None:
            closest = min(options, key=lambda d: abs(d - near))
            if abs(closest - near) <= NEAR:
                return closest
    return None


def find_fields(text: str, *, near: date | None = None, today: date) -> ReceiptFields:
    """``near`` is the transaction's date: it settles a date like
    03/04/2026, and drops one that fits it in all but the year."""
    lines = _Lines(text)
    taxes = _taxes(lines)
    amounts = [v for k, v in taxes.items() if k.endswith("_cents") and v is not None]
    total = _total(lines, amounts)
    # No Canadian tax comes near a quarter of the total: something was misread.
    if total is not None and sum(amounts) * 4 > total:
        taxes = {}
    return ReceiptFields(total_cents=total, date=_date(lines, near, today), **taxes)
