"""Labels on transactions.

Every query is filtered by the household, and links are seen with their
transaction (core/visibility.py). Closed years lock the links (core/period_lock).
"""
from __future__ import annotations

import unicodedata
from collections.abc import Iterable, Sequence

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.batching import delete_in_batches
from app.core.household import current_household_id
from app.core.period_lock import locked_before, open_period
from app.core.visibility import unrestricted
from app.models.receipt import Receipt
from app.models.tag import Tag, TransactionTag
from app.models.transaction import Transaction

MAX_NAME = 50
MAX_PER_TRANSACTION = 20
_MAX_KEY = 100
_IN_CHUNK = 1000


class TagError(Exception):
    """A request the tags refuse; routers turn it into an HTTP error."""

    def __init__(self, status_code: int, detail):
        self.status_code = status_code
        self.detail = detail
        super().__init__(detail["message"] if isinstance(detail, dict) else detail)


def clean_name(name: str) -> tuple[str, str]:
    """``(name, name_key)``: spaces collapsed; the key also ignores case."""
    text = " ".join(name.split())
    text = "".join(c for c in text if unicodedata.category(c) != "Cc")
    if not text:
        raise TagError(422, "Give the tag a name.")
    key = text.casefold()
    if len(text) > MAX_NAME or len(key) > _MAX_KEY:
        raise TagError(422, f"A tag name can be at most {MAX_NAME} characters.")
    return text, key


def _scoped(db: Session):
    return select(Tag).where(Tag.household_id == current_household_id(db))


def list_tags(db: Session) -> list[Tag]:
    return list(db.scalars(_scoped(db).order_by(Tag.name_key, Tag.id)))


def get_tag(db: Session, tag_id: str) -> Tag:
    tag = db.scalars(_scoped(db).where(Tag.id == tag_id)).first()
    if tag is None:
        raise TagError(404, "Tag not found")
    return tag


def find_by_name(db: Session, name_key: str) -> Tag | None:
    return db.scalars(_scoped(db).where(Tag.name_key == name_key)).first()


def transaction_counts(db: Session, tag_id: str | None = None) -> dict[str, int]:
    """Transactions per tag that the viewer can see, in one grouped query."""
    query = select(TransactionTag.tag_id, func.count(TransactionTag.id)).where(
        TransactionTag.household_id == current_household_id(db)
    )
    if tag_id is not None:
        query = query.where(TransactionTag.tag_id == tag_id)
    return dict(db.execute(query.group_by(TransactionTag.tag_id)).all())


def _clash(tag: Tag) -> TagError:
    return TagError(
        409,
        {"code": "tag_exists", "message": f"A tag called \u201c{tag.name}\u201d already exists.", "tag_id": tag.id},
    )


def _commit_named(db: Session, name_key: str) -> None:
    try:
        db.commit()
    except IntegrityError:
        # Someone saved the same name a moment ago.
        db.rollback()
        other = find_by_name(db, name_key)
        if other is None:
            raise
        raise _clash(other) from None


def create_tag(db: Session, name: str, color: str | None = None) -> Tag:
    text, key = clean_name(name)
    other = find_by_name(db, key)
    if other is not None:
        raise _clash(other)
    tag = Tag(household_id=current_household_id(db), name=text, name_key=key, color=color)
    db.add(tag)
    _commit_named(db, key)
    return tag


def update_tag(db: Session, tag_id: str, changes: dict) -> Tag:
    tag = get_tag(db, tag_id)
    key = tag.name_key
    if changes.get("name") is not None:
        text, key = clean_name(changes["name"])
        other = find_by_name(db, key)
        if other is not None and other.id != tag.id:
            raise _clash(other)
        tag.name, tag.name_key = text, key
    if "color" in changes:
        tag.color = changes["color"]
    _commit_named(db, key)
    return tag


def delete_tag(db: Session, tag_id: str) -> None:
    """Take the tag off every transaction, then delete it.

    Reaches rows the person can't see. Refused while a closed year uses it, as
    deleting a category is. Links go in batches, so running it again after a
    failure finishes the job.
    """
    tag = get_tag(db, tag_id)
    household = tag.household_id
    with unrestricted():
        boundary = locked_before(db)
        if boundary is not None:
            locked = db.scalar(
                select(TransactionTag.id)
                .join(Transaction, TransactionTag.transaction_id == Transaction.id)
                .where(
                    TransactionTag.household_id == household,
                    TransactionTag.tag_id == tag_id,
                    Transaction.transaction_date < boundary,
                )
                .limit(1)
            )
            if locked is not None:
                year = boundary.year - 1
                raise TagError(
                    409,
                    {
                        "code": "period_closed",
                        "message": (
                            f"Transactions through {year} are closed and some use this tag, "
                            "so it can't be deleted. An owner can reopen the year."
                        ),
                        "year": year,
                    },
                )
        delete_in_batches(
            db, TransactionTag, TransactionTag.household_id == household, TransactionTag.tag_id == tag_id
        )
        db.delete(tag)
        db.commit()


