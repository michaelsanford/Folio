"""Bills and card payments in the cash flow forecast: each dollar leaves the balance once."""
from datetime import date, datetime

import pytest

from app.models.account import Account, AccountType
from app.models.recurring_item import RecurringItem
from app.models.transaction import Transaction, TransactionSplit
from tests.test_bills import ALEX, BLAIR, _monthly as _days, _txns, as_person, household  # noqa: F401
from tests.test_forecast_estimates import FORECAST, _add, _mortgage, _pay_days, chequing, mid_june  # noqa: F401


def _charge(db, account, when, amount, payee="Netflix"):
    txn = Transaction(
        account_id=account.id, transaction_date=when, raw_payee=payee, normalized_payee=payee, amount=amount
    )
    txn.splits.append(TransactionSplit(amount=amount))
    db.add(txn)
    db.commit()
    return txn


def _monthly(db, account, amount, day=20, payee="Netflix", months=range(1, 6)):
    for month in months:
        _charge(db, account, datetime(2026, month, day), amount, payee)


def _events(body, kind):
    return [(e["date"], e["description"], e["amount"]) for e in body["events"] if e["event_type"] == kind]


def _forecast(client, days=30, **params):
    query = "".join(f"&{k}={v}" for k, v in {"pay_cycle": "NONE", **params}.items())
    response = client.get(f"{FORECAST}?days={days}{query}")
    assert response.status_code == 200, response.text
    return response.json()


def _spent(body):
    return round(body["starting_balance"] - body["points"][-1]["projected_balance"], 2)


def test_a_bill_leaves_the_average_and_lands_on_its_date(client, db_session, chequing, mid_june):  # noqa: F811
    # Irregular, so not a bill itself.
    for month, day, amount in ((3, 2, -500), (4, 19, -150), (5, 11, -250)):
        _add(db_session, chequing, datetime(2026, month, day), amount)
    before = _forecast(client)
    assert before["daily_spending"] == 10.0

    _monthly(db_session, chequing, -60)
    body = _forecast(client)
    assert _events(body, "BILL") == [("2026-06-20", "Netflix", 60.0)]
    assert body["daily_spending"] == 10.0
    # 31 days of everyday spending and one bill, not two.
    assert _spent(body) == 31 * 10 + 60


def test_a_month_with_only_bills_still_counts_as_a_month(client, db_session, chequing, mid_june):  # noqa: F811
    _monthly(db_session, chequing, -60)
    _add(db_session, chequing, datetime(2026, 5, 7), -900)
    body = _forecast(client)
    # $900 over March, April and May: $300 a month.
    assert body["averaged_months"] == 3 and body["daily_spending"] == 10.0


def test_a_price_rise_leaves_no_old_charges_in_the_average(client, db_session, chequing, mid_june):  # noqa: F811
    _monthly(db_session, chequing, -15.99, months=(1, 2, 3, 4))
    _monthly(db_session, chequing, -17.99, months=(5,))
    body = _forecast(client)
    assert _events(body, "BILL") == [("2026-06-20", "Netflix", 17.99)]
    assert body["daily_spending"] == 0.0


def test_a_dismissed_bill_goes_back_to_everyday_spending(client, db_session, chequing, mid_june):  # noqa: F811
    _monthly(db_session, chequing, -60)
    bill = client.get("/api/bills").json()["items"][0]
    decided = client.post(
        "/api/bills/decisions",
        json={"account_id": bill["account_id"], "item_key": bill["item_key"], "status": "DISMISSED"},
    )
    assert decided.status_code == 200
    body = _forecast(client)
    assert _events(body, "BILL") == [] and body["daily_spending"] == 2.0


@pytest.mark.parametrize("name", ["Rent", "E-TRANSFER LANDLORD"])
def test_a_bill_entered_by_hand_claims_its_past_charges(client, db_session, chequing, mid_june, name):  # noqa: F811
    _monthly(db_session, chequing, -1500, day=1, payee="E-TRANSFER LANDLORD")
    created = client.post(
        "/api/bills",
        json={"account_id": chequing.id, "name": name, "amount": 1500, "cadence": "MONTHLY",
              "next_date": "2026-07-01", "category_id": None},
    )
    assert created.status_code == 201, created.text
    body = _forecast(client)
    assert _events(body, "BILL") == [("2026-07-01", name, 1500.0)]
    assert body["daily_spending"] == 0.0


def test_a_membership_does_not_claim_the_shopping_done_there(client, db_session, chequing, mid_june):  # noqa: F811
    for month, day, amount in ((3, 2, -500), (4, 19, -150), (5, 11, -250)):
        _charge(db_session, chequing, datetime(2026, month, day), amount, "Costco")
    _charge(db_session, chequing, datetime(2026, 5, 20), -65, "Costco")
    created = client.post(
        "/api/bills",
        json={"account_id": chequing.id, "name": "Costco", "amount": 65, "cadence": "ANNUAL",
              "next_date": "2027-05-20", "category_id": None},
    )
    assert created.status_code == 201 and created.json()["charge_count"] == 1
    # The shopping ($900 over three months) stays; only the fee leaves the average.
    assert _forecast(client)["daily_spending"] == 10.0


