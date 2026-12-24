import io
import re
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from sqlalchemy.orm import Session
from app.core import clock
from app.core.config import settings
from app.core.money import to_cents
from app.models.account import LIABILITY_TYPES, Account, AccountType
from app.schemas.ingestion import (
    DetectedAccountPreview,
    ParsedRowError,
    ParsedTransactionItem,
    IngestionPreviewResponse,
)
from app.services.ingestion.account_detector import (
    infer_account_type,
    infer_institution,
    make_source_account_key,
    mask_account_number,
    match_existing_account,
    suggest_account_name,
)
from app.services.ingestion.deduplication import (
    apply_possible_duplicates,
    check_existing_duplicates,
)
from app.services.ingestion.pdf_limits import limited_decompression
from app.services.ingestion.preview_common import (
    HashSequencer,
    PrintedAmount,
    classify_preview_items,
    collect_full_dates,
    infer_day_first,
    parse_printed_amount,
    parse_statement_date,
    resolve_printed_signs,
    row_error,
)
from app.services.ingestion.rbc_pdf import try_parse_rbc_pdf
from app.services.categorization.normalizer import normalize_payee
from app.services.categorization.transfer_matcher import apply_potential_transfers

# Pages read from one statement; a longer file is read up to here and flagged.
MAX_PDF_PAGES = 200

_MONTH = r"(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]{0,6}\.?"
_NUMERIC_DATE = r"(?:\d{4}[/\-.]\d{1,2}[/\-.]\d{1,2}|\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2,4}|\d{1,2}[/\-]\d{1,2})"
_WORDED_DATE = rf"(?:{_MONTH}\s+\d{{1,2}}(?:,?\s+\d{{4}})?|\d{{1,2}}[\s\-]?{_MONTH}(?:[\s\-,]+\d{{4}})?)"
# "08/15", "08/15/2026", "Jan 15, 2026" or "15 Jan", then the rest of the line.
_DATED_LINE_RE = re.compile(rf"^({_NUMERIC_DATE}|{_WORDED_DATE})(?=\s)\s+(.+)$", re.IGNORECASE)

# An amount as printed: "$1,234.56", "-$500.00", "500.00-", "(50.00)", "1 234,56 $", "12.00 CR".
_AMOUNT = (
    r"(?:[-+\u2212\u2013]\s?)?(?:\$\s?)?\(?[-\u2212\u2013]?\$?"
    r"(?:\d{1,3}(?:,\d{3})+\.|\d{1,3}(?:[ \u00a0\u202f]\d{3})+,|\d{1,3}(?:\.\d{3})+,|\d*[.,])\d{2}"
    r"\)?[-\u2212\u2013]?(?:\s?\$)?[-\u2212\u2013]?(?:\s?(?:CR|DR|OD)\b)?"
)
# The description, the amount and, on some statements, the running balance.
_AMOUNTS_AT_END_RE = re.compile(rf"^(.*?\S)??\s*(?<!\S)({_AMOUNT})(?:\s+({_AMOUNT}))?\s*$", re.IGNORECASE)

# A row that states a balance, as opposed to a shop with "balance" in its name.
_BALANCE_ROW_RE = re.compile(
    r"^(?:(?:your|the|last|opening|closing|previous|prior|new|starting|beginning|ending|final|current"
    r"|statement|account|total|available|daily|outstanding)\s+)*balance"
    r"(?:\s+(?:brought\s+|carried\s+)?(?:forward|fwd))?(?:\s+(?:as|at|on|from|due|owing)\b.*)?[\s:.*-]*$"
    r"|^(?:(?:nouveau|ancien|dernier)\s+)?solde"
    r"(?:\s+(?:d['\u2019]ouverture|de\s+fermeture|initial|final|report[ée]|pr[ée]c[ée]dent|courant|nouveau|ant[ée]rieur|au|le)\b.*)?"
    r"[\s:.*-]*$",
    re.IGNORECASE,
)
# A balance heading that is also a shop's name. Dated and printed the way a
# purchase is (with a posting date, or an amount beside the running balance),
# it is the shop; a balance line states one figure.
_SHOP_NAMES = frozenset({"new balance"})
# Dated lines that describe the statement itself.
_STATEMENT_LINE_RE = re.compile(
    r"\b(?:statement|period|page|due|relev[ée]|p[ée]riode|[ée]ch[ée]ance|limit|summary)\b", re.IGNORECASE
)
# "Jan 5 - Feb 4, 2026"
_DATE_RANGE_RE = re.compile(rf"^(?:[-\u2013]|to|through|au)?\s*(?:{_NUMERIC_DATE}|{_WORDED_DATE})", re.IGNORECASE)
# Days between the transaction date and the posting date printed beside it.
_MAX_POSTING_DAYS = 10


