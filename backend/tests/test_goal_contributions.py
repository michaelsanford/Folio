"""RRSP and RESP contributions, and goals that follow the year's contributions."""
from datetime import date, datetime

import pytest

from app.core import clock
from app.models.account import Account, AccountType, AccountVisibility
from app.models.app_user import AppUser
from app.models.household import HouseholdMember
from app.models.investment import InvestmentActivity, InvestmentActivityType
from app.services.goals.cra_rules import rrsp_contribution_year, rrsp_deadline, rrsp_limit_for, rrsp_window
from tests.b_query_counter import count_queries
from tests.test_people_and_roles import as_person, invited  # noqa: F401 - fixture
from tests.test_registered_contributions import _account, _activity, _add, _limits, _link, _member


@pytest.fixture
def today(monkeypatch):
    def set_today(day: date):
        monkeypatch.setattr(clock, "today", lambda: day)

    set_today(date(2026, 6, 15))
    return set_today


@pytest.fixture
def robin(db_session):
    return _member(db_session, "Robin")


@pytest.mark.parametrize(
    ("year", "deadline"),
    [(2024, date(2024, 2, 29)), (2025, date(2025, 3, 3)), (2026, date(2026, 3, 2)), (2027, date(2027, 3, 1))],
)
def test_the_rrsp_deadline_is_the_sixtieth_day_or_the_monday_after(year, deadline):
    assert rrsp_deadline(year) == deadline


def test_the_rrsp_window_and_year():
    assert rrsp_window(2026) == (date(2026, 3, 3), date(2027, 3, 1))
    assert rrsp_contribution_year(date(2027, 3, 1)) == 2026
    assert rrsp_contribution_year(date(2027, 3, 2)) == 2027
    assert rrsp_contribution_year(date(2026, 1, 1)) == 2025
    assert [rrsp_limit_for(y) for y in (2019, 2020, 2026, 2028, 2040)] == [None, 27230, 33810, 36390, 36390]


def test_rrsp_contributions_are_counted_over_the_window(client, db_session, robin, today):
    rrsp = _account(db_session, AccountType.RRSP, robin)
    for amount, when in ((1, (2026, 3, 2)), (10, (2026, 3, 3)), (100, (2027, 3, 1)), (1000, (2027, 3, 2))):
        _add(db_session, rrsp, amount, datetime(*when, 12))
    body = _limits(client)
    [row] = body["rrsp"]
    assert (row["owner_member_id"], row["contributed"], row["dollar_limit"]) == (robin.id, 110.0, 33810.0)
    assert (row["window_start"], row["window_end"]) == ("2026-03-03", "2027-03-01")
    assert _limits(client, 2025)["rrsp"][0]["contributed"] == 1.0
    # RRSPs stay out of the TFSA and FHSA rows.
    assert body["limits"] == []

    # In the first 60 days the year being counted is still the last one.
    today(date(2027, 2, 1))
    body = client.get("/api/goals/cra-limits").json()
    assert (body["year"], body["rrsp_year"], body["rrsp"][0]["contributed"]) == (2027, 2026, 110.0)


def test_nobody_has_an_rrsp_or_resp_row_without_such_an_account(client, today):
    body = _limits(client)
    assert (body["rrsp"], body["resp"]) == ([], [])


@pytest.mark.parametrize(
    "payee",
    [
        "CESG GRANT", "SCEE", "CLB DEPOSIT", "BEC", "QESI PAYMENT", "IQEE", "BCTESG", "Government grant",
        "Subvention canadienne", "Canada Learning Bond", "Bon d'études canadien", "BON D’ÉTUDES",
    ],
)
def test_government_grants_are_not_resp_contributions(client, db_session, robin, today, payee):
    resp = _account(db_session, AccountType.RESP, robin)
    _add(db_session, resp, 2000)
    _add(db_session, resp, 500, payee=payee, slug="internal-transfer")
    assert _limits(client)["resp"][0]["contributed"] == 2000.0


def test_grant_wording_is_whole_words_and_only_for_resps(client, db_session, robin, today):
    resp = _account(db_session, AccountType.RESP, robin)
    _add(db_session, resp, 100, payee="GRANTHAM BECKY CLBX")
    _add(db_session, _account(db_session, AccountType.TFSA, robin), 70, payee="Grant Smith BEC")
    body = _limits(client)
    assert (body["resp"][0]["contributed"], body["tfsa_contributed"]) == (100.0, 70.0)


