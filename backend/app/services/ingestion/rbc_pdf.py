"""Coordinate-based parser for Royal Bank of Canada (RBC) PDF statements.

RBC statement PDFs contain no embedded table gridlines, so ``pdfplumber``'s
``extract_tables()`` returns zero tables and default ``extract_text()`` glues
columns and sidebars together. This module extracts words with explicit
tolerances, strips rotated margin barcodes, and parses RBC's three statement
layouts using per-page column coordinates:

1. Personal Banking / Personal Savings (Chequing, eSavings/HISA, Leo's Young Savers)
2. Credit Cards (Visa, MasterCard) — cropped to the left transaction column
3. Royal Credit Line (LOC) — memo Interest/Fees/Insurance column skipped
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date
from typing import TYPE_CHECKING

from app.models.account import AccountType

if TYPE_CHECKING:
    from pdfplumber.pdf import PDF

# Pages read from one statement (matches pdf_parser.MAX_PDF_PAGES).
MAX_PDF_PAGES = 200

_AMT_RE = re.compile(r"^-?\$?[\d,]+\.\d{2}$")
_DAY_MON_RE = re.compile(
    r"^(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$",
    re.IGNORECASE,
)
_MON_DAY_RE = re.compile(
    r"^(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\s+(\d{1,2})$",
    re.IGNORECASE,
)
_FROM_TO_DATE_RE = re.compile(
    r"From\s+[A-Za-z]+\s+\d{1,2},?\s+\d{4}\s+to\s+([A-Za-z]+\s+\d{1,2},?\s+\d{4})",
    re.IGNORECASE,
)
_STATEMENT_FROM_TO_RE = re.compile(
    r"STATEMENT\s+FROM\s+.+?\s+TO\s+([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})",
    re.IGNORECASE,
)
_STATEMENT_DATE_RE = re.compile(
    r"Statement\s+date:\s*([A-Za-z]+\s+\d{1,2},?\s+\d{4})",
    re.IGNORECASE,
)
_DEPOSIT_ACCOUNT_NUM_RE = re.compile(
    r"Your\s+account\s+number:[ \t]*([0-9*\-]+)",
    re.IGNORECASE,
)
_LOAN_ACCOUNT_NUM_RE = re.compile(
    r"(?:Your\s+loan\s+account\s+number|Loan\s+Number):[ \t]*([0-9\-]+)",
    re.IGNORECASE,
)
_MASKED_CARD_RE = re.compile(
    r"\b\d{4}\s*\d{0,2}\*{2,}\s*\*{2,}\s*(\d{4})\b"
)
_PAGE_OF_RE = re.compile(r"^\d+\s+of\s+\d+$", re.IGNORECASE)
_REF_NUMBER_RE = re.compile(r"^\d{15,}$")
_FOREIGN_CURRENCY_RE = re.compile(r"^Foreign\s*Currency\b", re.IGNORECASE)
_CREDIT_CARD_LEFT_X1 = 375.0


@dataclass(frozen=True)
class RbcParsedRow:
    date_raw: str
    raw_payee: str
    amount: float
    notes: str | None = None


@dataclass
class RbcPdfExtract:
    rows: list[RbcParsedRow] = field(default_factory=list)
    reference_date: date | None = None
    account_number_last4: str | None = None
    raw_account_type: str = "RBC Account"
    account_type: AccountType = AccountType.CHECKING
    canonical_type_key: str = "checking"
    currency: str = "CAD"


def _parse_money(raw: str) -> float:
    cleaned = raw.replace("$", "").replace(",", "").replace(" ", "").strip()
    if cleaned.startswith("(") and cleaned.endswith(")"):
        return -float(cleaned[1:-1])
    return float(cleaned)


def _last4(raw: str | None) -> str | None:
    if not raw:
        return None
    digits = re.sub(r"\D", "", raw)
    return digits[-4:] if len(digits) >= 4 else None


def _parse_header_date(raw: str) -> date | None:
    from dateutil import parser as date_parser

    try:
        dt = date_parser.parse(raw.strip(), fuzzy=False)
        if 1900 <= dt.year <= 2100:
            return dt.date()
    except (ValueError, OverflowError):
        return None
    return None


def _words_to_lines(words: list[dict], y_tol: float = 2.5) -> list[list[dict]]:
    """Cluster pdfplumber words into horizontal lines sorted left-to-right."""
    upright = [w for w in words if w.get("upright", True)]
    lines: list[list[dict]] = []
    for w in sorted(upright, key=lambda item: (round(item["top"], 1), item["x0"])):
        if lines and abs(w["top"] - lines[-1][0]["top"]) <= y_tol:
            lines[-1].append(w)
        else:
            lines.append([w])
    for line in lines:
        line.sort(key=lambda item: item["x0"])
    return lines


def _extract_page_lines(page, *, max_x1: float | None = None) -> list[list[dict]]:
    words = page.extract_words(
        x_tolerance=1.5,
        y_tolerance=2,
        extra_attrs=["upright"],
    )
    if max_x1 is not None:
        words = [w for w in words if w["x1"] < max_x1]
    return _words_to_lines(words)


def _detect_deposit_account_type(p1_text: str) -> tuple[str, AccountType, str]:
    """Return ``(raw_account_type, AccountType, canonical_type_key)``."""
    lower = p1_text.lower()
    if "high interest" in lower or "esavings" in lower:
        return ("RBC High Interest eSavings", AccountType.HISA, "hisa")
    if "young savers" in lower:
        return ("RBC Leo's Young Savers", AccountType.SAVINGS, "savings")
    if "personal savings" in lower:
        return ("Savings", AccountType.SAVINGS, "savings")
    return ("Chequing", AccountType.CHECKING, "checking")


def _parse_deposit_statement(pdf: PDF, p1_text: str) -> RbcPdfExtract:
    period_match = _FROM_TO_DATE_RE.search(p1_text)
    ref_date = _parse_header_date(period_match.group(1)) if period_match else None

    acct_match = _DEPOSIT_ACCOUNT_NUM_RE.search(p1_text)
    last4 = _last4(acct_match.group(1)) if acct_match else None
    raw_type, acc_type, canonical_key = _detect_deposit_account_type(p1_text)

    rows: list[RbcParsedRow] = []
    current_date: str | None = None
    pending_desc: list[str] = []

    for page in pdf.pages[:MAX_PDF_PAGES]:
        lines = _extract_page_lines(page)
        in_table = False
        desc_x0 = wd_x0 = dep_x0 = bal_x0 = None

        for line in lines:
            txt = " ".join(w["text"] for w in line)
            lower = txt.lower()

            if (
                "date" in lower
                and "description" in lower
                and "withdrawals" in lower
                and "deposits" in lower
            ):
                in_table = True
                desc_x0 = wd_x0 = dep_x0 = bal_x0 = None
                for w in line:
                    t = w["text"].lower()
                    if t.startswith("description"):
                        desc_x0 = w["x0"]
                    elif t.startswith("withdrawal"):
                        wd_x0 = w["x0"]
                    elif t.startswith("deposit"):
                        dep_x0 = w["x0"]
                    elif t.startswith("balance"):
                        bal_x0 = w["x0"]
                if None in (desc_x0, wd_x0, dep_x0, bal_x0):
                    in_table = False
                continue

            if not in_table or None in (desc_x0, wd_x0, dep_x0, bal_x0):
                continue

            if (
                lower.startswith("closing balance")
                or lower.startswith("important information")
                or lower.startswith("please check this account")
                or "no activity for this period" in lower
            ):
                in_table = False
                pending_desc = []
                continue

            if _PAGE_OF_RE.match(txt.strip()):
                in_table = False
                continue

            if lower.startswith("opening balance"):
                continue

            date_parts: list[str] = []
            desc_parts: list[str] = []
            wd_parts: list[str] = []
            dep_parts: list[str] = []

            for w in line:
                x = w["x0"]
                if x < desc_x0 - 5:
                    date_parts.append(w["text"])
                elif x < wd_x0 - 15:
                    desc_parts.append(w["text"])
                elif x < dep_x0 - 15:
                    wd_parts.append(w["text"])
                elif x < bal_x0 - 20:
                    dep_parts.append(w["text"])

            d_str = " ".join(date_parts).strip()
            if _DAY_MON_RE.match(d_str):
                current_date = d_str

            desc_str = " ".join(desc_parts).strip()
            wd_str = "".join(wd_parts).strip()
            dep_str = "".join(dep_parts).strip()

            amt: float | None = None
            if wd_str and _AMT_RE.match(wd_str):
                amt = -abs(_parse_money(wd_str))
            elif dep_str and _AMT_RE.match(dep_str):
                amt = abs(_parse_money(dep_str))

            if amt is not None:
                if current_date is None:
                    pending_desc = []
                    continue
                if pending_desc:
                    raw_payee = pending_desc[0]
                    extra = pending_desc[1:] + ([desc_str] if desc_str else [])
                    notes = " ".join(extra).strip() or None
                else:
                    raw_payee = desc_str
                    notes = None
                pending_desc = []
                if raw_payee:
                    rows.append(RbcParsedRow(current_date, raw_payee, amt, notes))
            elif desc_str:
                pending_desc.append(desc_str)

    return RbcPdfExtract(
        rows=rows,
        reference_date=ref_date,
        account_number_last4=last4,
        raw_account_type=raw_type,
        account_type=acc_type,
        canonical_type_key=canonical_key,
    )


def _parse_credit_card_statement(pdf: PDF, p1_left: str) -> RbcPdfExtract:
    period_match = _STATEMENT_FROM_TO_RE.search(p1_left)
    ref_date = _parse_header_date(period_match.group(1)) if period_match else None

    card_match = _MASKED_CARD_RE.search(p1_left)
    last4 = card_match.group(1) if card_match else None

    is_mastercard = "mastercard" in p1_left.lower()
    raw_type = "MasterCard" if is_mastercard else "Visa"
    canonical_key = raw_type.lower()

    rows: list[RbcParsedRow] = []

    for page in pdf.pages[:MAX_PDF_PAGES]:
        lines = _extract_page_lines(page, max_x1=_CREDIT_CARD_LEFT_X1)
        in_table = False

        for line in lines:
            txt = " ".join(w["text"] for w in line)
            upper = txt.upper()

            if "ACTIVITY" in upper and "DESCRIPTION" in upper and "AMOUNT" in upper:
                in_table = True
                continue

            if not in_table:
                continue

            if (
                upper.startswith("TOTAL ACCOUNT BALANCE")
                or upper.startswith("NEW BALANCE")
                or upper.startswith("TIME TO PAY")
                or upper.startswith("INSTALLMENT PLAN SUMMARY")
            ):
                in_table = False
                continue

            if (
                upper.startswith("SUBTOTAL OF MONTHLY ACTIVITY")
                or upper.startswith("CALCULATING YOUR BALANCE")
            ):
                continue

            tdate = " ".join(w["text"] for w in line if w["x0"] < 90).strip()
            pdate = " ".join(w["text"] for w in line if 90 <= w["x0"] < 126).strip()
            amt_tokens = [
                w["text"]
                for w in line
                if w["x0"] >= 295 and _AMT_RE.match(w["text"])
            ]

            if _MON_DAY_RE.match(tdate) and _MON_DAY_RE.match(pdate) and amt_tokens:
                # Statement positive = purchase/interest/fee (outflow -> negative in Folio);
                # statement negative = payment/refund (inflow -> positive in Folio).
                amt = -_parse_money(amt_tokens[-1])
                desc = " ".join(w["text"] for w in line if 125 <= w["x0"] < 295).strip()
                desc = desc.lstrip("^").strip()
                if desc:
                    rows.append(RbcParsedRow(tdate, desc, amt, None))
                continue

            # Ignore 23-digit card reference numbers; attach FX details as notes.
            stripped = txt.strip()
            if not stripped or _REF_NUMBER_RE.match(stripped):
                continue
            if rows and _FOREIGN_CURRENCY_RE.match(stripped):
                prev = rows[-1]
                note = f"{prev.notes} · {stripped}" if prev.notes else stripped
                rows[-1] = RbcParsedRow(prev.date_raw, prev.raw_payee, prev.amount, note)

    return RbcPdfExtract(
        rows=rows,
        reference_date=ref_date,
        account_number_last4=last4,
        raw_account_type=raw_type,
        account_type=AccountType.CREDIT_CARD,
        canonical_type_key=canonical_key,
    )


def _parse_credit_line_statement(pdf: PDF, p1_text: str) -> RbcPdfExtract:
    acct_match = _LOAN_ACCOUNT_NUM_RE.search(p1_text)
    last4 = _last4(acct_match.group(1)) if acct_match else None

    period_match = _FROM_TO_DATE_RE.search(p1_text)
    if period_match:
        ref_date = _parse_header_date(period_match.group(1))
    else:
        stmt_match = _STATEMENT_DATE_RE.search(p1_text)
        ref_date = _parse_header_date(stmt_match.group(1)) if stmt_match else None

    if "annual royal credit line" in p1_text.lower():
        return RbcPdfExtract(
            rows=[],
            reference_date=ref_date,
            account_number_last4=last4,
            raw_account_type="Royal Credit Line",
            account_type=AccountType.LINE_OF_CREDIT,
            canonical_type_key="royal credit line",
        )

    rows: list[RbcParsedRow] = []

    for page in pdf.pages[:MAX_PDF_PAGES]:
        lines = _extract_page_lines(page)
        in_table = False
        desc_x0 = int_x0 = wd_x0 = pay_x0 = bal_x0 = None
        pending: tuple[str, str] | None = None

        for line in lines:
            txt = " ".join(w["text"] for w in line)
            lower = txt.lower()

            if (
                "date" in lower
                and "description" in lower
                and "withdrawals" in lower
                and "payments" in lower
            ):
                in_table = True
                desc_x0 = int_x0 = wd_x0 = pay_x0 = bal_x0 = None
                for w in line:
                    t = w["text"].lower()
                    if t.startswith("description"):
                        desc_x0 = w["x0"]
                    elif t.startswith("interest/fees"):
                        int_x0 = w["x0"]
                    elif t.startswith("withdrawal"):
                        wd_x0 = w["x0"]
                    elif t.startswith("payment"):
                        pay_x0 = w["x0"]
                    elif t.startswith("balance"):
                        bal_x0 = w["x0"]
                if None in (desc_x0, int_x0, wd_x0, pay_x0, bal_x0):
                    in_table = False
                continue

            if not in_table or None in (desc_x0, int_x0, wd_x0, pay_x0, bal_x0):
                continue

            if (
                "please retain" in lower
                or "your loanprotector" in lower
                or "rate history" in lower
                or _PAGE_OF_RE.match(txt.strip())
            ):
                in_table = False
                pending = None
                continue

            d_str = " ".join(w["text"] for w in line if w["x0"] < desc_x0 - 5).strip()
            desc_str = " ".join(
                w["text"] for w in line if desc_x0 - 5 <= w["x0"] < int_x0 - 5
            ).strip()
            int_str = "".join(
                w["text"] for w in line if int_x0 - 5 <= w["x0"] < wd_x0 - 10
            ).strip()
            wd_str = "".join(
                w["text"] for w in line if wd_x0 - 10 <= w["x0"] < pay_x0 - 10
            ).strip()
            pay_str = "".join(
                w["text"] for w in line if pay_x0 - 10 <= w["x0"] < bal_x0 - 10
            ).strip()

            if _DAY_MON_RE.match(d_str):
                if wd_str and _AMT_RE.match(wd_str):
                    rows.append(RbcParsedRow(d_str, desc_str, -abs(_parse_money(wd_str))))
                    pending = None
                elif pay_str and _AMT_RE.match(pay_str):
                    rows.append(RbcParsedRow(d_str, desc_str, abs(_parse_money(pay_str))))
                    pending = None
                elif int_str and _AMT_RE.match(int_str):
                    # Interest/Fees/Insurance column is auto-debited directly from the
                    # designated chequing account and does not change the LOC principal.
                    pending = None
                else:
                    pending = (d_str, desc_str)
            elif pending and pay_str and _AMT_RE.match(pay_str):
                rows.append(
                    RbcParsedRow(
                        pending[0],
                        pending[1],
                        abs(_parse_money(pay_str)),
                        desc_str or None,
                    )
                )
                pending = None
            elif pending and wd_str and _AMT_RE.match(wd_str):
                rows.append(
                    RbcParsedRow(
                        pending[0],
                        pending[1],
                        -abs(_parse_money(wd_str)),
                        desc_str or None,
                    )
                )
                pending = None

    return RbcPdfExtract(
        rows=rows,
        reference_date=ref_date,
        account_number_last4=last4,
        raw_account_type="Royal Credit Line",
        account_type=AccountType.LINE_OF_CREDIT,
        canonical_type_key="royal credit line",
    )


def _extract_text(page) -> str:
    try:
        return page.extract_text(x_tolerance=1.5) or ""
    except TypeError:
        return page.extract_text() or ""


def try_parse_rbc_pdf(pdf: PDF, filename: str) -> RbcPdfExtract | None:
    """Parse an RBC statement PDF using coordinate extraction, or return ``None``.

    Returns ``None`` for non-RBC PDFs so callers fall back to the generic parser.
    """
    if not pdf.pages:
        return None

    p1 = pdf.pages[0]
    p1_text = _extract_text(p1)
    p1_lower = p1_text.lower()

    is_rbc = any(
        token in p1_lower
        for token in (
            "royal bank of canada",
            "rbc royal bank",
            "your rbc personal banking",
            "your rbc personal savings",
            "royal credit line",
            "rbc®",
            "rbc ",
        )
    )
    if not is_rbc:
        return None

    if "royal credit line" in p1_lower:
        return _parse_credit_line_statement(pdf, p1_text)

    if (
        "your rbc personal banking" in p1_lower
        or "your rbc personal savings" in p1_lower
        or (
            "details of your account activity" in p1_lower
            and "withdrawals" in p1_lower
            and "deposits" in p1_lower
        )
    ):
        return _parse_deposit_statement(pdf, p1_text)

    if "visa" in p1_lower or "mastercard" in p1_lower:
        for header_page in pdf.pages[: min(2, len(pdf.pages))]:
            crop_w = min(_CREDIT_CARD_LEFT_X1, float(header_page.width))
            left_text = (
                header_page.crop((0, 0, crop_w, float(header_page.height))).extract_text(x_tolerance=1.5)
                or ""
            )
            left_upper = left_text.upper()
            if "STATEMENT FROM" in left_upper or (
                "ACTIVITY" in left_upper
                and "DESCRIPTION" in left_upper
                and "AMOUNT" in left_upper
            ):
                return _parse_credit_card_statement(pdf, left_text)

    return None