NO_AMOUNT_MESSAGE = "This dated line has no amount that could be read"


@dataclass
class _PdfRow:
    """One dated row of a generic statement; ``amount`` is None for a balance row."""

    date_raw: str
    payee: str
    amount: PrintedAmount | None
    balance: float | None = None
    # "line": an unsigned amount is money out. "table": amounts are as printed.
    # "settled": separate debit and credit columns already gave the sign.
    source: str = "line"


def _drop_posting_date(date_raw: str, rest: str) -> str:
    """``rest`` without a second (posting) date, printed like the first and close to it."""
    second = _DATED_LINE_RE.match(rest)
    if second is None:
        return rest
    posted_raw = second.group(1)
    if re.sub(r"\d+", "0", posted_raw)[:3].isalpha() != re.sub(r"\d+", "0", date_raw)[:3].isalpha():
        return rest
    separators = [re.sub(r"[\dA-Za-z]", "", d)[:1] for d in (date_raw, posted_raw)]
    if separators[0] != separators[1]:
        return rest
    for day_first in (False, True):
        try:
            first, posted = (parse_statement_date(d, date(2000, 12, 31), day_first) for d in (date_raw, posted_raw))
        except (ValueError, OverflowError):
            continue
        gap = abs((posted - first).days)
        if min(gap, abs(365 - gap)) <= _MAX_POSTING_DAYS + 1:
            return second.group(2)
    return rest


def _names_a_day(date_raw: str) -> bool:
    try:
        parse_statement_date(date_raw, clock.today(), infer_day_first([date_raw]))
    except (ValueError, OverflowError):
        return False
    return True


def _parse_line(line: str) -> _PdfRow | ParsedRowError | None:
    """Read one text line. None: not a dated row. An error: dated, but not readable."""
    dated = _DATED_LINE_RE.match(line)
    if dated is None:
        # An undated opening balance still anchors the first row's running balance.
        stated = _AMOUNTS_AT_END_RE.match(line) if re.search("balance|solde", line, re.IGNORECASE) else None
        if stated is None or not _BALANCE_ROW_RE.match((stated.group(1) or "").strip()):
            return None
        printed = parse_printed_amount(stated.group(3) or stated.group(2))
        return _PdfRow("", "", None, printed.value) if printed else None
    date_raw = dated.group(1)
    rest = _drop_posting_date(date_raw, dated.group(2))
    tail = _AMOUNTS_AT_END_RE.match(rest)
    description = (tail.group(1) or "").strip() if tail else rest
    posted = rest != dated.group(2)
    bought = description.casefold() in _SHOP_NAMES and tail is not None and (posted or tail.group(3) is not None)
    if _BALANCE_ROW_RE.match(description) and not bought:
        printed = parse_printed_amount(tail.group(3) or tail.group(2)) if tail else None
        return _PdfRow(date_raw, "", None, printed.value) if printed else None
    amount = parse_printed_amount(tail.group(2)) if tail else None
    if amount is None or not any(ch.isalnum() for ch in description):
        if not any(ch.isalpha() for ch in rest) or _STATEMENT_LINE_RE.search(rest) or _DATE_RANGE_RE.match(rest):
            return None
        return row_error(None, "line", line, NO_AMOUNT_MESSAGE) if _names_a_day(date_raw) else None
    balance = parse_printed_amount(tail.group(3)) if tail.group(3) else None
    return _PdfRow(date_raw, description, amount, balance.value if balance else None)