def test_a_grant_recorded_as_an_activity_is_left_out_too(client, db_session, robin, today):
    resp = _account(db_session, AccountType.RESP, robin)
    _add(db_session, resp, 500, payee="CESG")
    _activity(db_session, resp, InvestmentActivityType.CONTRIBUTION, 500)
    db_session.add(
        InvestmentActivity(
            account_id=resp.id, type=InvestmentActivityType.CONTRIBUTION, amount=300,
            trade_date=date(2026, 5, 1), notes="QESI",
        )
    )
    db_session.commit()
    _activity(db_session, resp, InvestmentActivityType.CONTRIBUTION, 900, date(2026, 4, 1))
    assert _limits(client)["resp"][0]["contributed"] == 900.0


def test_resp_rows_are_per_account_with_the_grant_estimate(client, db_session, robin, today):
    small = _account(db_session, AccountType.RESP, robin, "A small")
    big = _account(db_session, AccountType.RESP, robin, "B big")
    _add(db_session, small, 1000)
    _add(db_session, big, 4000)
    _add(db_session, big, 48_000, datetime(2024, 1, 5))
    _link(db_session, _add(db_session, big, -200), _add(db_session, small, 200))  # not a contribution
    first, second = _limits(client)["resp"]
    assert (first["contributed"], first["estimated_grant"], first["more_for_full_grant"]) == (1000.0, 200.0, 1500.0)
    assert (second["contributed"], second["estimated_grant"], second["more_for_full_grant"]) == (4000.0, 500.0, 0.0)
    assert (second["lifetime_contributions"], second["lifetime_limit"]) == (52000.0, 50000.0)
    assert (first["exceeds_lifetime_amount"], second["exceeds_lifetime_amount"]) == (False, True)


# ------------------------------------------------------------------ goals


def _goal(client, kind, **extra):
    response = client.post("/api/goals", json={"name": kind, "type": kind, "target_amount": 7000, **extra})
    assert response.status_code == 201, response.text
    return response.json()


@pytest.mark.parametrize(
    ("kind", "account_type"),
    [
        ("TFSA_ANNUAL", AccountType.TFSA), ("FHSA_ANNUAL", AccountType.FHSA),
        ("RRSP_ANNUAL", AccountType.RRSP), ("RESP_ANNUAL", AccountType.RESP),
    ],
)
def test_a_contribution_goal_follows_the_years_contributions_not_the_balance(
    client, db_session, robin, today, kind, account_type
):
    account = _account(db_session, account_type, robin, current_balance=99_999)
    _add(db_session, account, 1500, datetime(2026, 4, 1))
    _add(db_session, account, 300, datetime(2025, 4, 1))
    goal = _goal(client, kind, linked_account_id=account.id, current_amount=123)
    assert (goal["effective_current_amount"], goal["tracks_contributions"], goal["tracked_year"]) == (1500.0, True, 2026)
    assert goal["current_amount"] == 123.0  # kept, just not used
    assert goal["tracked_member_id"] == robin.id
    assert _goal(client, kind, target_date="2025-12-31")["effective_current_amount"] == 300.0


def test_an_rrsp_goals_target_date_in_the_first_sixty_days_means_the_year_before(client, db_session, robin, today):
    rrsp = _account(db_session, AccountType.RRSP, robin)
    _add(db_session, rrsp, 800, datetime(2026, 4, 1))
    goal = _goal(client, "RRSP_ANNUAL", target_date="2027-03-01")
    assert (goal["tracked_year"], goal["effective_current_amount"]) == (2026, 800.0)
    assert (goal["tracked_start"], goal["tracked_end"]) == ("2026-03-03", "2027-03-01")
    assert _goal(client, "RRSP_ANNUAL", target_date="2027-03-02")["tracked_year"] == 2027