def test_monthly_groceries_are_a_habit_not_a_bill(client, db_session, chequing, mid_june):  # noqa: F811
    for month in range(1, 6):
        _add(db_session, chequing, datetime(2026, month, 7), -300, "groceries")
    assert client.get("/api/bills").json()["items"] == []
    assert _forecast(client)["daily_spending"] == 10.0


def test_a_mortgage_payment_is_not_also_a_bill(client, db_session, chequing, mid_june):  # noqa: F811
    """Uncategorized payments from chequing look like a bill; the loan's schedule has them."""
    _mortgage(db_session)
    payment = next(e for e in _forecast(client)["events"] if e["event_type"] == "MORTGAGE")
    day = date.fromisoformat(payment["date"]).day
    _monthly(db_session, chequing, -payment["amount"], day=day, payee="BIG BANK LOANS")
    body = _forecast(client)
    assert len(_events(body, "MORTGAGE")) == 1 and _events(body, "BILL") == []
    assert body["daily_spending"] == 0.0


def test_a_bill_with_the_same_price_as_a_loan_but_another_date_stays(client, db_session, chequing, mid_june):  # noqa: F811
    _mortgage(db_session)
    payment = next(e for e in _forecast(client)["events"] if e["event_type"] == "MORTGAGE")
    far = 20 if date.fromisoformat(payment["date"]).day < 10 else 5
    _monthly(db_session, chequing, -payment["amount"], day=far, payee="LANDLORD")
    assert len(_events(_forecast(client), "BILL")) == 1


@pytest.mark.parametrize(
    ("due_day", "paid_on"), [(16, "2026-06-16"), (25, "2026-06-25"), (3, "2026-07-03"), (31, "2026-06-30"), (None, "2026-06-30")]
)
def test_a_card_balance_is_paid_once_on_its_due_day(client, db_session, chequing, mid_june, due_day, paid_on):  # noqa: F811
    db_session.add(Account(name="Visa", type=AccountType.CREDIT_CARD, current_balance=800.0, payment_due_day=due_day))
    db_session.commit()
    body = _forecast(client, days=90)
    assert _events(body, "CARD") == [(paid_on, "Visa balance", 800.0)]
    assert body["cards_without_due_day"] == ([] if due_day else ["Visa"])
    assert _spent(body) == 800


def test_cards_with_nothing_owed_or_closed_are_not_paid(client, db_session, chequing, mid_june):  # noqa: F811
    for name, balance, active in (("Paid", 0, True), ("Credit", -50, True), ("Old", 70, False)):
        db_session.add(Account(name=name, type=AccountType.CREDIT_CARD, current_balance=balance, is_active=active))
    db_session.commit()
    body = _forecast(client)
    assert body["events"] == [] and body["cards_without_due_day"] == []


def test_a_bill_on_a_card_and_the_card_balance_do_not_overlap(client, db_session, chequing, mid_june):  # noqa: F811
    """The balance holds past charges only: June's bill is still to come, May's is owed."""
    card = Account(name="Visa", type=AccountType.CREDIT_CARD, current_balance=60.0, payment_due_day=25)
    db_session.add(card)
    db_session.commit()
    _monthly(db_session, card, -60)
    body = _forecast(client)
    assert _events(body, "CARD") == [("2026-06-25", "Visa balance", 60.0)]
    assert _events(body, "BILL") == [("2026-06-20", "Netflix", 60.0)]
    assert _spent(body) == 120


def test_a_bill_already_charged_this_month_is_not_charged_again(client, db_session, chequing, mid_june):  # noqa: F811
    _monthly(db_session, chequing, -60, day=14, months=range(1, 7))
    assert _events(_forecast(client, days=28), "BILL") == [("2026-07-14", "Netflix", 60.0)]


def test_foreign_bills_and_cards_are_converted_or_named(client, db_session, chequing, mid_june):  # noqa: F811
    from app.services.fx import record_rate

    card = Account(name="US Visa", type=AccountType.CREDIT_CARD, current_balance=100.0, currency="USD")
    db_session.add(card)
    db_session.commit()
    _monthly(db_session, card, -10)
    body = _forecast(client)
    assert body["events"] == [] and body["unconverted_currencies"] == ["USD"]
    # Left out altogether, so not said to be paid at month end either.
    assert body["cards_without_due_day"] == []
    record_rate(db_session, "USD", 1.5)
    db_session.commit()
    body = _forecast(client)
    assert _events(body, "BILL") == [("2026-06-20", "Netflix", 15.0)]
    assert _events(body, "CARD") == [("2026-06-30", "US Visa balance", 150.0)]


