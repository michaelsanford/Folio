"""Returns with known answers: each date is valued with what was held then."""
from datetime import date
from decimal import Decimal

import pytest

from app.models.account import Account, AccountType
from app.models.investment import (
    AssetClass,
    Holding,
    InvestmentActivity,
    InvestmentActivityType,
    Lot,
    PriceQuote,
    Security,
)
from app.services.investments.performance import account_performance

JAN, JUL, END = date(2025, 1, 1), date(2025, 7, 1), date(2026, 1, 1)
NONE = {"money_weighted": None, "time_weighted": None}


class Book:
    """A small investment account written the way the app stores one."""

    def __init__(self, db):
        self.db = db
        self.account = Account(name="Sample TFSA", type=AccountType.TFSA, currency="CAD", current_balance=0.0)
        db.add(self.account)
        db.flush()
        self.holdings: dict[str, Holding] = {}

    def security(self, symbol, asset_class=AssetClass.ETF):
        sec = self.db.query(Security).filter(Security.symbol == symbol).first()
        if sec is None:
            sec = Security(symbol=symbol, currency="CAD", asset_class=asset_class)
            self.db.add(sec)
            self.db.flush()
        return sec

    def lot(self, day, quantity, cost, symbol="FUND", closed=0, **kw):
        asset_class = AssetClass.CASH if symbol.startswith("$") else AssetClass.ETF
        if symbol not in self.holdings:
            self.holdings[symbol] = Holding(
                account_id=self.account.id, security_id=self.security(symbol, asset_class).id
            )
            self.db.add(self.holdings[symbol])
        self.holdings[symbol].lots.append(Lot(
            trade_date=day, quantity=Decimal(quantity), cost_basis_cents=cost * 100, closed_quantity=closed, **kw
        ))

    def cash(self, amount, day=JAN):
        self.lot(day, amount, amount, symbol="$CAD", is_snapshot=True)

    def price(self, day, price, symbol="FUND", **kw):
        self.db.add(PriceQuote(security_id=self.security(symbol).id, as_of_date=day, price=price, **kw))

    def act(self, kind, day, amount, symbol=None, quantity=None):
        self.db.add(InvestmentActivity(
            account_id=self.account.id, type=InvestmentActivityType[kind], trade_date=day, amount_cents=amount * 100,
            security_id=self.security(symbol).id if symbol else None, quantity=quantity,
        ))

    def contribute(self, day, amount):
        self.act("CONTRIBUTION" if amount > 0 else "WITHDRAWAL", day, amount)

    def report(self, end=END):
        self.db.flush()
        self.db.expire_all()
        return account_performance(self.db, self.account.id, end)

    def returns(self, end=END):
        return self.report(end)["returns"]

    def implied(self):
        """Dollars counted as put in without a contribution to say so."""
        return self.report()["implied_contributions_cents"] // 100


@pytest.fixture
def book(db_session):
    return Book(db_session)


def _pair(returns):
    return returns["money_weighted"], returns["time_weighted"]


def _two_contributions(book, *prices):
    """$10,000 in on 1 January and again on 1 July, each invested that day."""
    january, july, end = prices
    for day, price in ((JAN, january), (JUL, july)):
        book.contribute(day, 10_000)
        book.lot(day, Decimal(10_000) / price, 10_000)
        book.price(day, price)
    book.price(END, end)


def test_flat_price_with_two_contributions_returns_nothing(book):
    _two_contributions(book, 100, 100, 100)
    returns = book.returns()
    assert _pair(returns["ALL"]) == (pytest.approx(0, abs=0.01), 0.0)
    assert _pair(returns["1Y"]) == (pytest.approx(0, abs=0.01), 0.0)
    assert _pair(returns["1M"]) == (pytest.approx(0, abs=0.01), 0.0)


def test_price_doubling_before_the_second_contribution(book):
    _two_contributions(book, 100, 200, 200)
    all_time = book.returns()["ALL"]
    assert all_time["time_weighted"] == 100.0
    # 10,000 for the year and 10,000 for half of it became 30,000:
    # 1.695 + 1.695 ** (184 / 365) = 3.
    assert all_time["money_weighted"] == pytest.approx(69.5, abs=0.1)


