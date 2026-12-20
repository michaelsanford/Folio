"""Tests for multi-file commit attribution, chunked commits, and possible duplicates."""
from __future__ import annotations

import io
from datetime import datetime

from app.models.account import Account
from app.models.statement_file import StatementFile
from app.models.transaction import Transaction, TransactionSplit
from app.services.ingestion.deduplication import generate_transaction_hash


def test_multi_file_commit_attributes_per_item_statement_file_id(client, db_session, sample_checking_account):
    csv_a = b"Date,Description,Amount\n2026-09-01,SHOP A,-10.00\n2026-09-02,SHOP B,-20.00\n"
    csv_b = b"Date,Description,Amount\n2026-09-03,SHOP C,-30.00\n"

    prev_a = client.post(
        "/api/ingestion/upload-preview",
        data={"account_id": sample_checking_account.id},
        files={"file": ("a.csv", io.BytesIO(csv_a), "text/csv")},
    ).json()
    prev_b = client.post(
        "/api/ingestion/upload-preview",
        data={"account_id": sample_checking_account.id},
        files={"file": ("b.csv", io.BytesIO(csv_b), "text/csv")},
    ).json()

    items = [
        {
            "transaction_date": it["transaction_date"],
            "raw_payee": it["raw_payee"],
            "normalized_payee": it["normalized_payee"],
            "amount": it["amount"],
            "import_hash": it["import_hash"],
            "statement_file_id": prev_a["file_id"],
        }
        for it in prev_a["items"]
    ] + [
        {
            "transaction_date": it["transaction_date"],
            "raw_payee": it["raw_payee"],
            "normalized_payee": it["normalized_payee"],
            "amount": it["amount"],
            "import_hash": it["import_hash"],
            "statement_file_id": prev_b["file_id"],
        }
        for it in prev_b["items"]
    ]

    resp = client.post(
        "/api/ingestion/commit",
        json={"account_id": sample_checking_account.id, "items": items},
    )
    assert resp.status_code == 200
    assert resp.json()["committed_count"] == 3

    db_session.expire_all()
    sf_a = db_session.query(StatementFile).filter(StatementFile.id == prev_a["file_id"]).first()
    sf_b = db_session.query(StatementFile).filter(StatementFile.id == prev_b["file_id"]).first()
    assert sf_a.transaction_count == 2
    assert sf_b.transaction_count == 1
    assert db_session.query(Transaction).filter(Transaction.statement_file_id == sf_a.id).count() == 2
    assert db_session.query(Transaction).filter(Transaction.statement_file_id == sf_b.id).count() == 1


def test_chunked_commit_returns_source_account_key_and_reuses_created_accounts(client, db_session):
    # Chunk 1 creates Chequing (*1111) and Visa (*2222)
    chunk1 = client.post(
        "/api/ingestion/commit",
        json={
            "auto_detect_transfers": True,
            "accounts": [
                {
                    "source_account_key": "acct_chq",
                    "name": "RBC Chequing (*1111)",
                    "type": "CHECKING",
                    "institution": "Royal Bank of Canada (RBC)",
                    "account_number_mask": "*1111",
                    "currency": "CAD",
                },
                {
                    "source_account_key": "acct_visa",
                    "name": "RBC Visa (*2222)",
                    "type": "CREDIT_CARD",
                    "institution": "Royal Bank of Canada (RBC)",
                    "account_number_mask": "*2222",
                    "currency": "CAD",
                },
            ],
            "items": [
                {
                    "transaction_date": "2026-10-01",
                    "raw_payee": "PAYROLL",
                    "normalized_payee": "Payroll",
                    "amount": 1000.00,
                    "import_hash": "chunk_h1",
                    "source_account_key": "acct_chq",
                },
                {
                    "transaction_date": "2026-10-05",
                    "raw_payee": "VISA PAYMENT",
                    "normalized_payee": "Visa Payment",
                    "amount": -250.00,
                    "import_hash": "chunk_h2",
                    "source_account_key": "acct_chq",
                },
            ],
        },
    )
    assert chunk1.status_code == 200
    data1 = chunk1.json()
    assert data1["accounts_created_count"] == 1
    assert data1["accounts"][0]["source_account_key"] == "acct_chq"
    chq_id = data1["accounts"][0]["account_id"]

    # Chunk 2 reuses created Chequing ID and creates Visa (*2222) with offsetting payment
    chunk2 = client.post(
        "/api/ingestion/commit",
        json={
            "auto_detect_transfers": True,
            "accounts": [
                {
                    "source_account_key": "acct_chq",
                    "existing_account_id": chq_id,
                    "type": "CHECKING",
                    "currency": "CAD",
                },
                {
                    "source_account_key": "acct_visa",
                    "name": "RBC Visa (*2222)",
                    "type": "CREDIT_CARD",
                    "institution": "Royal Bank of Canada (RBC)",
                    "account_number_mask": "*2222",
                    "currency": "CAD",
                },
            ],
            "items": [
                {
                    "transaction_date": "2026-10-06",
                    "raw_payee": "PAYMENT THANK YOU",
                    "normalized_payee": "Payment Thank You",
                    "amount": 250.00,
                    "import_hash": "chunk_h3",
                    "source_account_key": "acct_visa",
                },
            ],
        },
    )
    assert chunk2.status_code == 200
    data2 = chunk2.json()
    assert data2["accounts_created_count"] == 1
    assert data2["transfers_linked_count"] == 1
    assert data2["accounts"][0]["source_account_key"] == "acct_visa"
    assert db_session.query(Account).count() == 2


