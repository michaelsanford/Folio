"""Tables that carry a household: who sees their rows, and what a deletion leaves behind."""
from datetime import date, datetime

import pytest
from sqlalchemy import select

from app.core.database import Base
from app.core.household import current_household_id
from app.core.visibility import clear_viewer, set_viewer, unrestricted
from app.models.account import Account, AccountType, AccountVisibility
from app.models.category import Category
from app.models.contribution_room import ContributionRoom
from app.models.household import HouseholdMember
from app.models.household_unit import Household
from app.models.receipt import Receipt
from app.models.reconciliation import Reconciliation
from app.models.recurring_item import RecurringItem
from app.models.tag import Tag, TransactionTag
from app.models.transaction import Transaction

ACCOUNT_BOUND = (Receipt, TransactionTag, RecurringItem, Reconciliation)


@pytest.fixture
def records(db_session):
    """One of each record on an account private to Ari, and Ari's contribution room."""
    db = db_session
    household = current_household_id(db)
    ari, sam = HouseholdMember(name="Ari"), HouseholdMember(name="Sam")
    category = db.scalars(select(Category).limit(1)).one()
    account = Account(name="Ari's", type=AccountType.CHECKING, visibility=AccountVisibility.PRIVATE, owners=[ari])
    tag = Tag(household_id=household, name="Trip", name_key="trip")
    db.add_all([ari, sam, account, tag])
    db.flush()
    txn = Transaction(account_id=account.id, transaction_date=datetime(2026, 2, 1), raw_payee="Hotel", amount=-80)
    db.add(txn)
    db.flush()
    db.add_all([
        TransactionTag(household_id=household, transaction_id=txn.id, tag_id=tag.id),
        Receipt(household_id=household, transaction_id=txn.id, storage_key="receipts/h/2026/r", filename="r.pdf",
                content_type="application/pdf", size_bytes=1, sha256="0" * 64),
        RecurringItem(household_id=household, account_id=account.id, item_key="gym", name="Gym", amount=-40,
                      category_id=category.id, cadence="MONTHLY", anchor_date=date(2026, 2, 1), status="CONFIRMED"),
        Reconciliation(household_id=household, account_id=account.id, statement_date=date(2026, 2, 28),
                       statement_balance=10),
        ContributionRoom(household_id=household, member_id=ari.id, plan="TFSA", year=2026, room=7000),
    ])
    db.commit()
    return {"ari": ari.id, "sam": sam.id, "account": account.id, "txn": txn.id, "category": category.id}


def _counts(db):
    db.expire_all()
    return [len(db.scalars(select(model)).all()) for model in ACCOUNT_BOUND]


def test_there_is_one_household_however_often_it_is_asked_for(db_session):
    first = current_household_id(db_session)
    assert current_household_id(db_session) == first
    assert db_session.scalars(select(Household.id)).all() == [first]


def test_every_new_table_names_its_household():
    scoped = {t.name for t in Base.metadata.sorted_tables if "household_id" in t.c}
    assert scoped == {
        "tags", "transaction_tags", "receipts", "contribution_rooms", "recurring_items", "reconciliations",
    }
    assert not any(Base.metadata.tables[name].c.household_id.nullable for name in scoped)


def test_records_on_a_private_account_are_seen_by_its_owner_only(db_session, records):
    try:
        set_viewer(records["sam"], unrestricted=False)
        assert _counts(db_session) == [0, 0, 0, 0]
        set_viewer(records["ari"], unrestricted=False)
        assert _counts(db_session) == [1, 1, 1, 1]
    finally:
        clear_viewer()


@pytest.fixture
def no_cascades(db_session):
    """The serverless database enforces no foreign keys, so nothing cascades there."""
    from sqlalchemy import inspect, text

    inspector = inspect(db_session.connection())
    for model in (*ACCOUNT_BOUND, ContributionRoom):
        for key in inspector.get_foreign_keys(model.__tablename__):
            db_session.execute(text(f'ALTER TABLE {model.__tablename__} DROP CONSTRAINT "{key["name"]}"'))
    db_session.commit()


def test_deleting_an_account_removes_its_records(client, db_session, records, no_cascades):
    assert client.delete(f"/api/accounts/{records['account']}").status_code == 204
    with unrestricted():
        assert _counts(db_session) == [0, 0, 0, 0]


def test_deleting_a_transaction_removes_its_tags_and_receipts(client, db_session, records, no_cascades):
    assert client.delete(f"/api/transactions/{records['txn']}").status_code == 204
    with unrestricted():
        assert _counts(db_session) == [0, 0, 1, 1]


def test_deleting_a_category_leaves_its_bills_uncategorized(client, db_session, records, no_cascades):
    assert client.delete(f"/api/categories/{records['category']}").status_code == 204
    db_session.expire_all()
    assert db_session.scalars(select(RecurringItem)).one().category_id is None


def test_merging_a_category_moves_its_bills(db_session, records):
    from app.services.categories.merge import merge_categories

    target = db_session.scalars(select(Category).where(Category.id != records["category"]).limit(1)).one()
    source = db_session.get(Category, records["category"])
    target.type = source.type
    db_session.commit()
    merge_categories(db_session, source.id, target.id)
    db_session.expire_all()
    assert db_session.scalars(select(RecurringItem)).one().category_id == target.id


def test_deleting_a_member_removes_their_contribution_room(client, db_session, records, no_cascades):
    account = db_session.get(Account, records["account"])
    account.owners.append(db_session.get(HouseholdMember, records["sam"]))
    db_session.commit()
    assert client.delete(f"/api/household/members/{records['ari']}").status_code == 204
    assert db_session.scalars(select(ContributionRoom)).all() == []


def test_a_fresh_install_can_be_restored_from_an_export(db_session, scratch_db, records, tmp_path):
    from sqlalchemy.orm import Session

    from app.cli import _clear_seeded_defaults
    from app.main import seed_defaults_with
    from app.services.archive.export import export_database, import_database

    path = tmp_path / "folio.db.zst"
    exported = export_database(db_session, path)
    _, scratch = scratch_db
    Base.metadata.create_all(bind=scratch)
    with Session(scratch) as target:
        seed_defaults_with(target)
        _clear_seeded_defaults(target)
        assert import_database(target, path) == exported
        assert current_household_id(target) == current_household_id(db_session)
        assert target.scalars(select(Receipt)).one().filename == "r.pdf"
