"""Transaction search, CRUD, batch categorization, and transfer pairing MCP tools."""
from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from mcp.server import MCPServer
from mcp.types import ToolAnnotations
from sqlalchemy import func, select

from app.api.transactions import (
    batch_categorize as api_batch_categorize,
    create_transaction as api_create_transaction,
    delete_transaction as api_delete_transaction,
    get_transaction as api_get_transaction,
    link_transfer_pair as api_link_transfer,
    query_transactions,
    search_condition,
    tag_condition,
    unlink_transfer_pair as api_unlink_transfer,
    update_transaction as api_update_transaction,
)
from app.core.money import from_cents, to_cents
from app.core.period_lock import PeriodClosedError, locked_before
from app.mcp.context import mcp_db_session, run_mcp_tool, serialize_value
from app.mcp.tools.tags import resolve_tags
from app.models.transaction import Transaction, TransactionSplit, TransactionStatus
from app.schemas.transaction import (
    BatchCategorizeRequest,
    TransactionCreate,
    TransactionResponse,
    TransactionSplitCreate,
    TransactionUpdate,
    TransferLinkRequest,
)
from app.services import receipts, tags as tag_service
from app.services.categorization.transfer_matcher import link_offsetting_transfers
from app.services.ledger.transactions import moves_reconciled_money

READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)
WRITE_SAFE = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=False, openWorldHint=False)
# Changes existing values in place, so it isn't "only additive".
WRITE_OVERWRITES = ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=True, openWorldHint=False)
WRITE_DESTRUCTIVE = ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=False, openWorldHint=False)


def _parse_dt(value: str | None) -> datetime | None:
    if not value:
        return None
    cleaned = value.strip()
    if len(cleaned) == 10:
        return datetime.fromisoformat(f"{cleaned}T00:00:00")
    return datetime.fromisoformat(cleaned.replace("Z", "+00:00")).replace(tzinfo=None)


