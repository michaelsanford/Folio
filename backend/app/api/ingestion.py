import csv
import hashlib
import logging
import os
import re
import tempfile
import uuid
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile, status
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.orm import Session

from app.core import clock
from app.api.accounts import default_owners
from app.api.categories import seed_default_categories
from app.api.rules import seed_default_rules
from app.services.categorization.rule_learning import auto_learn_rules_bulk
from app.services.ledger.transactions import recalculate_account_balances
from app.core.actor import Actor, authorize
from app.core.batching import update_in_batches
from app.core.closed_accounts import CLOSED_CODE, CLOSED_MESSAGE, AccountClosedError
from app.core.config import settings
from app.core.database import get_db
from app.core.db_retry import is_write_conflict, retry_on_conflict
from app.core.period_lock import PeriodClosedError, locked_before, open_period
from app.core.visibility import unrestricted
from app.models.account import INVESTMENT_ACCOUNT_TYPES, Account, AccountType, LoanCompounding
from app.models.category import Category
from app.models.household import HouseholdMember
from app.models.rule import CategorizationRule
from app.models.statement_file import StatementFile
from app.models.transaction import Transaction, TransactionSplit, TransactionStatus
from app.schemas.ingestion import (
    CommittedAccountSummary,
    DetectedAccountPreview,
    HoldingsCommitRequest,
    HoldingsCommitResponse,
    HoldingsComparison,
    HoldingsCompareRequest,
    HoldingsImportPreview,
    IngestionAccountResolution,
    IngestionCommitRequest,
    IngestionCommitResponse,
    IngestionPreviewResponse,
    StatementFileResponse,
)
from app.services.categorization.transfer_matcher import link_offsetting_transfers
from app.services.ingestion.account_detector import (
    get_account_type_defaults,
    infer_account_type,
    infer_institution,
    make_source_account_key,
    mask_account_number,
    match_closed_account,
    match_existing_account,
    suggest_account_name,
)
from app.services.ingestion.csv_parser import _decode_csv_bytes, parse_csv_content
from app.services.ingestion.holdings_parser import looks_like_holdings_export, parse_holdings_export
from app.services.investments.holdings_import import (
    MissingRateError,
    apply_holdings,
    cash_from_file,
    compare_holdings,
    positions_from_file,
)
from app.services.investments.quote_fetcher import revalue_accounts
from app.services.ingestion.deduplication import (
    check_existing_duplicates,
    generate_transaction_hash,
)
from app.services.ingestion.ofx_parser import parse_ofx_content
from app.services.ingestion.pdf_parser import parse_pdf_content
from app.services.ingestion.preview_common import StatementFormatError

logger = logging.getLogger("folio.ingestion")

# Every route here is a plain ``def``: parsing, classification and SQLite work
# are blocking, and an ``async def`` route would run them on the event loop and
# stall every other request for the duration of an import.
router = APIRouter(prefix="/ingestion", tags=["Statement Ingestion"])

_SHA256_HEX_RE = re.compile(r"^[0-9a-f]{64}$", re.IGNORECASE)
_READ_CHUNK = 1024 * 1024


def _parse_transaction_date(raw_date: str | None) -> datetime | None:
    """Parse a commit item's ISO date; ``None`` when it is missing or malformed."""
    if not raw_date:
        return None
    try:
        return datetime.strptime(raw_date[:10], "%Y-%m-%d")
    except ValueError:
        try:
            return datetime.fromisoformat(raw_date)
        except ValueError:
            return None


def _format_mb(num_bytes: int) -> str:
    return f"{num_bytes / (1024 * 1024):g} MB"


def _too_large(max_bytes: int) -> HTTPException:
    return HTTPException(
        status_code=413,  # Content Too Large
        detail=(
            f"Statement file exceeds the {_format_mb(max_bytes)} upload limit. "
            "Split the statement into smaller date ranges and import each part."
        ),
    )


def _read_upload(file: UploadFile, max_bytes: int) -> bytes:
    """Read at most ``max_bytes`` from the upload, refusing anything larger."""
    declared = getattr(file, "size", None)
    if declared is not None and declared > max_bytes:
        raise _too_large(max_bytes)

    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = file.file.read(min(_READ_CHUNK, max_bytes + 1 - total))
        if not chunk:
            break
        chunks.append(chunk)
        total += len(chunk)
        if total > max_bytes:
            raise _too_large(max_bytes)
    return b"".join(chunks)