def test_price_doubling_after_the_second_contribution(book):
    _two_contributions(book, 100, 100, 200)
    all_time = book.returns()["ALL"]
    assert all_time["time_weighted"] == 100.0
    # 10,000 for the year and 10,000 for half of it became 40,000:
    # 2.4341 + 2.4341 ** (184 / 365) = 4.
    assert all_time["money_weighted"] == pytest.approx(143.41, abs=0.05)


def test_a_price_missing_on_the_flow_date_leaves_only_the_money_weighted_return(book):
    """Nothing says what January's units were worth in July."""
    for day in (JAN, JUL):
        book.contribute(day, 10_000)
        book.lot(day, 100, 10_000)
    book.price(END, 100)
    returns = book.returns()
    assert _pair(returns["ALL"]) == (pytest.approx(0, abs=0.01), None)
    # The value a year ago is as unknown, but nothing was held then.
    assert returns["3M"] == NONE


def test_withdrawal(book):
    book.contribute(JAN, 20_000)
    book.lot(JAN, 200, 20_000, closed=100)
    book.price(JAN, 100)
    book.price(JUL, 150)
    book.act("SELL", JUL, 15_000, "FUND", 100)
    book.contribute(JUL, -15_000)
    book.price(END, 150)
    returns = book.returns()
    assert returns["ALL"]["time_weighted"] == 50.0
    assert returns["1M"] == {"money_weighted": pytest.approx(0, abs=0.01), "time_weighted": 0.0}


def test_withdrawing_everything_ends_the_growth(book):
    book.contribute(JAN, 10_000)
    book.lot(JAN, 100, 10_000, closed=100)
    book.price(JAN, 100)
    book.price(JUL, 120)
    book.act("SELL", JUL, 12_000, "FUND", 100)
    book.contribute(JUL, -12_000)
    book.price(END, 500)
    assert book.returns()["ALL"]["time_weighted"] == 20.0


def test_a_contribution_waits_as_cash_until_it_is_invested(book):
    book.contribute(JAN, 10_000)
    book.lot(JAN, 100, 10_000)
    book.contribute(JUL, 10_000)
    book.lot(date(2025, 7, 20), 100, 10_000)
    for day, price in ((JAN, 100), (JUL, 100), (date(2025, 7, 20), 100), (END, 110)):
        book.price(day, price)
    returns = book.returns()
    assert returns["ALL"]["time_weighted"] == 10.0
    book.contribute(date(2025, 7, 10), 5_000)  # still uninvested, and no cash position says so
    assert book.returns()["ALL"] == NONE


def test_a_period_opening_while_the_money_is_still_cash(book):
    """On 2 December, 30 days before the end, half the account is cash."""
    book.contribute(JAN, 20_000)
    book.lot(JAN, 100, 10_000)
    book.lot(date(2025, 12, 10), 100, 10_000)
    for day, price in ((JAN, 100), (date(2025, 12, 10), 100), (END, 120)):
        book.price(day, price)
    assert book.returns()["1M"]["time_weighted"] == 20.0


def test_cash_position_counts_on_every_date(book):
    book.contribute(JAN, 10_000)
    book.lot(JAN, 50, 5_000)
    book.cash(5_000)
    book.price(JAN, 100)
    book.price(date(2025, 12, 2), 100)
    book.price(END, 120)
    returns = book.returns()
    assert returns["ALL"]["time_weighted"] == 10.0, "half the money made 20%"
    assert returns["1M"]["time_weighted"] == 10.0


def test_only_cash_earns_nothing(book):
    book.contribute(JAN, 1_000)
    book.cash(1_000)
    assert book.returns()["ALL"] == {"money_weighted": pytest.approx(0, abs=0.01), "time_weighted": 0.0}


def test_a_small_unspent_remainder_is_not_a_loss(book):
    book.contribute(JAN, 10_000)
    book.lot(JAN, 99, 9_900)
    book.price(JAN, 100)
    book.price(END, 100)
    assert _pair(book.returns()["ALL"]) == (pytest.approx(0, abs=0.01), 0.0)


