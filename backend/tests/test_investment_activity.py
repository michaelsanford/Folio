"""Recording, changing and undoing investment activity: units, cash and returns."""
from datetime import timedelta
from decimal import Decimal

import pytest

from app.core import clock
from app.core.money import from_cents
from app.models.account import Account, AccountType
from app.models.investment import AssetClass, Holding, InvestmentActivity, Lot, Security
from app.schemas.ingestion import HoldingsCashLine, HoldingsCommitPosition
from app.services.analytics.engine import net_worth_now
from app.services.investments.holdings_import import apply_holdings, compare_holdings
from app.services.investments.performance import open_cost_basis_cents, open_quantity
from tests.test_account_visibility import household  # noqa: F401 - fixture
from tests.test_mcp_loans_holdings import env  # noqa: F401 - fixture
from tests.test_people_and_roles import as_person, invited  # noqa: F401 - fixture

BASE = "/api/investments"
JAN, MAR, JUN = "2025-01-02", "2025-03-03", "2025-06-02"


@pytest.fixture
def account(db_session):
    account = Account(name="Sample TFSA", type=AccountType.TFSA, currency="CAD", current_balance=0.0)
    db_session.add(account)
    db_session.commit()
    return account


def ok(response, status=None):
    assert response.status_code == status if status else response.status_code < 300, response.text
    return response.json() if response.content else None


def refused(response, code) -> str:
    assert response.status_code == 422, response.text
    assert response.json()["detail"]["code"] == code, response.text
    return response.json()["detail"]["message"]


def buy(client, account, quantity, cost, day=JAN, symbol="ZZZ", **extra):
    return client.post(f"{BASE}/holdings", json={
        "account_id": account.id, "symbol": symbol,
        "lots": [{"trade_date": day, "quantity": str(quantity), "cost_basis": str(cost)}], **extra,
    })


def record(client, account, kind, amount, day=MAR, **extra):
    return client.post(f"{BASE}/activities", json={
        "account_id": account.id, "type": kind, "trade_date": day, "amount": str(amount), **extra,
    })


def sell(client, account, quantity, amount, day=MAR, symbol="ZZZ", **extra):
    return record(client, account, "SELL", amount, day, symbol=symbol, quantity=str(quantity), **extra)


def edit(client, activity, **changes):
    return client.put(f"{BASE}/activities/{activity['id']}", json=changes)


def delete(client, activity):
    return client.delete(f"{BASE}/activities/{activity['id']}")


def price(client, value, day=JUN, symbol="ZZZ"):
    ok(client.post(f"{BASE}/prices", json={"symbol": symbol, "as_of_date": day, "price": str(value)}))


def positions(client, account, **params) -> dict[str, tuple[Decimal, float]]:
    found = ok(client.get(f"{BASE}/holdings", params={"account_id": account.id, **params}))
    return {h["symbol"]: (Decimal(h["quantity"]), h["cost_basis"]) for h in found}


def cash(client, account) -> Decimal:
    return positions(client, account).get("$CAD", (Decimal(0), 0))[0]


def balance(db, account) -> float:
    db.refresh(account)
    return account.current_balance


def lot_state(db, account):
    db.expire_all()
    return sorted(
        (str(lot.trade_date), lot.quantity, lot.closed_quantity, lot.cost_basis_cents)
        for lot in db.query(Lot).join(Holding).filter(Holding.account_id == account.id)
    )


# ------------------------------------------------------------- average cost

_STEPS = ("buy1", "sell", "buy2")


@pytest.mark.parametrize("order", [_STEPS, ("buy1", "buy2", "sell"), ("buy2", "buy1", "sell")])
def test_a_sale_takes_the_average_cost_in_any_order(client, db_session, account, order):
    steps = {
        "buy1": lambda: buy(client, account, 10, 100, JAN),
        "sell": lambda: sell(client, account, 5, 60, MAR),
        "buy2": lambda: buy(client, account, 10, 200, JUN),
    }
    for step in order:
        ok(steps[step]())

    assert positions(client, account)["ZZZ"] == (15, 250.0)
    assert cash(client, account) == 60


def test_a_backdated_purchase_shares_in_an_earlier_sale(client, account):
    ok(buy(client, account, 10, 100, JUN))
    ok(buy(client, account, 10, 100, JAN))
    ok(sell(client, account, 10, 150, "2025-07-01"))
    assert positions(client, account)["ZZZ"] == (10, 100.0)

    # Dated before the sale: it was held then, so the sale averages over it too.
    ok(buy(client, account, 20, 800, MAR))
    assert positions(client, account)["ZZZ"] == (30, 750.0)