def _uploads_are_ephemeral() -> bool:
    """True where an archived copy of the statement could not outlive the request.

    On Lambda the upload directory is ``/tmp``: it is not synced to S3, vanishes
    with the container and shares the function's small ephemeral disk, so
    keeping a copy there only leaks space.
    """
    if os.getenv("AWS_LAMBDA_FUNCTION_NAME"):
        return True
    try:
        upload_dir = settings.UPLOAD_DIR.resolve()
        return upload_dir.is_relative_to(Path(tempfile.gettempdir()).resolve())
    except (OSError, ValueError):
        return False


def _parse_statement(db: Session, ext: str, account_id: str | None, content: bytes, filename: str) -> IngestionPreviewResponse:
    if ext == ".pdf":
        preview = parse_pdf_content(db, account_id, content, filename)
    elif ext in (".ofx", ".qfx", ".qbo"):
        preview = parse_ofx_content(db, account_id, content, filename)
    else:
        preview = parse_csv_content(db, account_id, content, filename)  # Default to CSV / text
    return _mark_closed_period(db, preview)


def _refuse_closed(account: Account | None) -> None:
    """Nothing is imported into a closed account."""
    if account is not None and not account.is_active:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": CLOSED_CODE, "message": CLOSED_MESSAGE},
        )


def _suggest_reopening(db: Session, preview: IngestionPreviewResponse) -> IngestionPreviewResponse:
    """Name the closed account a detected one looks like, so it isn't created twice.

    The query is visibility-filtered, so another person's hidden account is never named.
    """
    unmatched = [d for d in preview.detected_accounts if not d.matched_account_id and d.account_number_mask]
    if not unmatched:
        return preview
    closed = db.query(Account).filter(Account.is_active.is_(False)).all()
    if preview.kind == "HOLDINGS":
        closed = [a for a in closed if a.type in INVESTMENT_ACCOUNT_TYPES]
    for detected in unmatched:
        account = match_closed_account(
            closed,
            detected.account_number_mask,
            detected.suggested_type,
            detected.raw_account_type,
            detected.institution,
        )
        if account is not None:
            detected.closed_account_id = account.id
            detected.closed_account_name = account.name
    return preview


def _mark_closed_period(db: Session, preview: IngestionPreviewResponse) -> IngestionPreviewResponse:
    """Flag rows dated in a closed year; the commit leaves them out."""
    boundary = locked_before(db)
    if boundary is None:
        return preview
    for item in preview.items:
        when = _parse_transaction_date(item.transaction_date)
        if when is not None and when < boundary:
            item.in_closed_period = True
    return preview


def _holdings_export_text(ext: str, content: bytes) -> str | None:
    """The decoded text when the upload is a broker holdings export, else None."""
    if ext not in (".csv", ".txt", ""):
        return None
    text = _decode_csv_bytes(content)
    return text if looks_like_holdings_export(text) else None


def _holdings_preview(db: Session, account_id: str | None, text: str, filename: str) -> IngestionPreviewResponse:
    parsed = parse_holdings_export(text)
    if not parsed.positions and not parsed.cash:
        raise ValueError("holdings export has no positions")

    raw_type = parsed.account_label
    account_type = infer_account_type(raw_type)
    if account_type not in INVESTMENT_ACCOUNT_TYPES:
        account_type = AccountType.INVESTMENT
    mask = mask_account_number(parsed.account_number)
    institution, short_institution = infer_institution(text_hint=text[-6000:], filename=filename)

    if account_id:
        matched = db.query(Account).filter(Account.id == account_id).first()
        if matched is None or matched.type not in INVESTMENT_ACCOUNT_TYPES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="A holdings export can only go into an investment or registered account.",
            )
    else:
        investment_accounts = db.query(Account).filter(Account.type.in_(INVESTMENT_ACCOUNT_TYPES)).all()
        matched = match_existing_account(investment_accounts, mask, account_type, raw_type, institution)

    currency = (matched.currency if matched else settings.DEFAULT_CURRENCY).upper()
    positions = positions_from_file(parsed)
    comparison = compare_holdings(
        db,
        matched,
        currency,
        positions,
        cash_from_file(parsed),
        float(parsed.combined_total_cad) if parsed.combined_total_cad is not None else None,
    )
    detected = DetectedAccountPreview(
        source_account_key=make_source_account_key(raw_type, parsed.account_number),
        suggested_name=suggest_account_name(raw_type, account_type, mask, short_institution, filename),
        suggested_type=account_type,
        institution=institution,
        account_number_mask=mask,
        currency=currency,
        raw_account_type=raw_type,
        matched_account_id=matched.id if matched else None,
        matched_account_name=matched.name if matched else None,
        transaction_count=len(positions),
        new_count=sum(1 for p in comparison.positions if p.status != "UNCHANGED"),
    )
    holdings = HoldingsImportPreview(
        **comparison.model_dump(),
        account=detected,
        as_of_date=parsed.as_of_date or clock.today(),
    )
    return IngestionPreviewResponse(
        kind="HOLDINGS",
        holdings=holdings,
        filename=filename,
        file_type="CSV",
        account_id=matched.id if matched else None,
        detected_accounts=[detected],
        total_parsed=len(positions),
        duplicates_count=sum(1 for p in comparison.positions if p.status == "UNCHANGED"),
        new_count=detected.new_count,
        items=[],
        row_errors=parsed.row_errors,
    )


