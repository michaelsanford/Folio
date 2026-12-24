import hashlib
from datetime import datetime
from sqlalchemy.orm import Session
from app.core.money import to_cents
from app.models.transaction import Transaction

# Comfortably below SQLite's bound-parameter limit.
_IN_CHUNK = 500


def generate_transaction_hash(
    account_id: str,
    date_str: str,
    amount: float,
    raw_payee: str,
    ordinal: int = 0,
) -> str:
    """
    Generates a deterministic SHA-256 fingerprint for deduplication.
    The amount is keyed on exact integer cents so the fingerprint cannot vary
    with float representation.

    ``ordinal`` distinguishes repeated identical rows (same date, amount and
    payee) within one statement. Ordinal 0 produces exactly the historical
    fingerprint, so rows imported before ordinals existed still de-duplicate;
    the n-th repeat (n >= 1) appends ``|n``.
    """
    # Only as much of the payee as is saved, so a re-keyed row matches its preview.
    saved = raw_payee.strip()[: Transaction.raw_payee.type.length]
    normalized_payee = "".join(c for c in saved.lower() if c.isalnum())
    # Exact integer cents: f"{amount:.2f}" could render the same economic amount
    # two different ways depending on float representation, which would let a
    # duplicate row slip past the fingerprint.
    normalized_amount = str(to_cents(amount))
    # Standardize date to YYYY-MM-DD
    if "T" in date_str:
        date_str = date_str.split("T")[0]

    payload = f"{account_id}|{date_str}|{normalized_amount}|{normalized_payee}"
    if ordinal:
        payload = f"{payload}|{ordinal}"
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def check_existing_duplicates(db: Session, account_id: str, import_hashes: list[str]) -> set[str]:
    """
    Given a list of import hashes, queries the database to find which hashes already exist.
    Returns a set of existing hashes. Batched ``IN`` lookups, served by the
    (account_id, import_hash) index.
    """
    unique = list(dict.fromkeys(h for h in import_hashes if h))
    if not unique:
        return set()

    found: set[str] = set()
    for i in range(0, len(unique), _IN_CHUNK):
        rows = (
            db.query(Transaction.import_hash)
            .filter(
                Transaction.account_id == account_id,
                Transaction.import_hash.in_(unique[i : i + _IN_CHUNK]),
            )
            .all()
        )
        found.update(row[0] for row in rows if row[0])
    return found


def find_possible_duplicates(
    db: Session,
    account_id: str,
    items: list,
    exact_matched_hashes: set[str] | None = None,
) -> dict[int, str]:
    """Flag non-exact-duplicate items matching an existing row on ``(account_id, date, amount_cents)``.

    Uses a constant number of batched queries (1 per 500 distinct amounts).
    Returns ``{item_index: existing_payee_label}`` respecting occurrence counts
    so one existing purchase only flags one incoming row.
    """
    candidates: list[tuple[int, str, int, datetime]] = []
    for idx, item in enumerate(items):
        if item.is_duplicate:
            continue
        raw_date = (item.transaction_date or "")[:10]
        try:
            dt = datetime.strptime(raw_date, "%Y-%m-%d")
        except ValueError:
            continue
        candidates.append((idx, raw_date, to_cents(item.amount), dt))

    if not candidates:
        return {}

    min_dt = min(c[3] for c in candidates)
    max_dt = max(c[3] for c in candidates).replace(hour=23, minute=59, second=59, microsecond=999999)
    distinct_cents = sorted({c[2] for c in candidates})
    excluded = exact_matched_hashes or set()

    buckets: dict[tuple[str, int], list[str]] = {}
    for i in range(0, len(distinct_cents), _IN_CHUNK):
        rows = (
            db.query(
                Transaction.transaction_date,
                Transaction.amount_cents,
                Transaction.normalized_payee,
                Transaction.raw_payee,
                Transaction.import_hash,
            )
            .filter(
                Transaction.account_id == account_id,
                Transaction.transaction_date >= min_dt,
                Transaction.transaction_date <= max_dt,
                Transaction.amount_cents.in_(distinct_cents[i : i + _IN_CHUNK]),
            )
            .order_by(Transaction.transaction_date.asc(), Transaction.id.asc())
            .all()
        )
        for txn_date, cents, norm_payee, raw_payee, imp_hash in rows:
            if imp_hash and imp_hash in excluded:
                continue
            key = (txn_date.strftime("%Y-%m-%d"), int(cents))
            label = (norm_payee or raw_payee or "").strip()
            buckets.setdefault(key, []).append(label)

    matches: dict[int, str] = {}
    for idx, iso_date, cents, _ in candidates:
        bucket = buckets.get((iso_date, cents))
        if bucket:
            matches[idx] = bucket.pop(0)
    return matches


def apply_possible_duplicates(
    db: Session,
    items: list,
    exact_hashes_by_account: dict[str, set[str]] | None = None,
) -> int:
    """Populate ``is_possible_duplicate`` and ``possible_duplicate_payee`` on preview items."""
    grouped: dict[str, list[tuple[int, object]]] = {}
    for idx, item in enumerate(items):
        if item.is_duplicate or not item.account_id:
            continue
        grouped.setdefault(item.account_id, []).append((idx, item))

    total = 0
    excluded_map = exact_hashes_by_account or {}
    for account_id, entries in grouped.items():
        subset = [item for _, item in entries]
        matches = find_possible_duplicates(
            db,
            account_id,
            subset,
            exact_matched_hashes=excluded_map.get(account_id),
        )
        for local_idx, payee in matches.items():
            orig_item = entries[local_idx][1]
            orig_item.is_possible_duplicate = True
            orig_item.possible_duplicate_payee = payee
            total += 1
    return total