def test_entry_order_of_sales_does_not_matter(client, db_session, account):
    ok(buy(client, account, 10, 100, JAN))
    ok(buy(client, account, 10, 300, MAR))
    later = ok(sell(client, account, 4, 100, JUN))
    ok(sell(client, account, 5, 100, "2025-02-01"))  # before the second purchase
    first = lot_state(db_session, account)
    ok(delete(client, later))
    ok(sell(client, account, 4, 100, JUN))
    assert lot_state(db_session, account) == first


def test_thirds_add_up_exactly(client, db_session, account):
    for day in (JAN, "2025-01-03", "2025-01-04"):
        ok(buy(client, account, 1, 1, day))
    sold = ok(sell(client, account, 1, 2))

    db_session.expire_all()
    lots = db_session.query(Lot).join(Holding).join(Security).filter(Security.symbol == "ZZZ").all()
    assert sum(lot.closed_quantity for lot in lots) == 1
    assert positions(client, account)["ZZZ"] == (2, 2.0)
    ok(edit(client, sold, quantity="3"))
    assert "ZZZ" not in positions(client, account)


def test_selling_more_than_was_held_that_day_is_refused(client, db_session, account):
    ok(buy(client, account, 10, 100, JAN))
    ok(buy(client, account, 10, 100, JUN))
    before = lot_state(db_session, account)

    message = refused(sell(client, account, 11, 100, MAR), "not_enough_units")
    assert "10 units" in message and MAR in message
    assert lot_state(db_session, account) == before
    assert db_session.query(InvestmentActivity).count() == 0

    sold = ok(sell(client, account, 11, 100, "2025-07-01"))
    refused(edit(client, sold, trade_date=MAR), "not_enough_units")
    assert positions(client, account)["ZZZ"] == (9, 90.0)


def test_an_earlier_sale_may_not_starve_a_later_one(client, account):
    ok(buy(client, account, 10, 100))
    ok(sell(client, account, 8, 100, JUN))
    message = refused(sell(client, account, 5, 100, MAR), "not_enough_units")
    assert JUN in message


def test_a_position_sold_out_leaves_lists_but_keeps_its_history(client, db_session, account):
    ok(buy(client, account, 10, 100))
    price(client, 12)
    ok(sell(client, account, 10, 120))

    assert set(positions(client, account)) == {"$CAD"}
    report = ok(client.get(f"{BASE}/performance", params={"account_id": account.id}))
    assert [h["symbol"] for h in report["holdings"]] == ["$CAD"]
    assert report["market_value"] == 120 and balance(db_session, account) == 120
    assert db_session.query(Holding).count() == 2

    # The import neither has it nor misses it, and replaces its lots if listed again.
    listed = [HoldingsCommitPosition(symbol="ZZZ", quantity=3, book_cost=30, currency="CAD")]
    comparison = compare_holdings(db_session, account, "CAD", listed, [], None)
    assert [p.status for p in comparison.positions] == ["NEW"] and comparison.missing == []
    assert compare_holdings(db_session, account, "CAD", [], [], None).missing == []
    result = apply_holdings(db_session, account, clock.today(), listed, Decimal(120), [])
    assert (result.added, result.updated) == (1, 0)


def test_an_account_sold_and_withdrawn_is_worth_nothing_and_closes(client, db_session, account):
    ok(buy(client, account, 10, 100))
    ok(sell(client, account, 10, 130))
    ok(record(client, account, "WITHDRAWAL", -130, JUN, affects_cash=True))

    assert balance(db_session, account) == 0
    assert positions(client, account) == {}
    assert ok(client.get(f"{BASE}/performance", params={"account_id": account.id}))["has_cash_position"]
    ok(client.post(f"/api/accounts/{account.id}/close"))


# ------------------------------------------------------------- undo and cash


def test_deleting_a_sale_restores_everything_exactly(client, db_session, account):
    ok(buy(client, account, 3, 100, JAN))
    ok(buy(client, account, 7, 333, "2025-01-03"))
    price(client, 41)
    ok(record(client, account, "CONTRIBUTION", 50, JAN, affects_cash=True))
    before = lot_state(db_session, account), balance(db_session, account), positions(client, account)

    sold = ok(sell(client, account, "3.33333333", 140, fee="9.99"))
    assert sold["affects_cash"] and sold["reduces_holding"]
    assert cash(client, account) == Decimal("180.01")

    ok(delete(client, sold), 204)
    assert (lot_state(db_session, account), balance(db_session, account), positions(client, account)) == before