@router.post("/upload-preview", response_model=IngestionPreviewResponse)
def upload_statement_preview(
    account_id: str | None = Form(None),
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
):
    """Parse a statement and return classified rows. Nothing is imported here.

    The only write is the ``StatementFile`` record (re-used when the same file
    is uploaded again). Classification runs with persistence disabled, so a
    preview can never commit learned rules.
    """
    resolved_account_id = (
        account_id.strip()
        if account_id and account_id.strip() and account_id.strip().lower() != "auto"
        else None
    )
    if resolved_account_id:
        account = db.query(Account).filter(Account.id == resolved_account_id).first()
        if not account:
            raise HTTPException(status_code=404, detail="Account not found")
        _refuse_closed(account)

    try:
        content = _read_upload(file, settings.MAX_UPLOAD_SIZE_BYTES)
    finally:
        # Starlette spools large uploads to a temporary file on disk (/tmp on
        # Lambda); release it as soon as the bytes are in memory.
        file.file.close()

    if not content:
        raise HTTPException(status_code=400, detail="Empty file uploaded")

    # Sanitize filename strictly to prevent path traversal and control character attacks
    raw_filename = Path(file.filename or "statement").name
    safe_filename = re.sub(r"[^a-zA-Z0-9_\-\.]", "_", raw_filename)
    if not safe_filename or safe_filename.startswith("."):
        safe_filename = f"statement{Path(raw_filename).suffix}"

    ext = Path(safe_filename).suffix.lower()

    # Magic byte verification for PDF
    if ext == ".pdf" and not content.startswith(b"%PDF"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid PDF statement: file magic header missing or corrupt",
        )

    if db.query(CategorizationRule.id).first() is None:
        seed_default_categories(db)
        seed_default_rules(db)

    holdings_text = _holdings_export_text(ext, content)
    try:
        if holdings_text is not None:
            preview = _holdings_preview(db, resolved_account_id, holdings_text, safe_filename)
        else:
            preview = _parse_statement(db, ext, resolved_account_id, content, safe_filename)
        if resolved_account_id is None:
            preview = _suggest_reopening(db, preview)
    except HTTPException:
        raise
    except StatementFormatError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e
    except (ValueError, UnicodeDecodeError, csv.Error) as e:
        logger.info("Statement %s could not be parsed: %s", safe_filename, e)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The statement could not be read. Check that it is a valid CSV, OFX/QFX or PDF export.",
        )
    except Exception as e:
        if type(e).__module__.startswith(("pdfminer", "pdfplumber")):
            # A malformed PDF is the uploader's problem, not a server fault.
            logger.info("PDF %s could not be parsed: %s", safe_filename, e)
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="The PDF statement could not be read. Try exporting it again or use CSV/OFX.",
            )
        logger.exception("Unexpected error parsing statement %s", safe_filename)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to process the statement.",
        )

    # Re-uploading the same file re-uses its record instead of piling up copies.
    file_hash = hashlib.sha256(content).hexdigest()
    stmt_file = (
        db.query(StatementFile)
        .filter(StatementFile.file_hash == file_hash)
        .order_by(StatementFile.uploaded_at.desc())
        .first()
    )
    keep_copy = not _uploads_are_ephemeral()

    if stmt_file is None:
        prefix = resolved_account_id or "auto"
        saved_filename = f"{prefix}_{file_hash[:12]}_{safe_filename}"
        saved_path = settings.UPLOAD_DIR / saved_filename
        if keep_copy:
            settings.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
            saved_path.write_bytes(content)
        stmt_file = StatementFile(
            account_id=resolved_account_id,
            filename=safe_filename,
            file_path=str(saved_path),
            file_hash=file_hash,
            mime_type=file.content_type or "application/octet-stream",
            file_size=len(content),
            transaction_count=0,
        )
        db.add(stmt_file)
        db.commit()
    elif keep_copy:
        stored = settings.UPLOAD_DIR / Path(stmt_file.file_path).name
        if not stored.is_file():
            settings.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
            stored.write_bytes(content)

    preview.file_id = stmt_file.id
    return preview


