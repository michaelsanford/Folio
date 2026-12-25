"""Whole-vault export to SQLite and import into an empty database."""
import sqlite3
from datetime import datetime

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.archive_store import compress_file, decompress_file
from app.core.database import Base
from app.models.account import Account, AccountType
from app.models.category import Category
from app.models.transaction import Transaction, TransactionSplit
from app.services.archive.export import export_database, import_database


def _seed_ledger(db):
    chequing = Account(name="Chequing", type=AccountType.CHECKING, current_balance=0.0)
    savings = Account(name="Savings", type=AccountType.SAVINGS, current_balance=0.0)
    db.add_all([chequing, savings])
    db.flush()
    out = Transaction(account_id=chequing.id, transaction_date=datetime(2026, 2, 1), raw_payee="To savings", amount=-25.0)
    inn = Transaction(account_id=savings.id, transaction_date=datetime(2026, 2, 1), raw_payee="From chequing", amount=25.0)
    out.splits.append(TransactionSplit(amount=-25.0))
    db.add_all([out, inn])
    db.flush()
    out.transfer_transaction_id, inn.transfer_transaction_id = inn.id, out.id
    db.commit()
    return out.id, inn.id


def test_export_then_import_round_trips_every_row(db_session, scratch_db, tmp_path):
    out_id, in_id = _seed_ledger(db_session)
    path = tmp_path / "folio.db.zst"
    exported = export_database(db_session, path)
    assert exported["transactions"] == 2 and exported["categories"] > 0

    plain = tmp_path / "folio.db"
    decompress_file(path, plain)
    with sqlite3.connect(plain) as conn:
        assert conn.execute("SELECT count(*) FROM transactions").fetchone()[0] == 2

    _, scratch = scratch_db
    Base.metadata.create_all(bind=scratch)
    with Session(scratch) as target:
        imported = import_database(target, path)
        assert imported == exported
        assert target.get(Transaction, out_id).transfer_transaction_id == in_id
        assert target.query(Category).count() == db_session.query(Category).count()


def test_import_drops_references_to_rows_that_were_deleted(db_session, scratch_db, tmp_path):
    """Without enforced foreign keys a closed year can name a deleted member or statement."""
    db_session.execute(text("ALTER TABLE transactions DROP CONSTRAINT transactions_statement_file_id_fkey"))
    db_session.execute(text("ALTER TABLE transactions DROP CONSTRAINT transactions_assigned_member_id_fkey"))
    out_id, _ = _seed_ledger(db_session)
    row = db_session.get(Transaction, out_id)
    row.statement_file_id, row.assigned_member_id = "gone-file", "gone-member"
    db_session.commit()
    path = tmp_path / "folio.db.zst"
    export_database(db_session, path)

    _, scratch = scratch_db
    Base.metadata.create_all(bind=scratch)
    with Session(scratch) as target:
        import_database(target, path)
        imported = target.get(Transaction, out_id)
        assert (imported.statement_file_id, imported.assigned_member_id) == (None, None)


def test_import_refuses_a_database_that_has_rows(db_session, tmp_path):
    path = tmp_path / "folio.db.zst"
    export_database(db_session, path)
    try:
        import_database(db_session, path)
    except RuntimeError as exc:
        assert "already has rows" in str(exc)
    else:
        raise AssertionError("import into a non-empty database must be refused")


def test_import_accepts_an_export_from_before_a_table_existed(db_session, scratch_db, tmp_path):
    export, plain, older = tmp_path / "e.zst", tmp_path / "e.db", tmp_path / "older.zst"
    export_database(db_session, export)
    decompress_file(export, plain)
    conn = sqlite3.connect(plain)
    conn.execute("DROP TABLE account_valuations")
    conn.commit()
    conn.close()
    compress_file(plain, older)
    _url, engine = scratch_db
    Base.metadata.create_all(engine)
    with Session(engine) as target:
        counts = import_database(target, older)
    assert counts["account_valuations"] == 0 and counts["categories"] > 0