def test_selling_at_market_keeps_the_accounts_value_and_net_worth(client, db_session, account):
    ok(buy(client, account, 100, 1000))
    price(client, 12)
    worth = net_worth_now(db_session, {})

    ok(sell(client, account, 50, 600, JUN))

    assert balance(db_session, account) == 1200
    assert net_worth_now(db_session, {}) == worth


def test_a_sale_without_cash_lowers_the_value(client, db_session, account):
    ok(buy(client, account, 100, 1000))
    price(client, 12)
    ok(sell(client, account, 50, 600, JUN, affects_cash=False))
    assert balance(db_session, account) == 600 and cash(client, account) == 0


def test_cash_cannot_go_below_zero(client, db_session, account):
    message = refused(record(client, account, "WITHDRAWAL", -10, affects_cash=True), "not_enough_cash")
    assert "0.00 CAD" in message
    money = ok(record(client, account, "CONTRIBUTION", 100, affects_cash=True))
    refused(record(client, account, "FEE", -99, fee="2", affects_cash=True), "not_enough_cash")
    out = ok(record(client, account, "WITHDRAWAL", -80, JUN, affects_cash=True))
    assert cash(client, account) == 20

    assert "since been used" in refused(delete(client, money), "not_enough_cash")
    refused(edit(client, money, amount="70"), "not_enough_cash")
    refused(edit(client, out, amount="-101"), "not_enough_cash")
    assert cash(client, account) == 20

    ok(edit(client, out, affects_cash=False))
    assert cash(client, account) == 100
    ok(delete(client, money), 204)
    # The last holding went: nothing is left to value the account from.
    assert db_session.query(Holding).count() == 0 and balance(db_session, account) == 0


def test_editing_a_sale_redoes_its_units_and_cash(client, account):
    ok(buy(client, account, 10, 100))
    sold = ok(sell(client, account, 5, 60))
    changed = ok(edit(client, sold, quantity="2", amount="30", fee="1", notes="partial"))

    assert (changed["quantity"], changed["amount"], changed["notes"]) == ("2.00000000", 30, "partial")
    assert positions(client, account)["ZZZ"] == (8, 80.0) and cash(client, account) == 29
    assert ok(edit(client, changed, notes=None))["notes"] is None
    for fixed in ({"type": "DIVIDEND"}, {"symbol": "OTHER"}, {"account_id": "elsewhere"}):
        refused(edit(client, sold, **fixed), "cannot_change")


def test_paying_from_cash_records_a_purchase_that_owns_both_lots(client, db_session, account):
    ok(record(client, account, "CONTRIBUTION", 1000, JAN, affects_cash=True))
    message = refused(buy(client, account, 10, 1001, MAR, pay_from_cash=True), "not_enough_cash")
    assert "1,000.00 CAD" in message
    assert set(positions(client, account)) == {"$CAD"}

    ok(client.post(f"{BASE}/holdings", json={
        "account_id": account.id, "symbol": "ZZZ", "pay_from_cash": True,
        "lots": [{"trade_date": MAR, "quantity": "10", "cost_basis": "600", "fee": "5"}],
    }))
    assert cash(client, account) == 395 and positions(client, account)["ZZZ"] == (10, 605.0)
    assert balance(db_session, account) == 1000  # at cost plus the cash left
    bought = ok(client.get(f"{BASE}/activities"))[0]
    assert (bought["type"], bought["amount"], bought["fee"], bought["quantity"]) == ("BUY", -600, 5, "10.00000000")
    assert bought["affects_cash"] and bought["adds_holding"]

    report = ok(client.get(f"{BASE}/performance", params={"account_id": account.id}))
    assert report["implied_contributions"] == 0  # not counted twice
    assert report["returns"]["ALL"]["time_weighted"] == 0

    refused(edit(client, bought, amount="-500"), "buy_notes_only")
    assert ok(edit(client, bought, notes="first buy"))["notes"] == "first buy"

    sold = ok(sell(client, account, 10, 700, JUN))
    assert "depends on these units" in refused(delete(client, bought), "not_enough_units")
    ok(delete(client, sold), 204)
    ok(delete(client, bought), 204)
    assert cash(client, account) == 1000 and set(positions(client, account)) == {"$CAD"}
    assert db_session.query(Holding).count() == 1  # the emptied position went