# --------------------------------------------------------------- on transactions


def require_tags(db: Session, tag_ids: Iterable[str]) -> list[str]:
    """``tag_ids`` without repeats, all of them tags of this household."""
    wanted = list(dict.fromkeys(tag_ids))
    if wanted:
        found = set(db.scalars(_scoped(db).with_only_columns(Tag.id).where(Tag.id.in_(wanted))))
        if len(found) != len(wanted):
            raise TagError(422, "A tag doesn't exist. Choose another tag.")
    return wanted


def links_for(db: Session, transaction_ids: Sequence[str]) -> list[TransactionTag]:
    return list(
        db.scalars(
            select(TransactionTag).where(
                TransactionTag.household_id == current_household_id(db),
                TransactionTag.transaction_id.in_(transaction_ids),
            )
        )
    )


def change_tags(
    db: Session, transaction_ids: Sequence[str], add: Sequence[str] = (), remove: Sequence[str] = ()
) -> None:
    """Add and remove tags on visible transactions; repeating it changes nothing.

    Through ORM objects, so the closed-year lock sees every link. The caller commits.
    """
    household = current_household_id(db)
    held: dict[str, dict[str, TransactionTag]] = {}
    for link in links_for(db, transaction_ids):
        held.setdefault(link.transaction_id, {})[link.tag_id] = link
    for transaction_id in transaction_ids:
        mine = held.get(transaction_id, {})
        for tag_id in remove:
            if tag_id in mine:
                db.delete(mine[tag_id])
        for tag_id in add:
            if tag_id not in mine:
                db.add(TransactionTag(household_id=household, transaction_id=transaction_id, tag_id=tag_id))


def set_tags(db: Session, transaction_id: str, tag_ids: Sequence[str]) -> None:
    """Make these the transaction's tags. The caller commits."""
    wanted = require_tags(db, tag_ids)
    held = {link.tag_id for link in links_for(db, [transaction_id])}
    change_tags(db, [transaction_id], add=wanted, remove=list(held - set(wanted)))


def refuse_over_limit(
    db: Session, transaction_ids: Sequence[str], add: Sequence[str], remove: Sequence[str]
) -> None:
    """Refuse, before anything changes, a bulk add that would overfill a transaction."""
    if not add:
        return
    for start in range(0, len(transaction_ids), _IN_CHUNK):
        held: dict[str, set[str]] = {}
        # Rows in a closed year are left as they are, so they don't count.
        chunk = transaction_ids[start : start + _IN_CHUNK]
        editable = db.scalars(select(Transaction.id).where(Transaction.id.in_(chunk), open_period(db))).all()
        for link in links_for(db, editable):
            held.setdefault(link.transaction_id, set()).add(link.tag_id)
        for tags in held.values():
            if len((tags - set(remove)) | set(add)) > MAX_PER_TRANSACTION:
                raise TagError(422, f"A transaction can have at most {MAX_PER_TRANSACTION} tags.")


def attach_labels(db: Session, transactions: Sequence[Transaction]) -> None:
    """Set ``tags`` and ``receipt_count`` on loaded transactions, two queries a page.

    Only for transactions loaded through the visibility filter: their ids are
    already known to be visible, so the queries here don't repeat the check.
    """
    if not transactions:
        return
    household = current_household_id(db)
    ids = [t.id for t in transactions]
    with unrestricted():
        tags: dict[str, list] = {}
        rows = db.execute(
            select(TransactionTag.transaction_id, Tag.id, Tag.name, Tag.color)
            .join(Tag, Tag.id == TransactionTag.tag_id)
            .where(
                TransactionTag.household_id == household,
                Tag.household_id == household,
                TransactionTag.transaction_id.in_(ids),
            )
            .order_by(Tag.name_key, Tag.id)
        )
        for transaction_id, tag_id, name, color in rows:
            tags.setdefault(transaction_id, []).append({"id": tag_id, "name": name, "color": color})
        receipts = dict(
            db.execute(
                select(Receipt.transaction_id, func.count(Receipt.id))
                .where(Receipt.household_id == household, Receipt.transaction_id.in_(ids))
                .group_by(Receipt.transaction_id)
            ).all()
        )
    for txn in transactions:
        txn.tags = tags.get(txn.id, [])
        txn.receipt_count = receipts.get(txn.id, 0)