def _resolve_category(
    item_cat_id: str | None,
    item_cat_name: str | None,
    by_id: dict[str, Category],
    by_lower_name: dict[str, Category],
) -> str | None:
    cat_id = item_cat_id.strip() if item_cat_id and item_cat_id.strip() else None
    cat_name = item_cat_name.strip() if item_cat_name and item_cat_name.strip() else None
    cat = by_id.get(cat_id) if cat_id else None
    if not cat and cat_name:
        cat = by_lower_name.get(cat_name.lower())
    return cat.id if cat else None


_IMPORTED_ACCOUNT_NAMESPACE = uuid.UUID("0d6f2c5e-51a3-4c1b-8a1e-6b9b6a5f3d27")


def _imported_account_id(actor: Actor, client_account_id: uuid.UUID) -> str:
    """The id of the account a person's import creates under ``client_account_id``.

    Derived from the person as well, so the value a client sends never names an
    account directly: it can only lead back to one that same person created by
    sending it before.
    """
    return str(uuid.uuid5(_IMPORTED_ACCOUNT_NAMESPACE, f"{actor.user_key}|{client_account_id}"))


def _account_from_earlier_attempt(db: Session, res: IngestionAccountResolution, actor: Actor) -> Account | None:
    """The account an earlier, interrupted try of this import already created."""
    if res.client_account_id is None:
        return None
    # A visibility-filtered query: an account since hidden from this person is
    # not returned, and creating it again then fails on its primary key (409).
    account = db.query(Account).filter(Account.id == _imported_account_id(actor, res.client_account_id)).first()
    if account is None:
        return None
    if account.type != res.type or account.currency != (res.currency or settings.DEFAULT_CURRENCY).upper():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f'This import already created the account "{account.name}" with a different type or currency. '
            "Choose it as the destination, or edit it first.",
        )
    return account


def _create_account(
    db: Session, res: IngestionAccountResolution, owners: list[HouseholdMember], actor: Actor
) -> Account:
    """A new account from an import's account resolution, owned by `owners` (flushed, not committed)."""
    icon, color = get_account_type_defaults(res.type)
    compounding = LoanCompounding.SEMI_ANNUAL if res.type == AccountType.MORTGAGE else LoanCompounding.MONTHLY
    account = Account(
        name=(res.name or "Imported Account").strip(),
        type=res.type,
        institution=(res.institution or "").strip() or None,
        account_number_mask=mask_account_number(res.account_number_mask),
        icon=icon,
        color=color,
        currency=(res.currency or settings.DEFAULT_CURRENCY).upper(),
        compounding=compounding,
    )
    if res.client_account_id is not None:
        account.id = _imported_account_id(actor, res.client_account_id)
    account.owners = list(owners)
    db.add(account)
    db.flush()
    return account


# Rows saved per database transaction. Each row is a transaction plus its split,
# so a batch stays well under the serverless database's 3,000-row limit.
IMPORT_BATCH_ROWS = 1000
# A row's note is also its split's memo, a shorter column.
MEMO_LENGTH = TransactionSplit.memo.type.length
TRANSACTION_ROW_BUDGET = 2500


