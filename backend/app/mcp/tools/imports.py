"""Bulk transaction import MCP tool, on top of the statement import pipeline."""
from __future__ import annotations

import math
from datetime import datetime
from typing import Annotated, Any, Literal

from mcp.server import MCPServer
from mcp.types import ToolAnnotations
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from app.api.ingestion import commit_ingestion_batch
from app.core.actor import Actor
from app.core.closed_accounts import AccountClosedError
from app.core.period_lock import locked_before
from app.mcp.context import mcp_db_session, run_mcp_tool
from app.models.account import Account
from app.models.category import Category
from app.schemas.ingestion import IngestionCommitItem, IngestionCommitRequest, ParsedTransactionItem
from app.services.categorization.normalizer import normalize_payee
from app.services.ingestion.deduplication import apply_possible_duplicates, check_existing_duplicates
from app.services.ingestion.preview_common import HashSequencer
from app.services.ledger.transactions import recalculate_account_balances

# Re-sending a batch imports nothing new, so a retry is safe.
IMPORT = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=True, openWorldHint=False)

# Each row writes a transaction, a split and at most one learned rule, so a full
# batch (1,500 rows) fits one database transaction (TRANSACTION_ROW_BUDGET and
# IMPORT_BATCH_ROWS in api/ingestion.py): it is saved whole or not at all.
MAX_IMPORT_ROWS = 500

# Column sizes. Notes are also stored as the split's memo, the shorter column.
_MAX_PAYEE = 255
_MAX_NOTES = 255
_MAX_REFERENCE = 64
_MAX_CENTS = 2**31 - 1

RowStatus = Literal["new", "imported", "duplicate", "possible_duplicate", "closed_year", "invalid"]


class ImportRow(BaseModel):
    """One bank transaction. Limits are checked per row, so one bad row does not refuse the rest."""

    model_config = ConfigDict(extra="forbid")

    date: str = Field(description="Transaction date, YYYY-MM-DD.")
    payee: str = Field(description="Payee exactly as the statement prints it; duplicates are matched on it.")
    amount: float = Field(
        description="Signed dollars: spending is negative, money in is positive, on credit cards and loans too."
    )
    notes: str | None = Field(None, description="Optional, up to 255 characters.")
    category_id: str | None = Field(None, description="From list_categories. Left uncategorized when omitted.")
    reference: str | None = Field(
        None,
        description="The bank's own unique transaction id (OFX FITID), up to 64 characters. Omit if there is none.",
    )


def _row_problem(row: ImportRow, category_ids: set[str]) -> str | None:
    """Why this row cannot be imported, or None."""
    try:
        when = datetime.strptime(row.date, "%Y-%m-%d")
    except ValueError:
        return "date must be a real date written YYYY-MM-DD."
    if not 1900 <= when.year <= 2100:
        return "date must be between 1900 and 2100."
    if not row.payee.strip():
        return "payee is required."
    if len(row.payee.strip()) > _MAX_PAYEE:
        return f"payee is longer than {_MAX_PAYEE} characters."
    if not math.isfinite(row.amount) or abs(row.amount) * 100 > _MAX_CENTS:
        return "amount is out of range."
    if row.notes and len(row.notes) > _MAX_NOTES:
        return f"notes are longer than {_MAX_NOTES} characters."
    if row.reference and len(row.reference.strip()) > _MAX_REFERENCE:
        return f"reference is longer than {_MAX_REFERENCE} characters."
    if any("\x00" in (text or "") for text in (row.payee, row.notes, row.reference)):
        return "text contains a null character."
    if row.category_id and row.category_id not in category_ids:
        return "category_id does not exist."
    return None


