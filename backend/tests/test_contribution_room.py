"""Room from a CRA notice: the person's own, and invisible to everyone else."""
from datetime import date, datetime

import pytest

from app.core import clock
from app.core.config import settings
from app.core.security import hash_password, require_auth
from app.main import app
from app.models.account import AccountType
from app.models.app_user import AppUser
from app.models.contribution_room import ContributionRoom
from tests.test_mcp_tools import _rpc, mcp_env  # noqa: F401 - fixture
from tests.test_people_and_roles import as_person, invited  # noqa: F401 - fixture
from tests.test_registered_contributions import _account, _add, _member

SECRET = 43219.87
NEEDLE = "43219"


@pytest.fixture(autouse=True)
def mid_2026(monkeypatch):
    monkeypatch.setattr(clock, "today", lambda: date(2026, 6, 15))


@pytest.fixture
def home(as_person, db_session):
    """Alex and Blair, both owners and each linked to their own member."""
    as_person("alex-sub", "alex@example.com").get("/api/people/me")
    invited(db_session, "blair-sub", "blair@example.com", role="OWNER")
    alex, blair = _member(db_session, "Alex"), _member(db_session, "Blair")
    db_session.get(AppUser, "cognito:alex-sub").member_id = alex.id
    db_session.get(AppUser, "cognito:blair-sub").member_id = blair.id
    db_session.commit()
    return {
        "alex": lambda: as_person("alex-sub", "alex@example.com"),
        "blair": lambda: as_person("blair-sub", "blair@example.com"),
        "alex_member": alex,
        "blair_member": blair,
    }


def _save(client, plan="TFSA", year=2026, room=SECRET):
    return client.put(f"/api/me/contribution-room/{plan}/{year}", json={"room": room})


def _plan(client, plan="TFSA", query=""):
    body = client.get(f"/api/me/contribution-room{query}").json()
    return next(p for p in body["plans"] if p["plan"] == plan)


def test_saving_reading_and_removing_your_own_room(home, db_session):
    tfsa = _account(db_session, AccountType.TFSA, home["alex_member"])
    _add(db_session, tfsa, 500.10)
    alex = home["alex"]()
    assert _plan(alex)["room"] is None and _plan(alex)["remaining"] is None
    saved = _save(alex)
    assert saved.status_code == 200
    assert (saved.json()["room"], saved.json()["contributed"], saved.json()["remaining"]) == (SECRET, 500.10, 42719.77)
    assert _plan(alex) == saved.json()
    assert _save(alex, room=0).json()["remaining"] == -500.10
    assert alex.delete("/api/me/contribution-room/TFSA/2026").status_code == 204
    assert _plan(alex)["room"] is None
    assert alex.delete("/api/me/contribution-room/TFSA/2026").status_code == 204


def test_each_plan_has_its_own_year_and_window(home, db_session, monkeypatch):
    monkeypatch.setattr(clock, "today", lambda: date(2027, 2, 1))
    rrsp = _account(db_session, AccountType.RRSP, home["alex_member"])
    _add(db_session, rrsp, 900, datetime(2027, 2, 1))
    alex = home["alex"]()
    assert _plan(alex, "TFSA")["year"] == 2027
    row = _plan(alex, "RRSP")
    assert (row["year"], row["window_start"], row["window_end"], row["contributed"]) == (
        2026, "2026-03-03", "2027-03-01", 900.0,
    )
    assert _plan(alex, "RRSP", "?year=2027")["contributed"] == 0.0
    plans = alex.get("/api/me/contribution-room?year=2022").json()["plans"]
    assert [p["plan"] for p in plans] == ["TFSA", "RRSP"]  # no FHSA before 2023


@pytest.mark.parametrize(
    ("plan", "year", "room", "status"),
    [
        ("TFSA", 2026, -0.01, 422), ("TFSA", 2026, 10_000_000.01, 422), ("TFSA", 2026, 1.005, 422),
        ("TFSA", 2008, 1, 422), ("FHSA", 2022, 1, 422), ("TFSA", 2028, 1, 422), ("RESP", 2026, 1, 404),
        ("TFSA", 2027, 1, 200), ("FHSA", 2023, 1, 200), ("RRSP", 2009, 10_000_000, 200),
    ],
)
def test_what_is_accepted(home, plan, year, room, status):
    assert _save(home["alex"](), plan, year, room).status_code == status


def test_another_owner_never_reads_it_even_after_taking_the_member(home, db_session):
    alex_id = home["alex_member"].id
    assert _save(home["alex"]()).status_code == 200

    blair = home["blair"]()
    assert _plan(blair)["room"] is None
    assert NEEDLE not in blair.get("/api/me/contribution-room").text
    # Blair moves Alex off and links their own sign-in to Alex's member.
    assert blair.patch("/api/people/cognito:alex-sub", json={"member_id": None}).status_code == 200
    assert blair.patch("/api/people/me", json={"member_id": alex_id}).status_code == 200
    assert _plan(blair)["room"] is None and _plan(blair)["remaining"] is None
    assert NEEDLE not in blair.get("/api/me/contribution-room").text
    # Removing answers the same and leaves Alex's figure alone.
    assert blair.delete("/api/me/contribution-room/TFSA/2026").status_code == 204
    assert db_session.query(ContributionRoom).one().created_by == "cognito:alex-sub"


