"""Who can reach an asset's past values, and what the chart says about hidden accounts."""
from datetime import date

import pytest

from app.models.account import Account, AccountType
from app.models.account_valuation import AccountValuation
from app.models.household import HouseholdMember
from tests.test_account_visibility import household  # noqa: F401 - fixture
from tests.test_ids_and_privacy import _check_preview
from tests.test_mcp_loans_holdings import env  # noqa: F401 - fixture
from tests.test_people_and_roles import as_person  # noqa: F401 - fixture

BLAIR = ("blair-sub", "blair@example.com")


@pytest.mark.parametrize("visibility", ["PRIVATE", "TOTALS"])
def test_a_hidden_homes_values_stay_hidden(as_person, household, db_session, visibility):  # noqa: F811
    alex = db_session.get(HouseholdMember, household["alex"])
    home = Account(name="Cottage", type=AccountType.REAL_ESTATE, visibility=visibility, owners=[alex],
                   current_balance_cents=300, balance_anchor_cents=300, balance_anchor_date=date.today())
    db_session.add(home)
    db_session.flush()
    db_session.add(AccountValuation(account_id=home.id, as_of_date=date(2020, 1, 1), value_cents=100))
    db_session.commit()

    blair = as_person(*BLAIR)
    url = f"/api/accounts/{home.id}/valuations"
    assert blair.get(url).status_code == 404
    assert blair.put(url, json={"as_of_date": "2021-01-01", "value": 1}).status_code == 404
    dashboard = blair.get("/api/analytics/dashboard").json()
    named = dashboard["net_worth_missing_account_ids"] + dashboard["net_worth_estimated_account_ids"]
    assert home.id not in named


def test_the_ai_tool_records_lists_and_deletes(env):  # noqa: F811
    call, db, _accounts = env
    home = call("upsert_account", name="Home", type="REAL_ESTATE", current_balance=500000,
                balance_as_of_date="2026-01-01")["id"]
    args = {"account_id": home, "action": "set", "as_of_date": "2022-03-01", "value": 440000}
    assert "error" in call("manage_asset_value", who="ro", **args)
    paid = call("manage_asset_value", **args)
    assert paid["value"] == 440000 and paid["is_current"] is False
    listed = call("manage_asset_value", who="ro", account_id=home, action="list")["values"]
    assert [v["value"] for v in listed] == [440000, 500000]
    _check_preview(call, db, "manage_asset_value", AccountValuation, paid["id"],
                   account_id=home, action="delete", valuation_id=paid["id"])
    assert "error" in call("manage_asset_value", account_id=home, action="set")
