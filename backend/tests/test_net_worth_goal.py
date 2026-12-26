"""A net worth goal follows the household's net worth, as the dashboard shows it."""

from app.models.account import Account, AccountType
from app.models.goal import Goal
from app.services.fx import record_rate
from tests.b_query_counter import count_queries
from tests.test_account_visibility import household  # noqa: F401 - fixture
from tests.test_people_and_roles import as_person  # noqa: F401 - fixture


def _account(db, name, type_, balance, **fields):
    account = Account(name=name, type=type_, current_balance=balance, **fields)
    db.add(account)
    db.commit()
    return account.id


def _goal(client, **fields):
    body = {"name": "Worth", "type": "NET_WORTH", "target_amount": 10000, **fields}
    response = client.post("/api/goals", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def test_it_is_the_dashboards_net_worth(client, db_session):
    record_rate(db_session, "USD", 1.5)
    _account(db_session, "Chequing", AccountType.CHECKING, 4000.0)
    _account(db_session, "US", AccountType.SAVINGS, 1000.0, currency="USD")
    _account(db_session, "Card", AccountType.CREDIT_CARD, 500.0)
    _account(db_session, "Closed", AccountType.SAVINGS, 9999.0, is_active=False)

    goal = _goal(client, current_amount=1.0)
    assert goal["effective_current_amount"] == 5000.0
    assert goal["progress_percentage"] == 50.0
    assert goal["unconverted_currency"] is None
    assert client.get("/api/analytics/dashboard").json()["current_net_worth"] == 5000.0


def test_a_currency_with_no_rate_is_left_out_and_named(client, db_session):
    _account(db_session, "Chequing", AccountType.CHECKING, 100.0)
    _account(db_session, "Euro", AccountType.SAVINGS, 1000.0, currency="EUR")
    goal = _goal(client)
    assert (goal["effective_current_amount"], goal["unconverted_currency"]) == (100.0, "EUR")


def test_owing_more_than_is_owned_is_no_progress(client, db_session):
    _account(db_session, "Card", AccountType.CREDIT_CARD, 2500.0)
    goal = _goal(client)
    assert (goal["effective_current_amount"], goal["progress_percentage"]) == (-2500.0, 0.0)


def test_it_takes_no_linked_account(client, db_session):
    chequing = _account(db_session, "Chequing", AccountType.CHECKING, 100.0)
    _account(db_session, "Savings", AccountType.SAVINGS, 200.0)

    created = _goal(client, linked_account_id=chequing)
    assert (created["linked_account_id"], created["effective_current_amount"]) == (None, 300.0)
    updated = client.put(f"/api/goals/{created['id']}", json={"linked_account_id": chequing}).json()
    assert updated["linked_account_id"] is None

    savings = _goal(client, type="SAVINGS", linked_account_id=chequing)
    switched = client.put(f"/api/goals/{savings['id']}", json={"type": "NET_WORTH"}).json()
    assert (switched["linked_account_id"], switched["effective_current_amount"]) == (None, 300.0)
    assert db_session.get(Goal, savings["id"]).linked_account_id is None


def test_listing_works_it_out_once(client, db_session):
    _account(db_session, "Chequing", AccountType.CHECKING, 100.0)
    _goal(client)
    with count_queries(db_session) as one:
        assert len(client.get("/api/goals").json()) == 1
    for _ in range(5):
        _goal(client)
    with count_queries(db_session) as six:
        assert len(client.get("/api/goals").json()) == 6
    assert len(six) == len(one), (one, six)


def test_each_person_sees_their_own_net_worth(as_person, db_session, household):  # noqa: F811
    db_session.get(Account, household["Alex Secret"]).currency = "EUR"
    db_session.commit()
    alex = as_person("alex-sub", "alex@example.com")
    goal = _goal(alex)
    assert (goal["effective_current_amount"], goal["unconverted_currency"]) == (1100.0, "EUR")

    blair = as_person("blair-sub", "blair@example.com")
    seen = blair.get("/api/goals").json()[0]
    assert (seen["effective_current_amount"], seen["unconverted_currency"]) == (1100.0, None)
    assert blair.get(f"/api/goals/{goal['id']}").json() == seen
