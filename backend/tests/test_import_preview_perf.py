"""Import preview: set-based transfer matching gives the per-row answers in a constant number of queries."""
import random
from datetime import datetime, timedelta
from types import SimpleNamespace

from app.core.visibility import clear_viewer, set_viewer
from app.models.account import Account, AccountType
from app.models.household import HouseholdMember
from app.models.transaction import Transaction, TransactionSplit
from app.services.categorization.transfer_matcher import (
    annotate_in_batch_transfers,
    find_potential_transfers,
    find_potential_transfers_bulk,
)
from app.services.ingestion.csv_parser import parse_csv_content
from tests.b_query_counter import count_queries


def _account(db, name, acc_type=AccountType.CHECKING, visibility=None, owners=()):
    acc = Account(name=name, type=acc_type, visibility=visibility)
    acc.owners = list(owners)
    db.add(acc)
    db.flush()
    return acc


def _txn(db, account, when, cents, payee="X"):
    txn = Transaction(account_id=account.id, transaction_date=when, raw_payee=payee, amount_cents=cents)
    txn.splits.append(TransactionSplit(amount_cents=cents))
    db.add(txn)
    db.flush()
    return txn


def _as_tuple(match):
    return None if match is None else (match.account_id, match.account_name, match.transaction_id)


def _assert_parity(db, rows):
    expected = [_as_tuple(find_potential_transfers(db, acc, dt, amt)) for acc, dt, amt in rows]
    actual = [_as_tuple(m) for m in find_potential_transfers_bulk(db, rows)]
    assert actual == expected
    return actual


# ------------------------------------------------------------ bulk transfer matching


def test_bulk_transfer_matching_matches_per_row(db_session):
    db = db_session
    chq = _account(db, "Chequing")
    sav = _account(db, "Savings", AccountType.SAVINGS)
    visa = _account(db, "Visa", AccountType.CREDIT_CARD)
    base = datetime(2026, 3, 10)

    edge_in = _txn(db, sav, base + timedelta(days=3), 5000)  # exactly +3 days: inside
    _txn(db, sav, base + timedelta(days=3, seconds=1), 5100)  # just outside
    _txn(db, visa, base - timedelta(days=3), 2500)  # exactly -3 days: inside
    _txn(db, chq, base, 7500)  # same account as the row below: excluded
    _txn(db, sav, base + timedelta(days=1), 7500)  # ... so this one matches
    linked_a = _txn(db, sav, base, 9900)  # already paired: excluded
    linked_b = _txn(db, visa, base, -9900)
    linked_a.transfer_transaction_id = linked_b.id
    linked_b.transfer_transaction_id = linked_a.id
    # Several candidates for one amount: earliest, then lowest id, wins.
    for offset in (2, -1, -1, 0):
        _txn(db, visa, base + timedelta(days=offset), 1234)
    _txn(db, sav, base, -4200)  # opposite sign for an inflow row
    _txn(db, sav, base, 0)  # zero-amount rows match zero-amount transactions
    db.commit()

    rows = [
        (chq.id, base, -50.0),
        (chq.id, base, -51.0),
        (chq.id, base, -25.0),
        (chq.id, base, -75.0),
        (chq.id, base, -99.0),
        (chq.id, base, -12.34),
        ("__new__", base + timedelta(days=1), -12.34),
        (visa.id, base, -12.34),  # every candidate is in Visa itself
        (chq.id, base, 42.0),
        (chq.id, base, 0.0),
        (sav.id, base, -50.0),  # same account as the only candidate
        (chq.id, base + timedelta(days=30), -50.0),
        (chq.id, base - timedelta(days=30), -50.0),
    ]
    actual = _assert_parity(db, rows)
    assert actual[0] == (sav.id, "Savings", edge_in.id)
    assert actual[1] is None
    assert actual[3][0] == sav.id
    assert actual[4] is None
    assert actual[7] is None
    assert actual[10] is None
    assert find_potential_transfers_bulk(db, []) == []


def test_bulk_transfer_matching_randomised_parity(db_session):
    db = db_session
    accounts = [_account(db, f"Acct {i}") for i in range(4)]
    rng = random.Random(42)  # noqa: S311 - test data
    base = datetime(2026, 5, 1)
    for _ in range(150):
        _txn(
            db,
            rng.choice(accounts),
            base + timedelta(days=rng.randint(-10, 40), hours=rng.choice((0, 0, 12))),
            rng.choice((-1, 1)) * rng.choice((1000, 2000, 3050, 4999, 12345)),
        )
    db.commit()
    rows = [
        (
            rng.choice([a.id for a in accounts] + ["__new__"]),
            base + timedelta(days=rng.randint(-5, 35)),
            rng.choice((-1, 1)) * rng.choice((10.0, 20.0, 30.5, 49.99, 123.45, 7.77)),
        )
        for _ in range(200)
    ]
    actual = _assert_parity(db, rows)
    assert any(actual) and not all(actual)