@router.post("/commit", response_model=IngestionCommitResponse)
def commit_ingestion_batch(
    req: IngestionCommitRequest,
    actor: Actor = Depends(authorize),
    db: Session = Depends(get_db),
    request: Request = None,  # absent when another service calls this directly
):
    new_account_owners: list[HouseholdMember] | None = None
    top_level_account: Account | None = None
    if req.account_id and req.account_id.strip():
        top_level_account = db.query(Account).filter(Account.id == req.account_id.strip()).first()
        if not top_level_account:
            raise HTTPException(status_code=404, detail="Account not found")

    stmt_file_id = req.statement_file_id.strip() if req.statement_file_id and req.statement_file_id.strip() else None
    requested_file_ids: set[str] = set()
    if stmt_file_id:
        requested_file_ids.add(stmt_file_id)
    for item in req.items:
        if item.statement_file_id and item.statement_file_id.strip():
            requested_file_ids.add(item.statement_file_id.strip())
    valid_file_ids: set[str] = (
        {
            row[0]
            for row in db.query(StatementFile.id)
            .filter(StatementFile.id.in_(list(requested_file_ids)))
            .all()
        }
        if requested_file_ids
        else set()
    )
    if stmt_file_id and stmt_file_id not in valid_file_ids:
        stmt_file_id = None

    # Validate every date up front: a malformed date is the caller's error (400)
    # and must not be replaced with "today".
    parsed_dates: list[datetime] = []
    for idx, item in enumerate(req.items):
        trn_date = _parse_transaction_date(item.transaction_date)
        if trn_date is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Item {idx + 1} has an invalid transaction_date {item.transaction_date!r}; expected YYYY-MM-DD.",
            )
        parsed_dates.append(trn_date)

    # Rows dated in a closed year are skipped rather than failing the import.
    closed_boundary = locked_before(db)
    skipped_closed = 0
    skipped_duplicates = 0

    resolutions_by_key = {r.source_account_key: r for r in req.accounts}
    referenced_keys = {it.source_account_key for it in req.items if it.source_account_key}

    resolved_by_key: dict[str, Account] = {}
    account_cache: dict[str, Account] = {}
    created_account_ids: set[str] = set()
    committed_per_account: dict[str, int] = {}
    touched_account_order: list[str] = []
    new_transaction_ids: list[str] = []

    if top_level_account:
        account_cache[top_level_account.id] = top_level_account

    def _track_account(acc: Account) -> None:
        if acc.id not in committed_per_account:
            committed_per_account[acc.id] = 0
            touched_account_order.append(acc.id)

    learned: dict[tuple[str, str | None], tuple[str, str | None, str | None]] = {}
    committed_count = 0
    saved_count = 0  # rows already committed by earlier batches
    committed_per_file: dict[str, int] = {}
    saved_per_file: dict[str, int] = {}
    accounts_per_file: dict[str, set[str]] = {}

    def _save() -> None:
        """Commit, after which this request must not be replayed: it would import again."""
        nonlocal saved_count, saved_per_file
        db.commit()
        saved_count = committed_count
        saved_per_file = dict(committed_per_file)
        if request is not None:
            request.state.no_replay = True

    def _partial_note() -> str:
        if not saved_count:
            return ""
        return (
            f" {saved_count} rows were already saved; import the file again to add the rest"
            " (rows already saved are skipped)."
        )

    def _settle_partial_import() -> None:
        """Earlier batches are already committed: keep balances and the file count true to them."""
        if not saved_count:
            return
        try:
            def _count() -> None:
                if saved_per_file:
                    sfs = (
                        db.query(StatementFile)
                        .filter(StatementFile.id.in_(list(saved_per_file.keys())))
                        .all()
                    )
                    for sf in sfs:
                        sf.transaction_count = (sf.transaction_count or 0) + saved_per_file.get(sf.id, 0)
                db.commit()

            if saved_per_file:
                retry_on_conflict(db, _count)
            retry_on_conflict(db, lambda: recalculate_account_balances(db, list(touched_account_order)))
        except Exception:
            db.rollback()
            logger.exception("Could not refresh balances after a partial import")

    try:
        # 1. Resolve or stage new accounts for keys actually referenced by items
        for key in referenced_keys:
            res = resolutions_by_key.get(key)
            if not res:
                continue
            if res.existing_account_id:
                existing = account_cache.get(res.existing_account_id)
                if not existing:
                    existing = db.query(Account).filter(Account.id == res.existing_account_id).first()
                    if not existing:
                        raise HTTPException(status_code=404, detail="Target account not found")
                    account_cache[existing.id] = existing
                resolved_by_key[key] = existing
                _track_account(existing)
            elif earlier := _account_from_earlier_attempt(db, res, actor):
                account_cache[earlier.id] = earlier
                resolved_by_key[key] = earlier
                _track_account(earlier)
            else:
                if new_account_owners is None:
                    new_account_owners = default_owners(db, actor)
                new_acc = _create_account(db, res, new_account_owners, actor)
                account_cache[new_acc.id] = new_acc
                resolved_by_key[key] = new_acc
                created_account_ids.add(new_acc.id)
                _track_account(new_acc)

        # 2. Resolve each item's target account and canonical fingerprint.
        staged: list[tuple[int, Account, str | None]] = []
        ordinals: dict[tuple[str, str], int] = {}
        for idx, item in enumerate(req.items):
            target_account: Account | None = None
            if item.source_account_key and item.source_account_key in resolved_by_key:
                target_account = resolved_by_key[item.source_account_key]
            elif item.account_id and item.account_id.strip():
                acc_id = item.account_id.strip()
                target_account = account_cache.get(acc_id)
                if not target_account:
                    target_account = db.query(Account).filter(Account.id == acc_id).first()
                    if not target_account:
                        raise HTTPException(status_code=404, detail="Target account not found")
                    account_cache[acc_id] = target_account
            elif top_level_account:
                target_account = top_level_account

            if not target_account:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="No target account specified for transaction item",
                )

            # Re-key SHA-256 content fingerprints to the resolved persisted account ID
            # while keeping bank-assigned OFX FITIDs or custom test hashes intact.
            # Repeated identical rows keep distinct fingerprints via their ordinal:
            # the preview's own, since only some of the statement's rows may be
            # sent, or else (older clients) the count within this request.
            canonical_hash = item.import_hash
            if item.source_account_key and (
                not canonical_hash or _SHA256_HEX_RE.match(canonical_hash.strip())
            ):
                iso_date = parsed_dates[idx].strftime("%Y-%m-%d")
                raw_name = (item.raw_payee or "Unknown Payee").strip()
                base = generate_transaction_hash(target_account.id, iso_date, float(item.amount), raw_name)
                ordinal = item.duplicate_ordinal
                if ordinal is None:
                    ordinal = ordinals.get((target_account.id, base), 0)
                    ordinals[(target_account.id, base)] = ordinal + 1
                canonical_hash = generate_transaction_hash(
                    target_account.id, iso_date, float(item.amount), raw_name, ordinal=ordinal
                )
            staged.append((idx, target_account, canonical_hash or None))

        for _, acc, _ in staged:
            _refuse_closed(acc)

        # 3. One batched existence check per account instead of a query per row.
        hashes_by_account: dict[str, list[str]] = {}
        for _, acc, h in staged:
            if h:
                hashes_by_account.setdefault(acc.id, []).append(h)
        existing_by_account = {
            acc_id: check_existing_duplicates(db, acc_id, hashes)
            for acc_id, hashes in hashes_by_account.items()
        }

        categories = db.query(Category).all()
        categories_by_id = {c.id: c for c in categories}
        categories_by_name: dict[str, Category] = {}
        for c in categories:
            categories_by_name.setdefault((c.name or "").lower(), c)

        seen_hashes_by_account: dict[str, set[str]] = {}
        for idx, target_account, canonical_hash in staged:
            item = req.items[idx]
            _track_account(target_account)

            if closed_boundary is not None and parsed_dates[idx] < closed_boundary:
                skipped_closed += 1
                continue

            if canonical_hash:
                seen_for_acc = seen_hashes_by_account.setdefault(target_account.id, set())
                if canonical_hash in seen_for_acc or canonical_hash in existing_by_account.get(
                    target_account.id, ()
                ):
                    skipped_duplicates += 1
                    continue
                seen_for_acc.add(canonical_hash)

            raw_name = (item.raw_payee or "Unknown Payee").strip()
            norm_name = (item.normalized_payee or raw_name).strip()
            cat_id = _resolve_category(item.category_id, item.category_name, categories_by_id, categories_by_name)

            row_currency = (
                (item.currency or target_account.currency or settings.DEFAULT_CURRENCY)
                .strip()
                .upper()
            )
            item_stmt_file_id = (
                item.statement_file_id.strip()
                if item.statement_file_id and item.statement_file_id.strip() in valid_file_ids
                else stmt_file_id
            )
            txn_id = str(uuid.uuid4())
            txn = Transaction(
                id=txn_id,
                account_id=target_account.id,
                statement_file_id=item_stmt_file_id,
                transaction_date=parsed_dates[idx],
                raw_payee=raw_name,
                normalized_payee=norm_name,
                amount=float(item.amount),
                currency=row_currency,
                import_hash=canonical_hash,
                status=TransactionStatus.CLEARED,
                notes=item.notes,
            )
            txn.splits.append(
                TransactionSplit(
                    category_id=cat_id,
                    amount=float(item.amount),
                    memo=item.notes[:MEMO_LENGTH] if item.notes else item.notes,
                )
            )

            db.add(txn)
            new_transaction_ids.append(txn_id)
            committed_count += 1
            committed_per_account[target_account.id] += 1
            if item_stmt_file_id:
                committed_per_file[item_stmt_file_id] = committed_per_file.get(item_stmt_file_id, 0) + 1
                accounts_per_file.setdefault(item_stmt_file_id, set()).add(target_account.id)
            if committed_count % IMPORT_BATCH_ROWS == 0:
                # A large statement lands in batches. If a later batch fails,
                # importing the file again skips the rows already saved.
                _save()

            if cat_id:
                note_key = (item.notes or "").strip() or None
                learned[(raw_name, note_key)] = (cat_id, norm_name, note_key, target_account.id)

        if (committed_count - saved_count) * 2 + len(learned) > TRANSACTION_ROW_BUDGET:
            # Keep the learned rules out of a transaction that is already full.
            _save()
        auto_learn_rules_bulk(db, learned)

        if committed_per_file:
            stmt_files = (
                db.query(StatementFile)
                .filter(StatementFile.id.in_(list(committed_per_file.keys())))
                .all()
            )
            for stmt_file in stmt_files:
                stmt_file.transaction_count = (stmt_file.transaction_count or 0) + committed_per_file.get(stmt_file.id, 0)
                file_accounts = accounts_per_file.get(stmt_file.id, set())
                if stmt_file.account_id is None and len(file_accounts) == 1:
                    stmt_file.account_id = next(iter(file_accounts))

        db.commit()
        if request is not None:
            # What follows is derived data; a replay would only repeat the import.
            request.state.no_replay = True
    except (HTTPException, PeriodClosedError, AccountClosedError):
        db.rollback()
        _settle_partial_import()
        raise
    except DBAPIError as exc:
        db.rollback()
        if is_write_conflict(exc):
            if not saved_count:
                raise  # replayed by DbRetryMiddleware
            _settle_partial_import()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Someone else saved at the same moment, so the import stopped." + _partial_note(),
            ) from exc
        _settle_partial_import()
        if isinstance(exc, IntegrityError):
            logger.warning("Import rejected by a database constraint", exc_info=True)
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Some transactions conflict with existing records (likely already imported). "
                "Refresh the preview and try again." + _partial_note(),
            )
        logger.exception("Failed to commit statement import")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to commit transactions." + _partial_note(),
        )
    except Exception:
        db.rollback()
        _settle_partial_import()
        logger.exception("Failed to commit statement import")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to commit transactions." + _partial_note(),
        )

    if top_level_account and top_level_account.id not in touched_account_order:
        touched_account_order.insert(0, top_level_account.id)
        committed_per_account.setdefault(top_level_account.id, 0)

    # The rows are committed. Balances and transfer links are derived data,
    # recomputed below in their own commits.
    summaries: list[CommittedAccountSummary] = []
    transfers_linked = 0
    balances = retry_on_conflict(db, lambda: recalculate_account_balances(db, touched_account_order))
    accounts_by_id = {
        a.id: a for a in db.query(Account).filter(Account.id.in_(touched_account_order)).all()
    } if touched_account_order else {}
    key_by_account_id: dict[str, str] = {}
    for key, acc in resolved_by_key.items():
        key_by_account_id.setdefault(acc.id, key)

    for acc_id in touched_account_order:
        acc_obj = accounts_by_id.get(acc_id)
        if acc_obj:
            summaries.append(
                CommittedAccountSummary(
                    account_id=acc_obj.id,
                    account_name=acc_obj.name,
                    account_type=acc_obj.type,
                    created=acc_obj.id in created_account_ids,
                    committed_count=committed_per_account.get(acc_obj.id, 0),
                    new_account_balance=float(balances.get(acc_obj.id, acc_obj.current_balance)),
                    source_account_key=key_by_account_id.get(acc_obj.id),
                )
            )

    if req.auto_detect_transfers and new_transaction_ids:
        transfers_linked, _ = retry_on_conflict(
            db,
            lambda: link_offsetting_transfers(db, window_days=3, transaction_ids=new_transaction_ids),
        )

    primary_account_id = (
        top_level_account.id
        if top_level_account
        else (summaries[0].account_id if summaries else None)
    )
    primary_balance = summaries[0].new_account_balance if summaries else 0.0

    return IngestionCommitResponse(
        committed_count=committed_count,
        account_id=primary_account_id,
        new_account_balance=primary_balance,
        accounts_created_count=len(created_account_ids),
        accounts=summaries,
        transfers_linked_count=transfers_linked,
        skipped_closed_count=skipped_closed,
        skipped_duplicate_count=skipped_duplicates,
    )