def _run_import(
    db: Session,
    actor: Actor,
    account_id: str,
    rows: list[ImportRow],
    *,
    dry_run: bool,
    include_possible_duplicates: bool,
) -> dict[str, Any]:
    # Detail scope: a hidden or totals-only account is simply not found.
    account = db.query(Account).filter(Account.id == account_id).first()
    if account is None:
        raise ValueError("Account not found.")
    if not account.is_active:
        raise AccountClosedError()

    category_ids = {row[0] for row in db.query(Category.id).all()}
    boundary = locked_before(db)

    statuses: list[RowStatus] = ["new"] * len(rows)
    notes: list[str | None] = [None] * len(rows)
    parsed: dict[int, ParsedTransactionItem] = {}
    sequencer = HashSequencer()
    for i, row in enumerate(rows):
        problem = _row_problem(row, category_ids)
        if problem:
            statuses[i], notes[i] = "invalid", problem
            continue
        # Normalized: strptime also accepts unpadded dates ("2026-3-1").
        iso_date = datetime.strptime(row.date, "%Y-%m-%d").strftime("%Y-%m-%d")
        payee = row.payee.strip()
        # The same keys the statement parsers use: the bank's id when there is
        # one, otherwise the content fingerprint with its repeat number.
        reference = (row.reference or "").strip()
        parsed[i] = ParsedTransactionItem(
            transaction_date=iso_date,
            raw_payee=payee,
            normalized_payee=normalize_payee(payee),
            amount=row.amount,
            currency=account.currency,
            import_hash=reference or sequencer.next_hash(account.id, iso_date, row.amount, payee),
            notes=row.notes,
            account_id=account.id,
        )

    existing = check_existing_duplicates(db, account.id, [item.import_hash for item in parsed.values()])
    seen: set[str] = set()
    for i, item in parsed.items():
        # Same order as the commit: a closed year is reported before a duplicate.
        if boundary is not None and datetime.strptime(item.transaction_date, "%Y-%m-%d") < boundary:
            statuses[i], notes[i] = "closed_year", f"{item.transaction_date[:4]} is closed."
        elif item.import_hash in existing:
            statuses[i], notes[i] = "duplicate", "Already in this account."
        elif item.import_hash in seen:
            statuses[i], notes[i] = "duplicate", "Same reference as an earlier row in this batch."
        seen.add(item.import_hash)
        item.is_duplicate = statuses[i] != "new"

    apply_possible_duplicates(db, list(parsed.values()), {account.id: existing})
    for i, item in parsed.items():
        if item.is_possible_duplicate:
            statuses[i] = "possible_duplicate"
            notes[i] = f"Same date and amount as an existing transaction: {item.possible_duplicate_payee}"

    importable = ("new", "possible_duplicate") if include_possible_duplicates else ("new",)
    to_import = [i for i in parsed if statuses[i] in importable]
    imported = 0
    transfers_linked = 0
    balance = float(account.current_balance)
    account_name = account.name

    if to_import and not dry_run:
        result = commit_ingestion_batch(
            req=IngestionCommitRequest(
                account_id=account.id,
                items=[
                    IngestionCommitItem(
                        transaction_date=parsed[i].transaction_date,
                        raw_payee=parsed[i].raw_payee,
                        normalized_payee=parsed[i].normalized_payee,
                        amount=parsed[i].amount,
                        currency=parsed[i].currency,
                        category_id=rows[i].category_id,
                        notes=parsed[i].notes,
                        import_hash=parsed[i].import_hash,
                    )
                    for i in to_import
                ],
            ),
            actor=actor,
            db=db,
        )
        imported = result.committed_count
        transfers_linked = result.transfers_linked_count
        balance = result.new_account_balance
        for i in to_import:
            statuses[i] = "imported"
    elif "duplicate" in statuses and not dry_run:
        # An earlier call may have saved these rows and then failed before
        # updating the balance, so a retry settles it (as a file import does).
        balance = recalculate_account_balances(db, [account.id])[account.id]

    out: dict[str, Any] = {
        "dry_run": dry_run,
        "account_id": account_id,
        "account_name": account_name,
        "total_rows": len(rows),
        "account_balance": balance,
        "rows": [
            {"row": i + 1, "status": status, **({"detail": note} if note else {})}
            for i, (status, note) in enumerate(zip(statuses, notes, strict=True))
        ],
    }
    if dry_run:
        out["would_import_count"] = len(to_import)
        out["duplicate_count"] = statuses.count("duplicate")
        out["possible_duplicate_count"] = statuses.count("possible_duplicate")
        out["closed_year_count"] = statuses.count("closed_year")
    else:
        out["imported_count"] = imported
        out["skipped_duplicate_count"] = statuses.count("duplicate")
        out["skipped_possible_duplicate_count"] = statuses.count("possible_duplicate")
        out["skipped_closed_count"] = statuses.count("closed_year")
        out["transfers_linked_count"] = transfers_linked
    out["invalid_count"] = statuses.count("invalid")
    return out


def register_import_tools(mcp: MCPServer) -> None:
    @mcp.tool(
        name="import_transactions",
        description=(
            f"Import up to {MAX_IMPORT_ROWS} bank transactions into one existing account. "
            "By default (dry_run=true) nothing is changed: each row comes back as new, duplicate, possible_duplicate, "
            "closed_year or invalid. Review that with the user, then send the same rows with dry_run=false, which "
            "requires mcp:write. Rows already imported, from here or from a statement file, are skipped, so sending a "
            "batch again is safe. Send all of a statement's identical rows in the same call: repeats within one call "
            "are kept as separate transactions, but across calls they count as duplicates. Possible duplicates (same "
            "date and amount as an existing transaction) are skipped unless include_possible_duplicates=true. "
            "Invalid rows and rows in closed years are skipped and reported. Categories given here teach "
            "categorization rules, and matching transfers between accounts are linked. A closed account refuses imports: "
            "reopen it first (upsert_account with is_active=true)."
        ),
        annotations=IMPORT,
    )
    def import_transactions(
        account_id: Annotated[str, Field(description="An existing account, from list_accounts.")],
        transactions: Annotated[list[ImportRow], Field(min_length=1, max_length=MAX_IMPORT_ROWS)],
        dry_run: bool = True,
        include_possible_duplicates: bool = False,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=not dry_run) as (db, principal):
                return _run_import(
                    db,
                    principal.actor,
                    account_id,
                    transactions,
                    dry_run=dry_run,
                    include_possible_duplicates=include_possible_duplicates,
                )

        return run_mcp_tool(work)