def test_whose_contributions_a_goal_counts(client, db_session, robin, today):
    sam = _member(db_session, "Sam")
    mine = _account(db_session, AccountType.TFSA, robin, "Robin 1")
    _add(db_session, mine, 100)
    _add(db_session, _account(db_session, AccountType.TFSA, robin, "Robin 2"), 20)
    theirs = _account(db_session, AccountType.TFSA, sam, "Sam")
    _add(db_session, theirs, 3)

    assert _goal(client, "TFSA_ANNUAL")["effective_current_amount"] == 123.0
    assert _goal(client, "TFSA_ANNUAL", owner_member_id=sam.id)["effective_current_amount"] == 3.0
    # No owner: the linked account's, with all their accounts.
    assert _goal(client, "TFSA_ANNUAL", linked_account_id=mine.id)["effective_current_amount"] == 120.0
    # The owner wins over the link.
    assert _goal(client, "TFSA_ANNUAL", owner_member_id=sam.id, linked_account_id=mine.id)[
        "effective_current_amount"
    ] == 3.0


def test_an_resp_goal_counts_the_linked_account_or_the_persons(client, db_session, robin, today):
    kid = _member(db_session, "Kid")
    joint = Account(name="Kid and Robin", type=AccountType.RESP, owners=[kid, robin])
    other = Account(name="Robin only", type=AccountType.RESP, owners=[robin])
    db_session.add_all([joint, other])
    db_session.commit()
    _add(db_session, joint, 100)
    _add(db_session, other, 20)
    assert _goal(client, "RESP_ANNUAL", linked_account_id=joint.id)["effective_current_amount"] == 100.0
    assert _goal(client, "RESP_ANNUAL", owner_member_id=kid.id)["effective_current_amount"] == 100.0
    assert _goal(client, "RESP_ANNUAL", owner_member_id=robin.id)["effective_current_amount"] == 120.0


def test_without_an_account_of_the_plan_the_typed_amount_stands(client, db_session, robin, today):
    bank = _account(db_session, AccountType.SAVINGS, robin, current_balance=5000)
    goal = _goal(client, "RRSP_ANNUAL", current_amount=250, linked_account_id=bank.id)
    assert (goal["effective_current_amount"], goal["tracks_contributions"], goal["tracked_year"]) == (250.0, False, 2026)


def test_contribution_goals_do_not_add_queries_as_they_grow(client, db_session, robin, today):
    for kind in (AccountType.TFSA, AccountType.RRSP, AccountType.RESP):
        _add(db_session, _account(db_session, kind, robin), 50)

    def add(n):
        for _ in range(n):
            for kind in ("TFSA_ANNUAL", "RRSP_ANNUAL", "RESP_ANNUAL"):
                _goal(client, kind, owner_member_id=robin.id)

    add(1)
    with count_queries(db_session) as few:
        client.get("/api/goals")
    add(5)
    with count_queries(db_session) as many:
        assert len(client.get("/api/goals").json()) == 18
    assert len(many) == len(few), (few, many)


def test_others_goals_count_only_what_the_viewer_may_see(as_person, db_session, today):
    as_person("alex-sub", "alex@example.com").get("/api/people/me")
    invited(db_session, "blair-sub", "blair@example.com")
    alex, blair = _member(db_session, "Alex"), _member(db_session, "Blair")
    db_session.get(AppUser, "cognito:alex-sub").member_id = alex.id
    db_session.get(AppUser, "cognito:blair-sub").member_id = blair.id
    db_session.commit()
    secret = _account(db_session, AccountType.TFSA, alex, "Alex secret", visibility=AccountVisibility.PRIVATE)
    _add(db_session, secret, 4321)
    hidden_resp = _account(db_session, AccountType.RESP, alex, "Alex RESP", visibility=AccountVisibility.TOTALS)
    _add(db_session, hidden_resp, 700)

    client = as_person("blair-sub", "blair@example.com")
    goal = _goal(client, "TFSA_ANNUAL", owner_member_id=alex.id, current_amount=5)
    # Just as if Alex had no TFSA: the note on the page is the same either way.
    assert (goal["effective_current_amount"], goal["tracks_contributions"], goal["tracked_member_id"]) == (
        5.0, False, alex.id,
    )
    body = client.get("/api/goals/cra-limits?year=2026").json()
    assert body["resp"] == []  # a row would name a "totals only" account
    assert "Alex secret" not in str(body) and "4321" not in str(body)

    mine = as_person("alex-sub", "alex@example.com").get("/api/goals").json()
    assert [g["effective_current_amount"] for g in mine] == [4321.0]