def test_dividends_are_part_of_the_return(book):
    book.contribute(JAN, 10_000)
    book.lot(JAN, 100, 10_000)
    book.act("DIVIDEND", JUL, 500, "FUND")
    book.cash(500, day=JUL)
    book.price(JAN, 100)
    book.price(END, 100)
    assert book.returns()["ALL"]["time_weighted"] == 5.0


def test_a_sale_kept_as_cash(book):
    book.contribute(JAN, 10_000)
    book.lot(JAN, 100, 10_000, closed=50)
    book.price(JAN, 100)
    book.price(JUL, 200)
    book.act("SELL", JUL, 10_000, "FUND", 50)
    book.cash(10_000, day=JUL)
    book.price(END, 100)
    # Doubled, sold half at 200, and the rest fell back: 10,000 + 5,000.
    assert book.returns()["ALL"]["time_weighted"] == 50.0


def test_a_sale_nobody_dated_leaves_the_past_unknown(book):
    book.contribute(JAN, 10_000)
    book.lot(JAN, 100, 10_000, closed=50)
    book.price(JAN, 100)
    book.price(END, 200)
    assert all(r == NONE for r in book.returns().values())


def test_a_position_sold_and_removed_leaves_the_time_before_unknown(book):
    book.contribute(JAN, 10_000)
    book.lot(JUL, 100, 10_000)
    book.act("SELL", JUL, 10_000, "GONE", 10)
    for day in (JAN, JUL, date(2025, 12, 2), END):
        book.price(day, 100)
    returns = book.returns()
    assert returns["ALL"]["time_weighted"] is None
    assert returns["1M"]["time_weighted"] == 0.0


@pytest.mark.parametrize("marked", [True, None])
def test_a_fresh_holdings_import_has_no_past(book, marked):
    """The import dates the position to the export day, whenever it was bought.

    ``None``: a lot imported before Folio kept note of it.
    """
    imported = date(2025, 12, 15)
    book.contribute(JAN, 10_000)
    book.contribute(JUL, 10_000)
    book.lot(imported, 100, 20_000, is_snapshot=marked)
    book.price(imported, 300, source="IMPORT")
    book.price(END, 300)
    returns = book.returns()
    assert returns["1M"] == returns["3M"] == NONE
    assert returns["ALL"]["time_weighted"] is None, "the value on 1 July is unknown"
    # What went in, when, and what it is worth now are all known.
    assert returns["ALL"]["money_weighted"] == pytest.approx(69.5, abs=0.1)


def test_an_import_with_nothing_else_recorded_has_no_returns_until_later(book):
    book.lot(date(2025, 11, 1), 100, 20_000, is_snapshot=True)
    book.cash(500, day=date(2025, 11, 1))
    for day, price in ((date(2025, 11, 1), 200), (date(2025, 12, 2), 200), (END, 210)):
        book.price(day, price)
    returns = book.returns()
    assert returns["1M"]["time_weighted"] == pytest.approx(4.88)  # 1,000 on 20,500
    assert all(returns[p] == NONE for p in ("3M", "1Y", "ALL"))


def test_a_purchase_nobody_funded_is_not_growth(book):
    """No contribution covers July's purchase, so it counts as money put in then."""
    book.contribute(JAN, 10_000)
    book.lot(JAN, 100, 10_000)
    book.lot(JUL, 100, 10_000)
    for day in (JAN, JUL, date(2025, 12, 2), END):
        book.price(day, 100)
    returns = book.returns()
    assert all(_pair(returns[p]) == (pytest.approx(0, abs=0.01), 0.0) for p in ("1M", "3M", "1Y", "ALL"))
    assert book.implied() == 10_000


def _two_purchases(book, *prices):
    """What the web app records: $10,000 of lots on 1 January and on 1 July, no contributions."""
    january, july, end = prices
    for day, price in ((JAN, january), (JUL, july)):
        book.lot(day, Decimal(10_000) / price, 10_000)
        book.price(day, price)
    book.price(END, end)


def test_purchases_alone_at_a_flat_price_return_nothing(book):
    _two_purchases(book, 100, 100, 100)
    returns = book.returns()
    assert all(_pair(returns[p]) == (pytest.approx(0, abs=0.01), 0.0) for p in ("1M", "3M", "1Y", "ALL"))
    assert book.implied() == 20_000


