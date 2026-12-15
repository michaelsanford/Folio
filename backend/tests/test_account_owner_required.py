"""Every account has an owner once the household has members."""
import io

from app.models.account import Account, AccountType
from app.models.household import HouseholdMember
from app.services.seed.demo_seeder import seed_canadian_demo_dataset
from tests.test_ingestion_auto_accounts import _synthetic_rbc_multi_account_csv


def _members(db_session, *names: str) -> list[HouseholdMember]:
    members = [HouseholdMember(name=n) for n in names]
    db_session.add_all(members)
    db_session.commit()
    return members


def test_an_account_with_no_owners_is_refused_once_there_are_members(client, db_session):
    _members(db_session, "Alex")
    res = client.post("/api/accounts", json={"name": "Chequing", "type": "CHECKING", "owner_member_ids": []})
    assert res.status_code == 422
    assert res.json()["detail"]["code"] == "owners_required"


def test_with_no_members_yet_an_account_needs_no_owner(client):
    res = client.post("/api/accounts", json={"name": "Chequing", "type": "CHECKING", "owner_member_ids": []})
    assert res.status_code == 201
    assert res.json()["owner_member_ids"] == []


def test_new_accounts_default_to_every_member_when_the_sign_in_is_not_one(client, db_session):
    alex, blair = _members(db_session, "Alex", "Blair")
    res = client.post("/api/accounts", json={"name": "Chequing", "type": "CHECKING"})
    assert res.status_code == 201
    assert sorted(res.json()["owner_member_ids"]) == sorted([alex.id, blair.id])


def test_removing_the_last_owner_of_an_account_is_refused(client, db_session):
    alex, _ = _members(db_session, "Alex", "Blair")
    acc_id = client.post(
        "/api/accounts", json={"name": "Chequing", "type": "CHECKING", "owner_member_ids": [alex.id]}
    ).json()["id"]
    res = client.put(f"/api/accounts/{acc_id}", json={"owner_member_ids": []})
    assert res.status_code == 422
    assert res.json()["detail"]["code"] == "owners_required"
    # Changing something else leaves the owners alone.
    assert client.put(f"/api/accounts/{acc_id}", json={"name": "Daily"}).json()["owner_member_ids"] == [alex.id]


def test_a_member_who_is_an_accounts_only_owner_cannot_be_removed(client, db_session):
    alex, blair = _members(db_session, "Alex", "Blair")
    client.post("/api/accounts", json={"name": "Alex TFSA", "type": "TFSA", "owner_member_ids": [alex.id]})
    joint_id = client.post(
        "/api/accounts", json={"name": "Joint", "type": "CHECKING", "owner_member_ids": [alex.id, blair.id]}
    ).json()["id"]

    res = client.delete(f"/api/household/members/{alex.id}")
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "sole_owner"
    assert res.json()["detail"]["message"] == (
        "This person still owns accounts. Give those accounts another owner first."
    )

    # Blair only co-owns: removing them leaves Alex owning the joint account.
    removed = client.delete(f"/api/household/members/{blair.id}")
    assert removed.status_code == 204
    assert client.get(f"/api/accounts/{joint_id}").json()["owner_member_ids"] == [alex.id]


def test_imported_accounts_get_the_default_owners(client, db_session):
    alex, blair = _members(db_session, "Alex", "Blair")
    preview = client.post(
        "/api/ingestion/upload-preview",
        files={"file": ("rbc.csv", io.BytesIO(_synthetic_rbc_multi_account_csv()), "text/csv")},
    ).json()
    chequing = [it for it in preview["items"] if it["account_label"] and "Chequing (*4401)" in it["account_label"]]
    res = client.post(
        "/api/ingestion/commit",
        json={
            "statement_file_id": preview["file_id"],
            "accounts": [
                {
                    "source_account_key": acc["source_account_key"],
                    "name": acc["suggested_name"],
                    "type": acc["suggested_type"],
                    "institution": acc["institution"],
                    "account_number_mask": acc["account_number_mask"],
                    "currency": acc["currency"],
                }
                for acc in preview["detected_accounts"]
            ],
            "items": [
                {
                    k: it[k]
                    for k in (
                        "transaction_date", "raw_payee", "normalized_payee", "amount",
                        "currency", "notes", "import_hash", "source_account_key",
                    )
                }
                for it in chequing
            ],
        },
    )
    assert res.status_code == 200
    db_session.expire_all()
    (account,) = db_session.query(Account).filter(Account.type == AccountType.CHECKING).all()
    assert sorted(account.owner_member_ids) == sorted([alex.id, blair.id])


def test_no_demo_account_is_left_without_an_owner(db_session):
    seed_canadian_demo_dataset(db_session, force=True)
    ownerless = [a.name for a in db_session.query(Account).all() if not a.owners]
    assert ownerless == []