def test_bulk_transfer_matching_respects_visibility(db_session):
    db = db_session
    alex, blair = HouseholdMember(name="Alex"), HouseholdMember(name="Blair")
    db.add_all([alex, blair])
    db.flush()
    chq = _account(db, "Joint chequing")
    secret = _account(db, "Alex Secret", AccountType.SAVINGS, visibility="PRIVATE", owners=[alex])
    joint = _account(db, "Joint savings", AccountType.SAVINGS)
    base = datetime(2026, 4, 2)
    _txn(db, secret, base, 8000)
    _txn(db, joint, base + timedelta(days=2), 8000)
    db.commit()
    rows = [(chq.id, base, -80.0)]

    try:
        set_viewer(blair.id, unrestricted=False)
        assert _assert_parity(db, rows)[0][1] == "Joint savings"
        set_viewer(alex.id, unrestricted=False)
        assert _assert_parity(db, rows)[0][1] == "Alex Secret"
    finally:
        clear_viewer()


# ------------------------------------------------------------ in-batch annotation


def _annotate_reference(items, account_labels, window_days=3):
    """The former nested-loop implementation, kept to check the bucketed one."""
    from app.core.money import to_cents

    parsed_meta = []
    for idx, item in enumerate(items):
        key = getattr(item, "source_account_key", None)
        cents = to_cents(getattr(item, "amount", 0.0))
        if not key or cents == 0:
            continue
        try:
            dt = datetime.strptime(str(item.transaction_date)[:10], "%Y-%m-%d")
        except ValueError:
            continue
        parsed_meta.append((idx, key, dt, cents))

    paired = set()
    for pos, (idx_a, key_a, dt_a, cents_a) in enumerate(parsed_meta):
        if idx_a in paired or cents_a >= 0:
            continue
        for idx_b, key_b, dt_b, cents_b in parsed_meta[pos + 1 :]:
            if idx_b in paired or key_a == key_b:
                continue
            if cents_a == -cents_b and abs((dt_a - dt_b).days) <= window_days:
                a, b = items[idx_a], items[idx_b]
                if not a.potential_transfer_account_name:
                    a.potential_transfer_account_name = account_labels.get(key_b)
                    if not a.potential_transfer_account_id and b.account_id:
                        a.potential_transfer_account_id = b.account_id
                if not b.potential_transfer_account_name:
                    b.potential_transfer_account_name = account_labels.get(key_a)
                    if not b.potential_transfer_account_id and a.account_id:
                        b.potential_transfer_account_id = a.account_id
                paired.add(idx_a)
                paired.add(idx_b)
                break


def _items(rng, n):
    keys = ["chq", "sav", "visa", None]
    out = []
    for _ in range(n):
        key = rng.choice(keys)
        preset = rng.random() < 0.1
        out.append(
            SimpleNamespace(
                source_account_key=key,
                amount=rng.choice((-1, 1)) * rng.choice((0.0, 10.0, 25.5, 100.0, 7.01)),
                transaction_date=(datetime(2026, 1, 1) + timedelta(days=rng.randint(0, 20))).strftime("%Y-%m-%d")
                if rng.random() > 0.03
                else "not-a-date",
                account_id=None if key is None or rng.random() < 0.3 else f"id-{key}",
                potential_transfer_account_name="Preset" if preset else None,
                potential_transfer_account_id="preset-id" if preset and rng.random() < 0.5 else None,
            )
        )
    return out


def test_in_batch_annotation_matches_nested_loop():
    labels = {"chq": "Chequing", "sav": "Savings", "visa": "Visa"}
    for seed in range(40):
        expected = _items(random.Random(seed), 120)  # noqa: S311 - test data
        actual = _items(random.Random(seed), 120)  # noqa: S311 - test data
        _annotate_reference(expected, labels)
        annotate_in_batch_transfers(actual, labels)
        assert [vars(i) for i in actual] == [vars(i) for i in expected], seed


# ------------------------------------------------------------ query counts


def _csv(rows: int) -> str:
    lines = ["Date,Description,Amount"]
    for i in range(rows):
        day = 1 + i % 28
        lines.append(f"2026-02-{day:02d},MERCHANT {i % 37} PURCHASE,-{10 + i}.{i % 100:02d}")
    return "\n".join(lines) + "\n"


def test_csv_preview_query_count_does_not_grow_with_rows(db_session):
    db = db_session
    chq = _account(db, "Chequing")
    sav = _account(db, "Savings", AccountType.SAVINGS)
    _txn(db, sav, datetime(2026, 2, 3), 1101)  # a transfer candidate for row 1
    db.commit()
    # Warm up: the first preview after a commit also reloads the expired
    # account and the closed-year boundary, which are then cached.
    parse_csv_content(db, chq.id, _csv(3), "warmup.csv")

    counts = []
    for n in (10, 200):
        with count_queries(db) as statements:
            preview = parse_csv_content(db, chq.id, _csv(n), f"rows{n}.csv")
        assert preview.total_parsed == n
        counts.append(len(statements))
    assert counts[0] == counts[1], counts
    assert preview.items[1].potential_transfer_account_name == "Savings"