@pytest.mark.parametrize(("july", "money_weighted"), [(200, 69.5), (100, 143.41)])
def test_purchases_alone_return_what_funded_ones_do(book, july, money_weighted):
    """The price doubles before the second purchase, or after it: the same
    answers as with both contributions recorded."""
    _two_purchases(book, 100, july, 200)
    all_time = book.returns()["ALL"]
    assert all_time == {"money_weighted": pytest.approx(money_weighted, abs=0.1), "time_weighted": 100.0}


def test_a_commission_nobody_funded_is_a_cost(book):
    book.lot(JAN, 100, 10_000, fee_cents=100_00)
    book.price(JAN, 100)
    book.price(END, 101)
    assert _pair(book.returns()["ALL"]) == (pytest.approx(0, abs=0.01), 0.0)
    assert book.implied() == 10_100


def test_only_the_part_the_recorded_cash_cannot_pay_is_implied(book):
    """$10,000 in, $6,000 spent, then a $10,000 purchase: $6,000 more came in."""
    book.contribute(JAN, 10_000)
    book.lot(JAN, 60, 6_000)
    book.lot(JUL, 50, 10_000)
    for day, price in ((JAN, 100), (JUL, 200), (END, 200)):
        book.price(day, price)
    all_time = book.returns()["ALL"]
    assert book.implied() == 6_000
    assert all_time["time_weighted"] == 60.0, "$6,000 of the $10,000 doubled, the rest was cash"
    # 10,000 for the year and 6,000 for half of it became 22,000:
    # 1.4644 + 0.6 * 1.4644 ** (184 / 365) = 2.2 (times 10,000).
    x = 1 + all_time["money_weighted"] / 100
    assert x + 0.6 * x ** (184 / 365) == pytest.approx(2.2, abs=0.001)


def test_rows_of_one_day_net_before_anything_is_implied(book):
    book.lot(JUL, 100, 10_000)
    book.lot(JUL, 50, 5_000, symbol="OTHER")
    book.contribute(JUL, 15_000)
    for symbol in ("FUND", "OTHER"):
        book.price(JUL, 100, symbol)
    assert book.returns()["ALL"]["time_weighted"] == 0.0
    assert book.implied() == 0


