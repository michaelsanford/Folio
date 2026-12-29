"""The ledger as a CSV file for a spreadsheet."""
from __future__ import annotations

import csv
import io
from collections.abc import Iterator, Sequence

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.core.household import current_household_id
from app.core.money import from_cents
from app.models.account import Account
from app.models.household import HouseholdMember
from app.models.receipt import Receipt
from app.models.transaction import Transaction, TransactionSplit
from app.services import tags

HEADER = (
    "Date", "Account", "Payee", "Bank text", "Amount", "Currency",
    "Category", "Person", "Tags", "Notes", "Status", "Transaction ID", "Receipts",
)
BATCH = 500
_BOM = "\ufeff".encode("utf-8")
_FORMULA_STARTS = ("=", "+", "-", "@", "\t", "\r")


class ExportTooLargeError(Exception):
    """The file would pass the size a download may have."""


def _text(value: str | None) -> str:
    """A text cell a spreadsheet shows as typed instead of running as a formula."""
    text = value or ""
    return f"'{text}" if text.lstrip(" ").startswith(_FORMULA_STARTS) else text


def _rows(
    txn: Transaction, accounts: dict[str, str], members: dict[str, str], receipts: str
) -> Iterator[list[str]]:
    """One row per split, so that summing by category is right."""
    labels = "; ".join(tag["name"] for tag in txn.tags)
    for split in txn.splits or [None]:
        category = split.category if split is not None else None
        notes = " | ".join(part for part in (txn.notes, split.memo if split is not None else None) if part)
        yield [
            txn.transaction_date.date().isoformat(),
            _text(accounts.get(txn.account_id)),
            _text(txn.normalized_payee or txn.raw_payee),
            _text(txn.raw_payee),
            str(from_cents(split.amount_cents if split is not None else txn.amount_cents)),
            _text(txn.currency),
            _text(category.name if category is not None else None),
            _text(members.get(txn.assigned_member_id)),
            _text(labels),
            _text(notes),
            txn.status.value.title(),
            txn.id,
            _text(receipts),
        ]


def _encode(rows) -> bytes:
    buffer = io.StringIO()
    csv.writer(buffer, lineterminator="\r\n").writerows(rows)
    return buffer.getvalue().encode("utf-8")


def _batch(db: Session, ids: Sequence[str]) -> list[Transaction]:
    """The transactions with these ids, in this order, with what their rows show."""
    found = (
        db.query(Transaction)
        .options(selectinload(Transaction.splits).joinedload(TransactionSplit.category))
        .filter(Transaction.id.in_(ids))
        .all()
    )
    tags.attach_labels(db, found)
    by_id = {txn.id: txn for txn in found}
    return [by_id[i] for i in ids if i in by_id]


def _receipt_names(db: Session, transactions: Sequence[Transaction]) -> dict[str, str]:
    """Each transaction's receipt file names, in one query."""
    found = db.execute(
        select(Receipt.transaction_id, Receipt.filename)
        .where(
            Receipt.household_id == current_household_id(db),
            Receipt.transaction_id.in_([txn.id for txn in transactions]),
        )
        .order_by(Receipt.created_at, Receipt.id)
    )
    names: dict[str, list[str]] = {}
    for transaction_id, filename in found:
        names.setdefault(transaction_id, []).append(filename)
    return {transaction_id: "; ".join(each) for transaction_id, each in names.items()}


def csv_file(db: Session, ids: Sequence[str], max_bytes: int) -> bytes:
    """UTF-8 with a byte order mark, for the transactions in the order given.

    ``ids`` must come from a visibility-filtered query.
    """
    accounts = dict(db.execute(select(Account.id, Account.name).select_from(Account)).all())
    members = dict(db.execute(select(HouseholdMember.id, HouseholdMember.name)).all())
    out = bytearray(_BOM + _encode([HEADER]))
    for start in range(0, len(ids), BATCH):
        batch = _batch(db, ids[start : start + BATCH])
        receipts = _receipt_names(db, batch)
        for txn in batch:
            out += _encode(_rows(txn, accounts, members, receipts.get(txn.id, "")))
        if len(out) > max_bytes:
            raise ExportTooLargeError
    if len(out) > max_bytes:
        raise ExportTooLargeError
    return bytes(out)