def register_transaction_tools(mcp: MCPServer) -> None:
    @mcp.tool(
        name="search_transactions",
        description="Search and filter visible ledger transactions with pagination and matching sum. Expenses are negative, income is positive. search matches payees, notes, amounts and the text of attached receipts (which is never returned). tag is a tag name or id.",
        annotations=READ_ONLY,
    )
    def search_transactions(
        start_date: str | None = None,
        end_date: str | None = None,
        account_id: str | None = None,
        category_id: str | None = None,
        member_id: str | None = None,
        search: str | None = None,
        uncategorized_only: bool | None = None,
        min_amount: float | None = None,
        max_amount: float | None = None,
        tag: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session() as (db, _principal):
                page_size = max(1, min(limit, 100))
                start_row = max(0, offset)
                start_dt = _parse_dt(start_date)
                end_dt = _parse_dt(end_date)
                if end_date and len(end_date.strip()) == 10 and end_dt is not None:
                    end_dt = end_dt.replace(hour=23, minute=59, second=59)

                tag_id = resolve_tags(db, [tag])[0] if tag else None

                rows, total = query_transactions(
                    db,
                    account_id=account_id,
                    category_id=category_id,
                    assigned_member_id=member_id,
                    start_date=start_dt,
                    end_date=end_dt,
                    status=None,
                    search=search,
                    is_uncategorized=True if uncategorized_only else None,
                    min_amount=min_amount,
                    max_amount=max_amount,
                    tag_id=tag_id,
                    sort_by="transaction_date",
                    sort_order="desc",
                    offset=start_row,
                    limit=page_size,
                )

                # Compute exact minor-unit sum across matching rows.
                sum_q = db.query(func.coalesce(func.sum(Transaction.amount_cents), 0))
                if account_id:
                    sum_q = sum_q.filter(Transaction.account_id == account_id)
                if member_id:
                    if member_id == "unassigned":
                        sum_q = sum_q.filter(Transaction.is_unassigned())
                    else:
                        sum_q = sum_q.filter(Transaction.assigned_member_id == member_id)
                if start_dt:
                    sum_q = sum_q.filter(Transaction.transaction_date >= start_dt)
                if end_dt:
                    sum_q = sum_q.filter(Transaction.transaction_date <= end_dt)
                if category_id:
                    sum_q = sum_q.filter(
                        select(TransactionSplit.id)
                        .where(
                            TransactionSplit.transaction_id == Transaction.id,
                            TransactionSplit.category_id == category_id,
                        )
                        .exists()
                    )
                if uncategorized_only:
                    sum_q = sum_q.filter(
                        ~select(TransactionSplit.id)
                        .where(
                            TransactionSplit.transaction_id == Transaction.id,
                            TransactionSplit.category_id.isnot(None),
                        )
                        .exists()
                    )
                if min_amount is not None:
                    sum_q = sum_q.filter(Transaction.amount_cents >= to_cents(min_amount))
                if max_amount is not None:
                    sum_q = sum_q.filter(Transaction.amount_cents <= to_cents(max_amount))
                if tag_id:
                    sum_q = sum_q.filter(tag_condition(db, tag_id))
                if search:
                    sum_q = sum_q.filter(search_condition(db, search))
                matching_sum_cents = int(sum_q.scalar() or 0)

                tag_service.attach_labels(db, rows)
                items = serialize_value(rows, schema=TransactionResponse)
                return {
                    "items": items,
                    "total_count": total,
                    "matching_sum": float(from_cents(matching_sum_cents)),
                    # 1-based page containing the first returned row.
                    "page": start_row // page_size + 1,
                    "offset": start_row,
                    "limit": page_size,
                    "has_more": start_row + len(items) < total,
                }

        return run_mcp_tool(work)

    @mcp.tool(
        name="get_transaction",
        description="Get a single transaction, its splits, tags and the names, types and sizes of its receipts by ID.",
        annotations=READ_ONLY,
    )
    def get_transaction(transaction_id: str) -> dict[str, Any]:
        def work():
            with mcp_db_session() as (db, _principal):
                found = serialize_value(
                    api_get_transaction(transaction_id=transaction_id, db=db), schema=TransactionResponse
                )
                # What is attached, never the files themselves.
                found["receipts"] = [
                    {"filename": r.filename, "type": r.content_type, "size": r.size_bytes}
                    for r in receipts.list_for(db, transaction_id)
                ]
                return found

        return run_mcp_tool(work)

    @mcp.tool(
        name="create_transaction",
        description="Create a transaction (single or multi-split). Expenses are negative amounts, income is positive. Blocked in closed years. tags are names or ids; unknown names are refused unless create_missing_tags=true. Requires mcp:write.",
        annotations=WRITE_SAFE,
    )
    def create_transaction(
        account_id: str,
        transaction_date: str,
        raw_payee: str,
        amount: float,
        normalized_payee: str | None = None,
        currency: str = "CAD",
        status: str = "CLEARED",
        notes: str | None = None,
        assigned_member_id: str | None = None,
        category_id: str | None = None,
        splits: list[dict[str, Any]] | None = None,
        tags: list[str] | None = None,
        create_missing_tags: bool = False,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=True) as (db, _principal):
                dt = _parse_dt(transaction_date)
                if dt is None:
                    raise ValueError("transaction_date is required (ISO YYYY-MM-DD or datetime).")
                split_models: list[TransactionSplitCreate] | None = None
                if splits is not None:
                    split_models = [TransactionSplitCreate(**s) for s in splits]
                elif category_id:
                    split_models = [TransactionSplitCreate(category_id=category_id, amount=amount)]

                payload = TransactionCreate(
                    account_id=account_id,
                    transaction_date=dt,
                    raw_payee=raw_payee,
                    normalized_payee=normalized_payee,
                    amount=amount,
                    currency=currency.upper(),
                    status=TransactionStatus(status.upper()),
                    notes=notes,
                    assigned_member_id=assigned_member_id,
                    splits=split_models,
                    tag_ids=None if tags is None else resolve_tags(db, tags, create_missing=create_missing_tags),
                )
                return serialize_value(api_create_transaction(txn_in=payload, db=db), schema=TransactionResponse)

        return run_mcp_tool(work)

    @mcp.tool(
        name="update_transaction",
        description="Update fields, splits or tags on an existing transaction. Blocked in closed years. tags (names or ids) replaces every tag, [] removes them; unknown names are refused unless create_missing_tags=true. Changing the amount, date or account of a reconciled transaction only previews unless confirm=True: show the user the preview and set it once they agree; the transaction then stops being reconciled. Requires mcp:write.",
        annotations=WRITE_OVERWRITES,
    )
    def update_transaction(
        transaction_id: str,
        account_id: str | None = None,
        transaction_date: str | None = None,
        raw_payee: str | None = None,
        normalized_payee: str | None = None,
        amount: float | None = None,
        status: str | None = None,
        notes: str | None = None,
        assigned_member_id: str | None = None,
        splits: list[dict[str, Any]] | None = None,
        tags: list[str] | None = None,
        create_missing_tags: bool = False,
        confirm: bool = False,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=True) as (db, _principal):
                fields: dict[str, Any] = {}
                if account_id is not None:
                    fields["account_id"] = account_id
                if transaction_date is not None:
                    fields["transaction_date"] = _parse_dt(transaction_date)
                if raw_payee is not None:
                    fields["raw_payee"] = raw_payee
                if normalized_payee is not None:
                    fields["normalized_payee"] = normalized_payee
                if amount is not None:
                    fields["amount"] = amount
                if status is not None:
                    fields["status"] = TransactionStatus(status.upper())
                if notes is not None:
                    fields["notes"] = notes
                if assigned_member_id is not None:
                    fields["assigned_member_id"] = assigned_member_id
                if splits is not None:
                    fields["splits"] = [TransactionSplitCreate(**s) for s in splits]
                if not confirm:
                    # Asked before anything, such as a new tag, is saved.
                    current = api_get_transaction(transaction_id=transaction_id, db=db)
                    if moves_reconciled_money(db, current, fields):
                        return {
                            "updated": False,
                            "preview": serialize_value(current, schema=TransactionResponse),
                            "message": (
                                "This transaction has been reconciled with a statement. Changing its amount, "
                                "date or account means it is no longer reconciled. Call again with "
                                "confirm=True once the user agrees."
                            ),
                        }
                fields["confirm_reconciled"] = confirm
                if tags is not None:
                    fields["tag_ids"] = resolve_tags(db, tags, create_missing=create_missing_tags)
                return serialize_value(
                    api_update_transaction(
                        transaction_id=transaction_id,
                        txn_in=TransactionUpdate(**fields),
                        db=db,
                    ),
                    schema=TransactionResponse,
                )

        return run_mcp_tool(work)

    @mcp.tool(
        name="delete_transaction",
        description=(
            "Permanently delete a transaction and update its account balance. Blocked in closed years. "
            "Call with confirm=False to preview, show the user the transaction, and only call with "
            "confirm=True (requires mcp:write) once they agree."
        ),
        annotations=WRITE_DESTRUCTIVE,
    )
    def delete_transaction(transaction_id: str, confirm: bool = False) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=confirm) as (db, _principal):
                txn = api_get_transaction(transaction_id=transaction_id, db=db)
                boundary = locked_before(db)
                if boundary is not None and txn.transaction_date < boundary:
                    raise PeriodClosedError(boundary.year - 1)
                summary = serialize_value(txn, schema=TransactionResponse)
                if not confirm:
                    preview = {"deleted": False, "preview": summary}
                    if txn.status == TransactionStatus.RECONCILED:
                        preview["message"] = "This transaction has been reconciled with a statement."
                    return preview
                api_delete_transaction(transaction_id=transaction_id, db=db)
                return {"deleted": True, "transaction": summary}

        return run_mcp_tool(work)

    @mcp.tool(
        name="batch_categorize_transactions",
        description="Assign a category (and optional normalized payee) to multiple transactions at once and auto-learn rules. Replaces the category they already have. Skips closed years. Requires mcp:write.",
        annotations=WRITE_OVERWRITES,
    )
    def batch_categorize_transactions(
        transaction_ids: list[str],
        category_id: str,
        normalized_payee: str | None = None,
        create_rule: bool = True,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=True) as (db, _principal):
                req = BatchCategorizeRequest(
                    transaction_ids=transaction_ids,
                    category_id=category_id,
                    normalized_payee=normalized_payee,
                    create_rule=create_rule,
                )
                return api_batch_categorize(req=req, db=db)

        return run_mcp_tool(work)

    @mcp.tool(
        name="manage_transfer_link",
        description="Link two offsetting transactions as a transfer pair, unlink a transfer, or auto-detect transfer pairs across open years. Requires mcp:write.",
        annotations=WRITE_OVERWRITES,
    )
    def manage_transfer_link(
        action: Literal["link", "unlink", "detect"],
        transaction_id: str | None = None,
        counterpart_transaction_id: str | None = None,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=True) as (db, _principal):
                act = action.lower()
                if act == "detect":
                    return {"pairs_linked": link_offsetting_transfers(db)}
                if act == "link":
                    if not transaction_id or not counterpart_transaction_id:
                        raise ValueError("link requires both transaction_id and counterpart_transaction_id.")
                    return serialize_value(
                        api_link_transfer(
                            req=TransferLinkRequest(
                                source_transaction_id=transaction_id,
                                target_transaction_id=counterpart_transaction_id,
                            ),
                            db=db,
                        ),
                        schema=TransactionResponse,
                    )
                if act == "unlink":
                    if not transaction_id:
                        raise ValueError("unlink requires transaction_id.")
                    return serialize_value(
                        api_unlink_transfer(transaction_id=transaction_id, db=db),
                        schema=TransactionResponse,
                    )
                raise ValueError("action must be one of: link, unlink, detect.")

        return run_mcp_tool(work)