def test_possible_duplicate_detection_respects_counts_and_excludes_exact_matches(
    client, db_session, sample_checking_account
):
    # Existing transaction imported earlier (e.g. from CSV)
    existing_exact_hash = generate_transaction_hash(
        sample_checking_account.id, "2026-11-01", -12.50, "EXACT CAFE"
    )
    tx_exact = Transaction(
        account_id=sample_checking_account.id,
        transaction_date=datetime(2026, 11, 1),
        raw_payee="EXACT CAFE",
        normalized_payee="Exact Cafe",
        amount=-12.50,
        currency="CAD",
        import_hash=existing_exact_hash,
    )
    tx_exact.splits.append(TransactionSplit(amount=-12.50))

    tx_csv = Transaction(
        account_id=sample_checking_account.id,
        transaction_date=datetime(2026, 11, 10),
        raw_payee="AMAZON.COM.CA",
        normalized_payee="Amazon",
        amount=-45.80,
        currency="CAD",
        import_hash=generate_transaction_hash(
            sample_checking_account.id, "2026-11-10", -45.80, "AMAZON.COM.CA"
        ),
    )
    tx_csv.splits.append(TransactionSplit(amount=-45.80))

    db_session.add_all([tx_exact, tx_csv])
    db_session.commit()

    # Upload PDF/CSV with:
    # 1) Exact match for EXACT CAFE -> is_duplicate=True
    # 2) Different wording on same date/amount as EXACT CAFE -> must NOT be flagged (tx_exact already consumed)
    # 3) First AMAZON row (different payee wording) -> is_possible_duplicate=True
    # 4) Second AMAZON row (same date/amount) -> must NOT be flagged (only 1 existing tx_csv)
    csv_data = (
        "Date,Description,Amount\n"
        "2026-11-01,EXACT CAFE,-12.50\n"
        "2026-11-01,EXACT CAFE BRANCH 2,-12.50\n"
        "2026-11-10,AMAZON.COM.CA WWW.AMAZON.CA ON,-45.80\n"
        "2026-11-10,AMAZON MARKETPLACE,-45.80\n"
    ).encode("utf-8")

    resp = client.post(
        "/api/ingestion/upload-preview",
        data={"account_id": sample_checking_account.id},
        files={"file": ("overlap.csv", io.BytesIO(csv_data), "text/csv")},
    )
    assert resp.status_code == 200
    preview = resp.json()
    assert preview["duplicates_count"] == 1
    assert preview["possible_duplicates_count"] == 1
    assert preview["new_count"] == 3  # exact duplicate excluded; possible duplicate stays counted as new

    items = preview["items"]
    assert items[0]["is_duplicate"] is True
    assert items[0]["is_possible_duplicate"] is False

    assert items[1]["is_duplicate"] is False
    assert items[1]["is_possible_duplicate"] is False

    assert items[2]["is_duplicate"] is False
    assert items[2]["is_possible_duplicate"] is True
    assert items[2]["possible_duplicate_payee"] == "Amazon"

    assert items[3]["is_duplicate"] is False
    assert items[3]["is_possible_duplicate"] is False