def test_add_holding_without_cash_records_no_activity(client, db_session, account):
    ok(buy(client, account, 10, 100))
    assert db_session.query(InvestmentActivity).count() == 0


def test_proceeds_since_spent_keep_the_sale(client, account):
    ok(buy(client, account, 10, 100))
    sold = ok(sell(client, account, 5, 60))
    ok(record(client, account, "WITHDRAWAL", -50, JUN, affects_cash=True))

    assert "since been used" in refused(delete(client, sold), "not_enough_cash")
    assert cash(client, account) == 10 and positions(client, account)["ZZZ"] == (5, 50.0)


# ------------------------------------------------------- replaced positions


def test_deleting_a_sale_after_an_import_replaced_the_position_changes_nothing(client, db_session, account):
    ok(buy(client, account, 10, 100))
    sold = ok(sell(client, account, 4, 60))
    listed = [HoldingsCommitPosition(symbol="ZZZ", quantity=8, book_cost=90, currency="CAD")]
    apply_holdings(db_session, account, clock.today(), listed, Decimal(25), [],
                   [HoldingsCashLine(currency="CAD", amount=25)])
    db_session.commit()
    before = lot_state(db_session, account)

    ok(delete(client, sold), 204)
    assert lot_state(db_session, account) == before


def test_deleting_a_sale_leaves_cash_an_import_confirmed(client, db_session, account):
    ok(buy(client, account, 10, 100))
    sold = ok(sell(client, account, 4, 60))
    listed = [HoldingsCommitPosition(symbol="ZZZ", quantity=8, book_cost=90, currency="CAD")]
    # The file's cash is what the sale left, so that lot isn't replaced.
    apply_holdings(db_session, account, clock.today(), listed, Decimal(60), [],
                   [HoldingsCashLine(currency="CAD", amount=60)])
    db_session.commit()

    ok(delete(client, sold), 204)
    assert cash(client, account) == 60 and positions(client, account)["ZZZ"] == (8, 90.0)


def test_deleting_a_purchase_leaves_cash_an_import_confirmed(client, db_session, account):
    ok(record(client, account, "CONTRIBUTION", 1000, JAN, affects_cash=True))
    ok(buy(client, account, 10, 500, MAR, pay_from_cash=True))
    bought = db_session.query(InvestmentActivity).filter(InvestmentActivity.type == "BUY").one().id
    listed = [HoldingsCommitPosition(symbol="ZZZ", quantity=10, book_cost=501, currency="CAD")]
    apply_holdings(db_session, account, clock.today(), listed, Decimal(500), [],
                   [HoldingsCashLine(currency="CAD", amount=500)])
    db_session.commit()

    ok(client.delete(f"{BASE}/activities/{bought}"), 204)
    assert cash(client, account) == 500 and positions(client, account)["ZZZ"] == (10, 501.0)


def test_cash_never_replaces_a_balance_without_holdings(client, db_session, account):
    account.current_balance = 5000.0
    db_session.commit()
    message = refused(record(client, account, "CONTRIBUTION", 100, affects_cash=True), "balance_without_holdings")
    assert "5,000.00 CAD" in message
    ok(record(client, account, "CONTRIBUTION", 100))
    assert balance(db_session, account) == 5000 and db_session.query(Holding).count() == 0


def test_a_replay_after_the_position_was_deleted_leaves_old_sales_alone(client, db_session, account):
    ok(buy(client, account, 10, 100))
    ok(sell(client, account, 10, 100))
    holding = db_session.query(Holding).join(Security).filter(Security.symbol == "ZZZ").one()
    ok(client.delete(f"{BASE}/holdings/{holding.id}"), 204)
    assert cash(client, account) == 100

    ok(buy(client, account, 10, 100, JAN))
    assert positions(client, account)["ZZZ"] == (10, 100.0)


# ---------------------------------------------------------- history and past