def _balance_steps(rows: list[_PdfRow]) -> list[float | None]:
    """Each row's change in the running balance, where the balances prove it.

    Rows may be printed oldest or newest first, so both directions are tried
    and the one that explains more rows wins.
    """
    best: list[float | None] = [None] * len(rows)
    for step in (-1, 1):
        changes: list[float | None] = []
        for i, row in enumerate(rows):
            neighbour = rows[i + step] if 0 <= i + step < len(rows) else None
            change = None
            if row.amount and neighbour and row.balance is not None and neighbour.balance is not None:
                moved = to_cents(row.balance) - to_cents(neighbour.balance)
                if moved and abs(moved) == abs(to_cents(row.amount.value)):
                    change = moved / 100
            changes.append(change)
        if sum(c is not None for c in changes) > sum(c is not None for c in best):
            best = changes
    return best


def _settle_rows(rows: list[_PdfRow], account_type: AccountType) -> list[tuple[str, str, float, str | None]]:
    """The transactions among ``rows`` as ``(date, payee, signed amount, notes)``.

    The running balance decides the sign where it can: it rises with money in,
    or with money out on an account that is owed. Otherwise the statement's own
    convention does (``resolve_printed_signs``).
    """
    owes_money = account_type in LIABILITY_TYPES
    steps = _balance_steps(rows)
    with_two = [i for i, row in enumerate(rows) if row.source == "line" and row.amount and row.balance is not None]
    if account_type == AccountType.CREDIT_CARD and 2 * sum(steps[i] is not None for i in with_two) < len(with_two):
        # Two amounts on a card line that do not add up as a balance: a foreign
        # amount, then what was charged.
        for i in with_two:
            row = rows[i]
            row.payee = f"{row.payee} {abs(row.amount.value):,.2f}"
            row.amount = PrintedAmount(row.balance)
            steps[i] = None

    amounts: dict[int, float] = {}
    for source in ("line", "table"):
        group = [i for i, row in enumerate(rows) if row.source == source and row.amount]
        signed = resolve_printed_signs(
            [(rows[i].amount, rows[i].payee) for i in group],
            owes_money=owes_money,
            unsigned_is_outflow=source == "line",
        )
        amounts.update(zip(group, signed, strict=True))

    settled = []
    for i, row in enumerate(rows):
        if row.amount is None:
            continue
        amount = amounts.get(i, row.amount.value)
        if steps[i] is not None and row.source != "settled":
            amount = -steps[i] if owes_money else steps[i]
        settled.append((row.date_raw, row.payee, amount, None))
    return settled