def test_the_estimated_pay_says_so(client, db_session, chequing, mid_june):  # noqa: F811
    _add(db_session, chequing, datetime(2026, 5, 2), 2600)
    body = _forecast(client, pay_cycle="BI_WEEKLY")
    assert (body["pay_amount"], body["pay_is_estimate"], body["next_pay_date"]) == (1200.0, True, "2026-06-19")
    body = _forecast(client, pay_cycle="BI_WEEKLY", pay_amount=900, next_pay_date="2026-06-05")
    assert (body["pay_amount"], body["pay_is_estimate"], body["next_pay_date"]) == (900.0, False, "2026-06-19")
    body = _forecast(client)
    assert (body["pay_amount"], body["pay_is_estimate"], body["next_pay_date"]) == (0.0, False, None)


@pytest.mark.parametrize("day", ["2026-12-25", "9999-12-31"])
def test_a_payday_beyond_the_window_is_reported_not_paid(client, chequing, mid_june, day):  # noqa: F811
    body = _forecast(client, pay_cycle="BI_WEEKLY", pay_amount=900, next_pay_date=day)
    assert _pay_days(body) == [] and body["next_pay_date"] == day


def test_forecast_choices_are_kept_with_the_person(client):
    saved = {"forecast": {"days": 90, "pay_cycle": "MONTHLY", "pay_amount": 2500.5, "next_pay_date": "2026-06-30"}}
    assert client.put("/api/me/preferences", json=saved).status_code == 200
    assert client.get("/api/me/preferences").json()["preferences"] == saved
    assert client.put("/api/me/preferences", json={"forecast": {"pay_amount": 0}}).status_code == 422


def test_nothing_saved_means_nothing_written(client, db_session, chequing, mid_june):  # noqa: F811
    """Looking at the forecast finds bills without recording any."""
    _monthly(db_session, chequing, -60)
    _forecast(client)
    assert db_session.query(RecurringItem).count() == 0


def test_nobody_sees_the_bills_or_cards_of_accounts_kept_from_them(as_person, household, db_session):  # noqa: F811
    names = ("Joint", "Alex Savings", "Alex Secret")
    for name in names:
        _txns(db_session, household[name], f"{name} CLUB", _days(4))
        account = db_session.get(Account, household[name])
        card = Account(name=f"{name} card", type=AccountType.CREDIT_CARD, current_balance=70.0, visibility=account.visibility)
        card.owners = list(account.owners)
        db_session.add(card)
    db_session.commit()

    everything = {*names, *(f"{name} card" for name in names)}
    alex = _forecast(as_person(*ALEX))
    assert {e["account_name"] for e in alex["events"]} == everything
    blair = _forecast(as_person(*BLAIR))
    assert {e["account_name"] for e in blair["events"]} == {"Joint", "Joint card"}
    assert blair["cards_without_due_day"] == ["Joint card"]
    assert "Alex" not in str(blair)


def _by_hand(client, account, due, cadence="MONTHLY", amount=2000):
    created = client.post(
        "/api/bills",
        json={"account_id": account.id, "name": "Insurance", "amount": amount, "cadence": cadence,
              "next_date": due, "category_id": None},
    )
    assert created.status_code == 201, created.text


def _anchor(db, day):
    db.query(RecurringItem).one().anchor_date = day
    db.commit()


def test_a_late_bill_entered_by_hand_is_still_expected(client, db_session, chequing, mid_june):  # noqa: F811
    today = date.fromisoformat(_forecast(client)["points"][0]["date"])
    _by_hand(client, chequing, today.isoformat())
    _anchor(db_session, date.fromordinal(today.toordinal() - 2))
    assert [e[0] for e in _events(_forecast(client, days=20), "BILL")] == [today.isoformat()]
    # Paid, or long overdue: on to the next date.
    paid = _charge(db_session, chequing, datetime(today.year, today.month, today.day), -2000, "Insurance")
    assert _events(_forecast(client, days=20), "BILL") == []
    db_session.delete(paid)
    _anchor(db_session, date.fromordinal(today.toordinal() - 9))
    assert _events(_forecast(client, days=20), "BILL") == []


def test_a_bill_paid_early_is_not_expected_again(client, db_session, chequing, mid_june):  # noqa: F811
    today = date.fromisoformat(_forecast(client)["points"][0]["date"])
    _by_hand(client, chequing, date.fromordinal(today.toordinal() + 14).isoformat(), "ANNUAL")
    assert len(_events(_forecast(client), "BILL")) == 1
    _charge(db_session, chequing, datetime(today.year, today.month, today.day), -2000, "Insurance")
    assert _events(_forecast(client), "BILL") == []


def test_purchases_on_a_line_of_credit_stay_in_everyday_spending(client, db_session, chequing, mid_june):  # noqa: F811
    line = Account(name="Line", type=AccountType.LINE_OF_CREDIT, currency="CAD", current_balance_cents=500000, interest_rate=6)
    db_session.add(line)
    db_session.commit()
    _monthly(db_session, line, -60)
    body = _forecast(client)
    assert _events(body, "BILL") == [] and body["daily_spending"] == 2.0