def test_a_save_over_someone_elses_row_looks_like_a_first_save(home, db_session):
    alex_id = home["alex_member"].id
    assert _save(home["alex"]()).status_code == 200
    blair = home["blair"]()
    blair.patch("/api/people/cognito:alex-sub", json={"member_id": None})
    blair.patch("/api/people/me", json={"member_id": alex_id})

    over = _save(blair, room=100)
    fresh = _save(blair, plan="RRSP", room=100)
    assert over.status_code == fresh.status_code == 200
    assert {**over.json(), "plan": "", "window_start": "", "window_end": ""} == {
        **fresh.json(), "plan": "", "window_start": "", "window_end": ""
    }
    db_session.expire_all()
    row = db_session.query(ContributionRoom).filter_by(plan="TFSA").one()
    assert (row.created_by, row.room_cents) == ("cognito:blair-sub", 100_00)
    assert _plan(blair)["room"] == 100.0


def test_a_person_with_no_member_is_told_so(as_person, home, db_session):
    invited(db_session, "casey-sub")
    casey = as_person("casey-sub")
    assert casey.get("/api/me/contribution-room").json() == {
        "linked": False, "year": 2026, "plans": [], "unconverted_currencies": [],
    }
    assert _save(casey).json()["detail"]["code"] == "not_linked"
    assert casey.delete("/api/me/contribution-room/TFSA/2026").status_code == 409


def test_a_view_only_person_reads_but_cannot_write(home, db_session):
    assert _save(home["alex"]()).status_code == 200
    db_session.get(AppUser, "cognito:alex-sub").role = "VIEWER"
    db_session.commit()
    alex = home["alex"]()
    assert _plan(alex)["room"] == SECRET
    assert _save(alex).status_code == 403
    assert alex.delete("/api/me/contribution-room/TFSA/2026").status_code == 403


def test_the_single_passphrase_owner_is_the_member_they_linked(client, db_session):
    member = _member(db_session, "Solo")
    assert client.get("/api/me/contribution-room").json()["linked"] is False
    assert client.patch("/api/people/me", json={"member_id": member.id}).status_code == 200
    assert _save(client).status_code == 200
    assert _plan(client)["room"] == SECRET


def test_the_figure_is_nowhere_else(mcp_env, db_session):
    """Not even to the person themselves through shared pages or AI apps."""
    client, token, _ = mcp_env
    member = _member(db_session, "Solo")
    client.patch("/api/people/me", json={"member_id": member.id})
    _add(db_session, _account(db_session, AccountType.TFSA, member), 10)
    client.post("/api/goals", json={"name": "Room", "type": "TFSA_ANNUAL", "target_amount": 7000})
    assert _save(client).status_code == 200

    for path in ("/api/goals", "/api/goals/cra-limits", "/api/bootstrap", "/api/household/members", "/api/people"):
        response = client.get(path)
        assert response.status_code == 200, path
        assert NEEDLE not in response.text, path

    calls = [
        ("tools/call", {"name": name, "arguments": {}})
        for name in ("get_cra_contribution_limits", "list_goals", "list_household_members", "get_dashboard_summary")
    ]
    calls += [("resources/read", {"uri": "folio://cra-limits"}), ("resources/read", {"uri": "folio://overview"})]
    calls += [("prompts/get", {"name": "cra_contribution_check"}), ("tools/list", None)]
    for method, params in calls:
        response = _rpc(client, token, method, params)
        assert response.status_code == 200 and "result" in response.json(), (method, params)
        assert not response.json()["result"].get("isError"), (method, params)
        assert NEEDLE not in response.text, (method, params)


def test_an_mcp_token_cannot_call_the_endpoints(mcp_env, monkeypatch):
    client, token, _ = mcp_env
    # Sign-in must be set up, or every token is refused before it is read.
    monkeypatch.setattr(settings, "FOLIO_MASTER_PASSWORD_HASH", hash_password("room-test-only"))
    app.dependency_overrides.pop(require_auth)  # check the token for real
    headers = {"Authorization": f"Bearer {token}"}
    for method, path, extra in (
        ("GET", "", {}), ("PUT", "/TFSA/2026", {"json": {"room": 1}}), ("DELETE", "/TFSA/2026", {}),
    ):
        response = client.request(method, f"/api/me/contribution-room{path}", headers=headers, **extra)
        assert response.status_code == 401, method
        assert response.json()["detail"] == "Invalid or expired session token"