def _table_rows(table: list[list[str | None]]) -> tuple[list[_PdfRow], list[ParsedRowError]]:
    """Transactions of an extracted table whose header names its columns."""
    rows: list[_PdfRow] = []
    errors: list[ParsedRowError] = []
    if not table or len(table) < 2:
        return rows, errors

    header = [str(c).strip().lower() if c else "" for c in table[0]]
    date_idx = desc_idx = amt_idx = debit_idx = credit_idx = balance_idx = -1
    for idx, col in enumerate(header):
        if "date" in col and date_idx == -1:
            date_idx = idx
        elif any(k in col for k in ["description", "payee", "transaction", "detail"]) and desc_idx == -1:
            desc_idx = idx
        elif "debit" in col or "withdrawal" in col:
            debit_idx = idx
        elif "credit" in col or "deposit" in col:
            credit_idx = idx
        elif "amount" in col and amt_idx == -1:
            amt_idx = idx
        elif "balance" in col or "solde" in col:
            balance_idx = idx
    if date_idx == -1 or desc_idx == -1 or (amt_idx == -1 and (debit_idx == -1 or credit_idx == -1)):
        return rows, errors

    for cells in table[1:]:
        if not cells:
            continue

        def cell(idx: int, cells: list[str | None] = cells) -> str:
            return str(cells[idx] or "").strip() if 0 <= idx < len(cells) else ""

        date_val, desc_val = cell(date_idx), " ".join(cell(desc_idx).split())
        if not date_val or not desc_val:
            continue
        balance = parse_printed_amount(cell(balance_idx)) if cell(balance_idx) else None
        bought = desc_val.casefold() in _SHOP_NAMES and (
            cell(debit_idx) or cell(credit_idx) or (cell(amt_idx) and balance)
        )
        if _BALANCE_ROW_RE.match(desc_val) and not bought:
            if balance:
                rows.append(_PdfRow(date_val, "", None, balance.value, "table"))
            continue

        columns = [amt_idx] if cell(amt_idx) else [debit_idx, credit_idx]
        read = [(header[i], cell(i), parse_printed_amount(cell(i))) for i in columns if cell(i)]
        unreadable = next(((name, raw) for name, raw, amount in read if amount is None), None)
        if unreadable:
            errors.append(row_error(None, *unreadable, "Unrecognized amount"))
            continue
        if not read:
            if not balance and _names_a_day(date_val):
                errors.append(row_error(None, "line", f"{date_val} {desc_val}", NO_AMOUNT_MESSAGE))
            continue
        if columns == [amt_idx]:
            amount, source = read[0][2], "table"
        else:
            debit, credit = (abs((parse_printed_amount(cell(i)) or PrintedAmount(0.0)).value) for i in columns)
            amount, source = PrintedAmount(-debit if debit else credit), "settled"
        if amount.value:
            rows.append(_PdfRow(date_val, desc_val, amount, balance.value if balance else None, source))
    return rows, errors


_PDF_ACCOUNT_NUMBER_HINT = re.compile(
    r"(?:account|card|ending\s+in)[^\n\d]{0,20}(?:\*{2,}|x{2,}|#)?(\d{4})\b",
    re.IGNORECASE,
)


def _infer_pdf_account_hint(full_text: str, filename: str) -> tuple[str | None, AccountType]:
    head = f"{full_text[:2000]} {filename}"
    for kw in (
        "line of credit",
        "royal credit line",
        "heloc",
        "credit card",
        "visa",
        "mastercard",
        "amex",
        "american express",
        "hisa",
        "savings",
        "chequing",
        "checking",
        "tfsa",
        "rrsp",
        "fhsa",
        "mortgage",
    ):
        if kw in head.lower():
            return kw.title(), infer_account_type(kw)
    return None, AccountType.CHECKING


def _statement_reference_date(header_texts: list[str], day_first: bool = False) -> date:
    """Closing date to anchor year-less row dates on.

    The latest fully dated value in the statement header (period end or due
    date). Dates far in the future are ignored as noise; with nothing usable,
    today is used, so a year-less row resolves to its nearest past occurrence.
    """
    today = clock.today()
    horizon = today + timedelta(days=62)
    candidates = [d for d in collect_full_dates(header_texts, day_first) if d <= horizon]
    return max(candidates) if candidates else today