def _investment_account_or_400(db: Session, account_id: str) -> Account:
    account = db.query(Account).filter(Account.id == account_id).first()
    if account is None:
        raise HTTPException(status_code=404, detail="Account not found")
    if account.type not in INVESTMENT_ACCOUNT_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Holdings can only go into an investment or registered account.",
        )
    return account


@router.post("/holdings/compare", response_model=HoldingsComparison)
def compare_holdings_import(req: HoldingsCompareRequest, db: Session = Depends(get_db)):
    """Line a previewed holdings file up with another destination account."""
    account = _investment_account_or_400(db, req.account_id) if req.account_id else None
    _refuse_closed(account)
    currency = account.currency if account is not None else req.currency
    return compare_holdings(db, account, currency, req.positions, req.cash, req.file_total)


@router.post("/holdings/commit", response_model=HoldingsCommitResponse)
def commit_holdings_import(
    req: HoldingsCommitRequest,
    actor: Actor = Depends(authorize),
    db: Session = Depends(get_db),
):
    """Make an investment account hold what a broker holdings export says."""
    created = False
    try:
        if req.account.existing_account_id:
            account = _investment_account_or_400(db, req.account.existing_account_id)
        else:
            if req.account.type not in INVESTMENT_ACCOUNT_TYPES:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Holdings can only go into an investment or registered account.",
                )
            account = _account_from_earlier_attempt(db, req.account, actor)
            if account is None:
                account = _create_account(db, req.account, default_owners(db, actor), actor)
                created = True
        _refuse_closed(account)

        result = apply_holdings(
            db, account, req.as_of_date, req.positions, req.cash_total, req.remove_holding_ids, req.cash
        )

        stmt_file_id = (req.statement_file_id or "").strip()
        if stmt_file_id:
            stmt_file = db.query(StatementFile).filter(StatementFile.id == stmt_file_id).first()
            if stmt_file is not None and stmt_file.account_id is None:
                stmt_file.account_id = account.id
        db.commit()
    except HTTPException:
        db.rollback()
        raise
    except MissingRateError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"{exc} The file has amounts in that currency, so it can't be imported yet.",
        ) from exc
    except DBAPIError as exc:
        db.rollback()
        if is_write_conflict(exc):
            raise  # replayed by DbRetryMiddleware
        if isinstance(exc, IntegrityError):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="The holdings conflict with existing records. Refresh the page and try again.",
            ) from exc
        logger.exception("Failed to import holdings")
        raise HTTPException(status_code=500, detail="Failed to import the holdings.")

    # The positions are saved; the balance is derived from them.
    retry_on_conflict(db, lambda: revalue_accounts(db))
    db.refresh(account)

    return HoldingsCommitResponse(
        account_id=account.id,
        account_name=account.name,
        account_type=account.type,
        created=created,
        added_count=result.added,
        updated_count=result.updated,
        unchanged_count=result.unchanged,
        removed_count=result.removed,
        cash_total=float(result.cash_total),
        new_account_balance=float(account.current_balance),
    )