def test_a_past_day_before_the_sale_still_shows_every_unit(client, db_session, account):
    ok(buy(client, account, 10, 100, JAN))
    price(client, 12, "2025-02-03")
    ok(sell(client, account, 4, 60, MAR))
    ok(sell(client, account, 6, 90, JUN))

    for day, expected in (("2025-02-03", (10, 100.0)), (MAR, (6, 60.0))):
        assert positions(client, account, as_of=day)["ZZZ"] == expected
    assert "ZZZ" not in positions(client, account, as_of=JUN)
    report = ok(client.get(f"{BASE}/performance", params={"account_id": account.id, "as_of": "2025-02-03"}))
    assert (report["market_value"], report["cost_basis"]) == (120, 100)
    assert report["returns"]["ALL"]["time_weighted"] == 20.0
    # Nothing was written while working that out.
    assert not db_session.dirty
    assert sum(q for _, _, q, _ in lot_state(db_session, account) if q) == 10


def test_returns_with_proceeds_held_as_cash(client, account):
    """$1,000 buys 100 at $10; at $12 half is sold and kept as cash; at $15:
    750 + 600 = 1,350, or 35%, however it is weighed."""
    ok(record(client, account, "CONTRIBUTION", 1000, "2025-01-01", affects_cash=True))
    ok(buy(client, account, 100, 1000, "2025-01-01", pay_from_cash=True))
    price(client, 10, "2025-01-01")
    price(client, 12, "2025-07-01")
    ok(sell(client, account, 50, 600, "2025-07-01"))
    price(client, 15, "2026-01-01")

    report = ok(client.get(f"{BASE}/performance", params={"account_id": account.id, "as_of": "2026-01-01"}))
    assert report["market_value"] == 1350
    assert report["returns"]["ALL"] == {
        "money_weighted": pytest.approx(35.0, abs=0.01), "time_weighted": pytest.approx(35.0, abs=0.01)
    }
    assert report["implied_contributions"] == 0


def test_a_gain_that_was_sold_is_growth_not_money_added(client, account):
    ok(buy(client, account, 10, 100))
    price(client, 20)

    def split():
        report = ok(client.get(f"{BASE}/performance", params={"account_id": account.id}))
        return report["net_invested"], report["market_growth"]

    assert split() == (100, 100)
    sold = ok(sell(client, account, 10, 200, JUN))
    assert split() == (100, 100)
    ok(record(client, account, "DIVIDEND", 5, JUN, affects_cash=True))
    assert split() == (100, 105)
    # Buying again with that cash adds nothing from outside.
    ok(buy(client, account, 5, 100, JUN, pay_from_cash=True))
    assert split() == (100, 105)
    # Proceeds taken out of the account are money taken out.
    ok(delete(client, ok(client.get(f"{BASE}/activities", params={"account_id": account.id}))[0]), 204)
    ok(edit(client, sold, affects_cash=False))
    assert split() == (-100, 105)


def test_a_recorded_only_sale_leaves_the_lots(client, account):
    ok(buy(client, account, 10, 100))
    sold = ok(sell(client, account, 4, 60, adjust_holding=False))
    assert not sold["affects_cash"] and not sold["reduces_holding"]
    ok(buy(client, account, 1, 10, JAN))
    assert positions(client, account) == {"ZZZ": (11, 110.0)}


# ------------------------------------------------------------- refusals


@pytest.mark.parametrize(("kind", "amount"), [
    ("CONTRIBUTION", -1), ("CONTRIBUTION", 0), ("DIVIDEND", -1), ("WITHDRAWAL", 1), ("FEE", 1), ("BUY", 1),
])
def test_signs_are_checked(client, account, kind, amount):
    refused(record(client, account, kind, amount), "amount_sign")


def test_other_refusals(client, account):
    tomorrow = (clock.today() + timedelta(days=1)).isoformat()
    refused(record(client, account, "CONTRIBUTION", 1, tomorrow), "date_in_future")
    refused(record(client, account, "CONTRIBUTION", 1, fee="-1"), "fee_negative")
    refused(record(client, account, "SELL", 1), "quantity_required")
    refused(record(client, account, "SELL", 1, quantity="1"), "symbol_required")
    refused(sell(client, account, 1, 1), "not_held")
    refused(record(client, account, "BUY", -1, affects_cash=True), "buy_is_record_only")


def test_private_accounts_and_viewers(as_person, db_session, household):  # noqa: F811
    alex = as_person("alex-sub", "alex@example.com")
    broker = ok(alex.post("/api/accounts", json={
        "name": "Secret TFSA", "type": "TFSA", "visibility": "PRIVATE", "owner_member_ids": [household["alex"]],
    }))
    made = ok(alex.post(f"{BASE}/activities", json={
        "account_id": broker["id"], "type": "CONTRIBUTION", "trade_date": JAN, "amount": "5",
    }))

    blair = as_person("blair-sub", "blair@example.com")
    assert ok(blair.get(f"{BASE}/activities")) == []
    assert edit(blair, made, notes="mine").status_code == 404
    assert delete(blair, made).status_code == 404

    invited(db_session, "val-sub", "val@example.com", role="VIEWER")
    viewer = as_person("val-sub", "val@example.com")
    assert edit(viewer, made, notes="x").status_code == 403
    assert delete(viewer, made).status_code == 403


