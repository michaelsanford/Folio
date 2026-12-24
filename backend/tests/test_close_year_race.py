"""A change to transactions that is still in flight when its year is closed."""
from datetime import date, datetime

import pytest
from sqlalchemy import update
from sqlalchemy.orm import Session

from app.core import period_lock
from app.core.database import Base
from app.core.period_lock import YearClosedMeanwhileError
from app.models.account import Account, AccountType
from app.models.period_closure import PeriodClosure
from app.models.transaction import Transaction


@pytest.fixture
def vault(scratch_db):
    """A real database, so two sessions have two transactions: (engine, account id)."""
    _, engine = scratch_db
    Base.metadata.create_all(bind=engine)
    with Session(engine) as db:
        account = Account(name="Everyday", type=AccountType.CHECKING)
        db.add(account)
        db.add(Transaction(account=account, transaction_date=datetime(2025, 3, 1), raw_payee="Old", amount=-1.0))
        db.commit()
        return engine, account.id


def _close(engine, year=2025):
    with Session(engine) as db:
        db.add(PeriodClosure(year=year, closed_through=date(year, 12, 31), closed_at=datetime(year + 1, 1, 5)))
        db.commit()


def _new_row(account_id):
    return Transaction(account_id=account_id, transaction_date=datetime(2025, 6, 1), raw_payee="Late", amount=-2.0)


def test_a_write_that_began_before_the_closure_cannot_commit_after_it(vault):
    engine, account_id = vault
    with Session(engine) as writer:
        writer.add(_new_row(account_id))
        writer.flush()  # passed the closed-year check: 2025 was open
        _close(engine)
        with pytest.raises(YearClosedMeanwhileError):
            writer.commit()
        writer.rollback()
        assert writer.query(Transaction).count() == 1


def test_a_bulk_write_that_began_before_the_closure_cannot_commit_after_it(vault):
    engine, _ = vault
    with Session(engine) as writer:
        writer.execute(update(Transaction).values(notes="changed"), execution_options={"synchronize_session": False})
        _close(engine)
        with pytest.raises(YearClosedMeanwhileError):
            writer.commit()


def test_later_batches_of_a_bulk_job_see_that_a_year_closed_under_them(vault):
    """Its filter was built while the year was open, and the next transaction's snapshot isn't."""
    engine, _ = vault
    with Session(engine) as writer:
        assert period_lock.locked_before(writer) is None
        writer.commit()
        _close(engine)
        writer.execute(update(Transaction).values(notes="changed"), execution_options={"synchronize_session": False})
        with pytest.raises(YearClosedMeanwhileError):
            writer.commit()


def test_writes_after_the_closure_are_unaffected(vault):
    engine, account_id = vault
    _close(engine, 2024)
    with Session(engine) as writer:
        writer.add(_new_row(account_id))
        writer.commit()
        assert writer.query(Transaction).count() == 2


def test_closing_waits_for_commits_already_under_way(client, db_session, sample_checking_account, monkeypatch, tmp_path):
    from app.api import periods
    from app.core.config import settings

    monkeypatch.setattr(settings, "DATA_DIR", tmp_path)
    order = []
    monkeypatch.setattr(periods.time, "sleep", lambda seconds: order.append(("wait", seconds)))
    real = periods.create_year_archive
    monkeypatch.setattr(periods, "create_year_archive", lambda *a: order.append("archive") or real(*a))

    response = client.post("/api/periods/2025/close")

    assert response.status_code == 200
    assert order == [("wait", period_lock.SETTLE_SECONDS), "archive"]