@router.get("/statement-files", response_model=list[StatementFileResponse])
def list_statement_files(account_id: str | None = None, db: Session = Depends(get_db)):
    query = db.query(StatementFile)
    if account_id:
        query = query.filter(StatementFile.account_id == account_id)
    return query.order_by(StatementFile.uploaded_at.desc()).all()


@router.delete("/statement-files/{file_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_statement_file(file_id: str, db: Session = Depends(get_db)):
    """Remove an uploaded statement and its file on disk.

    Statements accumulated with no way to remove them, so a self-hosted finance
    vault kept every bank statement forever with no user control. Imported
    transactions are kept, so deleting the source document never silently
    deletes ledger history. Their link to it is cleared in bounded batches;
    rows in a closed year are left as they were (without enforced foreign keys
    the id then points at nothing).
    """
    stmt_file = db.query(StatementFile).filter(StatementFile.id == file_id).first()
    if not stmt_file:
        raise HTTPException(status_code=404, detail="Statement file not found")

    # The other links may be in accounts the person deleting can't see.
    with unrestricted():
        update_in_batches(
            db,
            Transaction,
            {"statement_file_id": None},
            Transaction.statement_file_id == file_id,
            open_period(db),
        )

    # Two people can each have uploaded the same file; its copy is shared.
    with unrestricted():
        copy_in_use = (
            db.query(StatementFile.id)
            .filter(StatementFile.file_path == stmt_file.file_path, StatementFile.id != stmt_file.id)
            .first()
            is not None
        )

    # Rebuild the target from the upload root and the stored basename, so a
    # tampered file_path row cannot reach outside the directory by construction
    # rather than only by validation. "../../etc/passwd" has basename
    # "passwd", which lands harmlessly inside the upload root.
    try:
        upload_root = settings.UPLOAD_DIR.resolve()
        stored = (upload_root / Path(stmt_file.file_path).name).resolve()
        # Second line of defence: symlinks resolve away, so a link planted in the
        # upload directory still cannot point the unlink somewhere else.
        if not copy_in_use and stored.is_file() and stored.is_relative_to(upload_root):
            stored.unlink()
    except (OSError, ValueError):
        # A missing or unreadable file should not block removing the record.
        pass

    db.delete(stmt_file)
    db.commit()
    return None