def parse_pdf_content(
    db: Session,
    account_id: str | None,
    pdf_bytes: bytes,
    filename: str,
) -> IngestionPreviewResponse:
    """
    Extracts tabular and text-based transaction data from bank statement PDFs using pdfplumber.
    """
    # Imported on first use: pdfplumber (and pdfminer) are heavy and only needed
    # for PDF uploads, so they should not weigh on every cold start.
    import pdfplumber

    raw_rows: list[tuple[str, str, float, str | None]] = []
    page_texts: list[str] = []

    generic_rows: list[_PdfRow] = []
    row_errors: list[ParsedRowError] = []

    with limited_decompression(), pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
        all_pages = pdf.pages
        if len(all_pages) > MAX_PDF_PAGES:
            row_errors.append(row_error(
                None,
                "file",
                filename,
                f"This statement has {len(all_pages)} pages; only the first {MAX_PDF_PAGES} were read. "
                "Split the file and import the remainder separately.",
            ))

        rbc = try_parse_rbc_pdf(pdf, filename)
        if rbc is not None:
            raw_rows = [(r.date_raw, r.raw_payee, r.amount, r.notes) for r in rbc.rows]
        else:
            for page_index, page in enumerate(all_pages[:MAX_PDF_PAGES]):
                # Text extraction is the expensive part; run it only where it is
                # used: the first page (institution / account / period header) and
                # pages whose tables yielded no transactions (line-regex fallback).
                page_text = ""
                if page_index == 0:
                    page_text = page.extract_text() or ""
                    if page_text:
                        page_texts.append(page_text)

                # 1. Try extracting structured tables first
                found: list[_PdfRow] = []
                for table in page.extract_tables():
                    table_rows, table_errors = _table_rows(table)
                    found.extend(table_rows)
                    row_errors.extend(table_errors)

                # 2. If table extraction didn't find transactions on this page, fall back to its text lines
                if not any(row.amount for row in found):
                    if page_index != 0:
                        page_text = page.extract_text() or ""
                        if page_text:
                            page_texts.append(page_text)
                    for line in page_text.splitlines():
                        parsed = _parse_line(line.strip())
                        if isinstance(parsed, ParsedRowError):
                            row_errors.append(parsed)
                        elif parsed is not None:
                            found.append(parsed)
                generic_rows.extend(found)

    detected_accounts: list[DetectedAccountPreview] = []
    source_key: str | None = None
    matched_account: Account | None = None

    if account_id is not None:
        matched_account = db.query(Account).filter(Account.id == account_id).first()
    elif rbc is not None:
        full_inst, short_inst = "Royal Bank of Canada (RBC)", "RBC"
        raw_number = rbc.account_number_last4
        mask = mask_account_number(raw_number) if raw_number else None
        raw_type_hint = rbc.raw_account_type
        inferred_type = rbc.account_type
        existing_accounts = db.query(Account).all()
        matched_account = match_existing_account(
            existing_accounts,
            mask=mask,
            inferred_type=inferred_type,
            raw_type=raw_type_hint,
            institution=full_inst,
        )
        source_key = make_source_account_key(rbc.canonical_type_key, raw_number)
        suggested_name = suggest_account_name(
            raw_type_hint,
            inferred_type,
            mask,
            short_inst,
            filename=filename if not raw_type_hint and not mask else None,
        )
        detected_accounts = [
            DetectedAccountPreview(
                source_account_key=source_key,
                suggested_name=suggested_name,
                suggested_type=matched_account.type if matched_account else inferred_type,
                institution=matched_account.institution if matched_account and matched_account.institution else full_inst,
                account_number_mask=mask,
                currency=matched_account.currency if matched_account else rbc.currency,
                raw_account_type=raw_type_hint,
                matched_account_id=matched_account.id if matched_account else None,
                matched_account_name=matched_account.name if matched_account else None,
            )
        ]
    else:
        full_text = "\n".join(page_texts)
        full_inst, short_inst = infer_institution(text_hint=full_text[:3000], filename=filename)
        num_match = _PDF_ACCOUNT_NUMBER_HINT.search(full_text[:3000])
        raw_number = num_match.group(1) if num_match else None
        mask = mask_account_number(raw_number) if raw_number else None
        raw_type_hint, inferred_type = _infer_pdf_account_hint(full_text, filename)
        existing_accounts = db.query(Account).all()
        matched_account = match_existing_account(
            existing_accounts,
            mask=mask,
            inferred_type=inferred_type,
            raw_type=raw_type_hint,
            institution=full_inst,
        )
        source_key = make_source_account_key(raw_type_hint, raw_number)
        suggested_name = suggest_account_name(
            raw_type_hint,
            inferred_type,
            mask,
            short_inst,
            filename=filename if not raw_type_hint and not mask else None,
        )
        detected_accounts = [
            DetectedAccountPreview(
                source_account_key=source_key,
                suggested_name=suggested_name,
                suggested_type=matched_account.type if matched_account else inferred_type,
                institution=matched_account.institution if matched_account and matched_account.institution else full_inst,
                account_number_mask=mask,
                currency=matched_account.currency if matched_account else settings.DEFAULT_CURRENCY,
                raw_account_type=raw_type_hint,
                matched_account_id=matched_account.id if matched_account else None,
                matched_account_name=matched_account.name if matched_account else None,
            )
        ]

    effective_account_id = account_id if account_id is not None else (matched_account.id if matched_account else None)
    effective_account_type = (
        matched_account.type.value
        if matched_account
        else (detected_accounts[0].suggested_type.value if detected_accounts else None)
    )
    account_label = (
        matched_account.name
        if matched_account
        else (detected_accounts[0].suggested_name if detected_accounts else None)
    )
    hash_scope = (
        effective_account_id
        if effective_account_id
        else (source_key or make_source_account_key(None, None))
    )

    if rbc is None:
        raw_rows = _settle_rows(
            generic_rows,
            AccountType(effective_account_type) if effective_account_type else AccountType.CHECKING,
        )
    day_first = infer_day_first(row[0] for row in raw_rows)

    parsed_items: list[ParsedTransactionItem] = []
    hashes: list[str] = []
    sequencer = HashSequencer()
    transfer_rows: list[tuple[str, datetime, float]] = []
    # Statement lines usually omit the year ("08/15"): infer it from the
    # statement's own dates rather than assuming the current year.
    reference_date = (
        rbc.reference_date
        if rbc is not None and rbc.reference_date is not None
        else _statement_reference_date(page_texts[:1], day_first)
    )

    for row_number, (date_raw, desc_raw, amount, notes) in enumerate(raw_rows, start=1):
        try:
            dt = parse_statement_date(date_raw, reference_date, day_first)
            iso_date = dt.strftime("%Y-%m-%d")
        except (ValueError, OverflowError):
            row_errors.append(row_error(row_number, "date", date_raw, "Unrecognized transaction date"))
            continue

        item_hash, ordinal = sequencer.next_entry(hash_scope, iso_date, amount, desc_raw)
        hashes.append(item_hash)

        transfer_rows.append((effective_account_id or "__new__", dt, amount))
        parsed_items.append(
            ParsedTransactionItem(
                transaction_date=iso_date,
                raw_payee=desc_raw,
                normalized_payee=normalize_payee(desc_raw),
                amount=amount,
                currency=rbc.currency if rbc is not None else settings.DEFAULT_CURRENCY,
                is_duplicate=False,
                import_hash=item_hash,
                duplicate_ordinal=ordinal,
                notes=notes,
                source_account_key=source_key,
                account_id=effective_account_id,
                account_label=account_label,
            )
        )

    account_types = [effective_account_type] * len(parsed_items)
    classify_preview_items(db, parsed_items, account_types)
    apply_potential_transfers(db, parsed_items, transfer_rows, account_types)

    duplicates_count = 0
    existing_hashes_by_account: dict[str, set[str]] = {}
    if effective_account_id:
        existing_hashes = check_existing_duplicates(db, effective_account_id, hashes)
        existing_hashes_by_account[effective_account_id] = existing_hashes
        for item in parsed_items:
            if item.import_hash in existing_hashes:
                item.is_duplicate = True
                duplicates_count += 1

    possible_duplicates_count = apply_possible_duplicates(db, parsed_items, existing_hashes_by_account)

    if detected_accounts:
        detected_accounts[0].transaction_count = len(parsed_items)
        detected_accounts[0].duplicates_count = duplicates_count
        detected_accounts[0].possible_duplicates_count = possible_duplicates_count
        detected_accounts[0].new_count = len(parsed_items) - duplicates_count

    return IngestionPreviewResponse(
        filename=filename,
        file_type="PDF",
        account_id=effective_account_id,
        is_multi_account=False,
        detected_accounts=detected_accounts,
        total_parsed=len(parsed_items),
        duplicates_count=duplicates_count,
        possible_duplicates_count=possible_duplicates_count,
        new_count=len(parsed_items) - duplicates_count,
        items=parsed_items,
        row_errors=row_errors,
    )