@pytest.mark.parametrize("amount", [10_000, 100])
def test_a_contribution_dated_after_its_purchase_is_not_counted_twice(book, amount):
    """However small: $100 late would hide among the cash an account may leave unlisted."""
    book.contribute(JAN, 20_000)
    book.lot(JAN, 200, 20_000)
    book.lot(JUL, amount // 100, amount)
    book.contribute(date(2025, 7, 4), amount)
    for day in (JAN, JUL, date(2025, 7, 4), END):
        book.price(day, 100)
    returns = book.returns()
    assert returns["ALL"] == returns["1Y"] == NONE
    assert returns["3M"]["time_weighted"] == 0.0, "settled by then"
    assert book.implied() == 0


def test_a_period_opening_between_a_purchase_and_its_late_contribution(book):
    """On 2 December the purchase is in and its money is still to come."""
    book.lot(date(2025, 12, 1), 100, 10_000)
    book.contribute(date(2025, 12, 4), 10_000)
    book.lot(date(2025, 12, 20), 100, 10_000)
    for day in (date(2025, 12, 1), date(2025, 12, 4), date(2025, 12, 20), END):
        book.price(day, 100)
    assert book.returns()["1M"] == NONE


def test_money_recorded_earlier_and_never_spent_may_pay_for_a_purchase(book):
    """$6,000 of January's money is unaccounted for, so December's purchase may not be new money."""
    book.contribute(JAN, 10_000)
    book.lot(JAN, 40, 4_000)
    book.lot(date(2025, 12, 10), 20, 2_000)
    for day in (JAN, date(2025, 12, 2), date(2025, 12, 10), END):
        book.price(day, 100)
    returns = book.returns()
    assert returns["ALL"] == returns["1M"] == NONE


def test_a_purchase_after_an_import_is_money_put_in(book):
    imported = date(2025, 11, 1)
    book.lot(imported, 100, 5_000, is_snapshot=True)
    book.cash(500, day=imported)
    book.lot(date(2025, 12, 17), 50, 10_000)
    for day, price in ((imported, 100), (date(2025, 12, 2), 100), (date(2025, 12, 17), 200), (END, 200)):
        book.price(day, price)
    returns = book.returns()
    # 10,500 became 20,500; the 500 in cash is still there, so all 10,000 was new.
    assert returns["1M"]["time_weighted"] == pytest.approx(95.24)
    assert book.implied() == 10_000
    assert returns["3M"] == returns["ALL"] == NONE, "when the import was bought is unknown"


def test_a_purchase_the_cash_position_could_pay_for_is_unknown(book):
    """It would have used the cash, yet the cash is still all there."""
    book.contribute(JAN, 15_000)
    book.lot(JAN, 100, 10_000)
    book.cash(5_000)
    book.lot(JUL, 30, 3_000)
    for day in (JAN, JUL, date(2025, 12, 2), END):
        book.price(day, 100)
    returns = book.returns()
    assert returns["ALL"] == returns["1Y"] == NONE
    assert returns["1M"]["time_weighted"] == 0.0


def test_a_withdrawal_nobody_funded_is_unknown(book):
    """Only a purchase shows money went in; here a sale is missing."""
    book.lot(JAN, 100, 10_000)
    book.contribute(JUL, -5_000)
    for day in (JAN, JUL, END):
        book.price(day, 100)
    assert book.returns()["ALL"] == NONE


def test_proceeds_of_a_position_bought_off_the_record_imply_nothing(book):
    """GONE's cost is unknown, so what it paid for would look like growth."""
    book.act("SELL", JUL, 10_000, "GONE", 10)
    book.lot(date(2025, 8, 1), 150, 15_000)
    for day in (JUL, date(2025, 8, 1), END):
        book.price(day, 100)
    assert book.returns()["ALL"] == NONE


def test_unspent_proceeds_are_not_taken_as_withdrawn(book):
    book.lot(JAN, 100, 10_000, closed=50)
    book.act("SELL", JUL, 5_000, "FUND", 50)
    for day in (JAN, JUL, date(2025, 12, 2), END):
        book.price(day, 100)
    returns = book.returns()
    assert returns["ALL"] == returns["1Y"] == NONE
    assert returns["1M"]["time_weighted"] == 0.0


def test_a_position_never_priced_stays_at_cost(book):
    book.contribute(JAN, 10_000)
    book.lot(JAN, 100, 10_000)
    assert _pair(book.returns()["ALL"]) == (pytest.approx(0, abs=0.01), 0.0)


def test_a_past_report_leaves_out_later_purchases(book):
    _two_contributions(book, 100, 120, 120)
    book.db.flush()
    report = account_performance(book.db, book.account.id, date(2025, 6, 1))
    assert report["market_value_cents"] == 1_000_000
    assert report["returns"]["ALL"]["time_weighted"] == 0.0


def test_a_lot_dated_after_the_report_is_not_growth(book, monkeypatch):
    from app.core import clock

    monkeypatch.setattr(clock, "today", lambda: END)
    _two_contributions(book, 100, 100, 100)
    book.lot(date(2026, 2, 1), 100, 10_000)
    assert all(r == NONE for r in book.returns().values())


def _money_added(book):
    report = account_performance(book.db, book.account.id, END)
    return report["net_invested_basis"], report["net_invested_cents"] // 100, report["market_growth_cents"] // 100


def test_money_added_agrees_with_the_returns(book):
    """Purchases alone at a flat price: no return, and no market growth either."""
    _two_purchases(book, 100, 100, 100)
    assert book.returns()["ALL"]["time_weighted"] == 0.0
    assert _money_added(book) == ("WITH_PURCHASES", 20_000, 0)


def test_money_added_is_the_recorded_contributions_when_they_cover_everything(book):
    _two_contributions(book, 100, 100, 110)
    book.returns()
    assert _money_added(book) == ("RECORDED", 20_000, 2_000)


def test_money_added_is_the_cost_when_only_an_import_is_known(book):
    book.lot(date(2025, 11, 1), 100, 20_000, is_snapshot=True)
    book.cash(500, day=date(2025, 11, 1))
    book.price(date(2025, 11, 1), 200)
    book.price(END, 210)
    book.returns()
    assert _money_added(book) == ("COST", 20_500, 1_000)