def test_a_closed_account_refuses_every_change(client, db_session, account):
    made = ok(record(client, account, "CONTRIBUTION", 5))
    ok(client.post(f"/api/accounts/{account.id}/close"))
    attempts = (
        lambda: record(client, account, "CONTRIBUTION", 5),
        lambda: record(client, account, "WITHDRAWAL", -5, affects_cash=True),
        lambda: edit(client, made, notes="x"),
        lambda: edit(client, made, amount="9"),
        lambda: delete(client, made),
        lambda: buy(client, account, 1, 1, pay_from_cash=True),
    )
    for attempt in attempts:
        response = attempt()
        assert response.status_code == 409, response.text
        assert response.json()["detail"]["code"] == "account_closed"
        db_session.rollback()
    assert db_session.query(InvestmentActivity).one().notes is None


# ------------------------------------------------------------------- MCP


def test_mcp_records_changes_and_deletes(env):  # noqa: F811
    call, db, accts = env
    tfsa = accts["tfsa"]
    assert "error" not in call("record_investment_activity", account_id=tfsa.id, activity_type="contribution",
                               trade_date=JAN, amount=1000, affects_cash=True)
    bought = call("upsert_holding", account_id=tfsa.id, symbol="VFV.TO", quantity=10, cost_basis=600,
                  trade_date=JAN, pay_from_cash=True)
    assert "error" not in bought
    sold = call("record_investment_activity", account_id=tfsa.id, activity_type="SELL", trade_date=MAR,
                amount=350, symbol="VFV.TO", quantity=5)
    assert sold["affects_cash"] and sold["reduces_holding"]

    preview = call("delete_investment_activity", who="ro", activity_id=sold["id"])
    assert preview["deleted"] is False and preview["preview"]["symbol"] == "VFV.TO"
    assert "read-only" in call("delete_investment_activity", who="ro", activity_id=sold["id"], confirm=True)["error"]
    preview = call("update_investment_activity", activity_id=sold["id"], quantity=2)
    assert preview["updated"] is False and preview["current"]["quantity"] == "5.00000000"
    done = call("update_investment_activity", activity_id=sold["id"], quantity=2, amount=140, confirm=True)
    assert done["activity"]["amount"] == 140
    assert "held on" in call("record_investment_activity", account_id=tfsa.id, activity_type="SELL",
                             trade_date=MAR, amount=1, symbol="VFV.TO", quantity=99)["error"]
    assert call("delete_investment_activity", activity_id=sold["id"], confirm=True)["deleted"] is True
    db.expire_all()
    held = {h.security.symbol: (open_quantity(h), from_cents(open_cost_basis_cents(h)))
            for h in db.query(Holding).filter(Holding.account_id == tfsa.id)}
    assert held == {"$CAD": (400, 400), "VFV.TO": (10, 600)}

    # Sold out, then bought again without saying how to treat the old row.
    call("record_investment_activity", account_id=tfsa.id, activity_type="SELL", trade_date=MAR,
         amount=700, symbol="VFV.TO", quantity=10)
    # The helper reads the first item: the sold-out fund is not listed before the cash.
    assert call("get_investment_portfolio", account_id=tfsa.id)["asset_class"] == AssetClass.CASH.value
    again = call("upsert_holding", account_id=tfsa.id, symbol="VFV.TO", quantity=1, cost_basis=70)
    assert again["action"] == "created" and Decimal(again["quantity"]) == 1


def test_mcp_cannot_reach_a_hidden_accounts_activity(env):  # noqa: F811
    call, db, accts = env
    hidden = InvestmentActivity(account_id=accts["tfsa_PRIVATE"].id, type="CONTRIBUTION",
                                trade_date=clock.today(), amount_cents=100, fee_cents=0)
    db.add(hidden)
    db.commit()
    for tool in ("delete_investment_activity", "update_investment_activity"):
        for confirm in (False, True):
            assert "Activity not found" in call(tool, activity_id=hidden.id, confirm=confirm)["error"]
