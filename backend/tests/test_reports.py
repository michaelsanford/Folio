"""GET /api/analytics/report, and the dashboard asked for a particular month."""
from datetime import date, datetime
from decimal import Decimal
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest

from app.core import clock
from app.core.household import current_household_id
from app.models.account import Account, AccountType
from app.models.app_user import AppUser
from app.models.category import Category, CategoryType
from app.models.household import HouseholdMember
from app.models.household_unit import Household
from app.models.tag import Tag, TransactionTag
from app.models.transaction import Transaction, TransactionSplit
from app.services.analytics.spending import analyze_spending, compared_range
from app.services.fx import record_rate
from tests.b_query_counter import count_queries
from tests.test_account_visibility import household  # noqa: F401 - fixture
from tests.test_people_and_roles import as_person, invited  # noqa: F401 - fixture

GROUPINGS = ["category", "payee", "member", "account", "tag"]


@pytest.fixture
def books(db_session):
    db = db_session

    def add(obj):
        db.add(obj)
        db.commit()
        return obj

    def account(name="Chequing", currency="CAD"):
        return add(Account(name=name, type=AccountType.CHECKING, currency=currency, current_balance=0))

    def category(name, type_=CategoryType.EXPENSE, **style):
        return add(Category(name=name, slug=name.lower().replace(" ", "-"), type=type_, **style)).id

    def tag(name, color=None, **kwargs):
        kwargs.setdefault("household_id", current_household_id(db))
        return add(Tag(name=name, name_key=name.casefold(), color=color, **kwargs)).id

    main = account()

    def txn(when, *splits, payee="Shop", account=main, tags=(), member=None, **kwargs):
        """``splits`` are (category id or None, amount)."""
        row = Transaction(
            account_id=account.id,
            transaction_date=datetime.combine(when, datetime.min.time()),
            raw_payee=payee,
            normalized_payee=payee,
            amount=sum(Decimal(str(amount)) for _, amount in splits),
            assigned_member_id=member,
            **kwargs,
        )
        row.splits = [TransactionSplit(category_id=c, amount=amount) for c, amount in splits]
        add(row)
        for tag_id in tags:
            add(TransactionTag(transaction_id=row.id, tag_id=tag_id, household_id=current_household_id(db)))
        return row

    return SimpleNamespace(
        db=db,
        add=add,
        main=main,
        account=account,
        category=category,
        tag=tag,
        txn=txn,
        food=category("T Food", color="green", icon="utensils"),
        fun=category("T Fun"),
        pay=category("T Pay", CategoryType.INCOME),
        move=category("T Move", CategoryType.TRANSFER),
    )


def report(client, start="2026-03-01", end="2026-03-31", **params):
    res = client.get("/api/analytics/report", params={"start": start, "end": end, **params})
    assert res.status_code == 200, res.text
    return res.json()


def totals(body):
    return {g["label"]: g["total"] for g in body["groups"]}


@pytest.fixture
def march(books):
    b = books
    record_rate(b.db, "USD", Decimal("1.3777"))
    usd = b.account("US", "USD")
    trip, claim = b.tag("Trip", "blue"), b.tag("Claim")
    b.txn(date(2026, 3, 1), (b.food, -100.10), payee="Grocer", tags=[trip])
    b.txn(date(2026, 3, 31), (b.food, -30.00), (b.fun, -12.34), payee="Megastore", tags=[trip, claim])
    b.txn(date(2026, 3, 6), (b.food, 15.00), payee="Grocer")  # refund
    b.txn(date(2026, 3, 7), (None, -7.77), payee="Mystery")
    b.txn(date(2026, 3, 9), (b.pay, 3000.00), payee="Employer")
    b.txn(date(2026, 3, 11), (b.move, -500.00), payee="Card payment", tags=[trip])
    for day, category in ((14, b.food), (15, b.fun), (16, None)):
        b.txn(date(2026, 3, day), (category, -1.01), payee="US shop", account=usd)
    b.txn(date(2026, 4, 1), (b.food, -2000.00))
    b.trip, b.claim, b.usd = trip, claim, usd
    return b


@pytest.mark.parametrize("group_by", GROUPINGS)
def test_totals_equal_the_dashboard_and_the_analysis(client, march, group_by):
    flow = client.get("/api/analytics/dashboard?year=2026&month=3").json()["monthly_cash_flow"]
    assert flow["total_expenses"] > 0
    for kind, expected in (("expense", flow["total_expenses"]), ("income", flow["total_income"])):
        body = report(client, group_by=group_by, kind=kind)
        assert body["total"] == expected
        assert analyze_spending(march.db, date(2026, 3, 1), date(2026, 3, 31), group_by, kind=kind)["total"] == expected
        assert body["months"] == [
            {"month": "2026-03", "total": expected, "previous_month": None, "previous_total": None}
        ]
        assert body["previous_total"] is None and body["previous_start"] is None
        assert body["previous_has_records"] is None and body["currency"] == "CAD"
        assert body["groups_overlap"] is (group_by == "tag")
        assert all(g["previous_total"] is None for g in body["groups"])


def test_categories_refunds_splits_and_uncategorized(client, march):
    body = report(client)
    groups = {g["label"]: g for g in body["groups"]}
    # 100.10 + 30 - 15 + 1.01 USD at 1.3777
    assert groups["T Food"]["total"] == 116.49
    assert (groups["T Food"]["color"], groups["T Food"]["icon"]) == ("green", "utensils")
    assert groups["T Food"]["transaction_count"] == 4
    assert groups["T Fun"]["total"] == 13.73
    assert (groups["Uncategorized"]["id"], groups["Uncategorized"]["total"]) == ("uncategorized", 9.16)
    assert groups["Uncategorized"]["color"] is None
    assert body["total"] == 139.38
    # The split counts in two categories but once overall.
    assert body["transaction_count"] == sum(g["transaction_count"] for g in body["groups"]) - 1
    assert "T Move" not in groups


def test_tags_overlap_and_the_rest_are_untagged(client, march):
    body = report(client, group_by="tag")
    assert totals(body) == {"Trip": 142.44, "Untagged": -3.06, "Claim": 42.34}
    groups = {g["id"]: g for g in body["groups"]}
    assert (groups[march.trip]["color"], groups[march.trip]["icon"]) == ("blue", None)
    assert groups["untagged"]["share_percent"] == -2.2
    assert body["total"] == 139.38
    assert body["transaction_count"] == 7


def test_tag_filter_counts_all_splits_once(client, march):
    body = report(client, tag_id=march.trip)
    assert totals(body) == {"T Food": 130.10, "T Fun": 12.34}
    assert (body["total"], body["transaction_count"]) == (142.44, 2)
    both = report(client, group_by="tag", tag_id=march.claim)
    assert totals(both) == {"Trip": 42.34, "Claim": 42.34}
    assert (both["total"], both["transaction_count"]) == (42.34, 1)


def test_another_households_tags_are_not_there(client, march):
    other = march.add(Household())
    theirs = march.tag("Theirs", household_id=other.id)
    res = client.get("/api/analytics/report?start=2026-03-01&end=2026-03-31&tag_id=" + theirs)
    assert res.status_code == 404
    march.txn(date(2026, 3, 20), (march.food, -5), payee="Odd", tags=[theirs])
    assert "Theirs" not in totals(report(client, group_by="tag"))


def test_other_filters(client, march):
    alex = march.add(HouseholdMember(name="Alex")).id
    march.txn(date(2026, 3, 20), (march.fun, -40), member=alex)
    assert totals(report(client, group_by="member"))["Alex"] == 40.0
    assert report(client, member_id=alex)["total"] == 40.0
    assert report(client, member_id="unassigned")["total"] == 139.38
    assert report(client, account_id=march.usd.id)["total"] == 4.17
    assert report(client, category_id="uncategorized")["total"] == 9.16
    assert report(client, category_id=march.fun)["total"] == 53.73


def test_a_currency_without_a_rate_is_named_and_left_out(client, books):
    euro = books.account("Euro", "EUR")
    books.txn(date(2025, 3, 2), (books.food, -10), account=euro)
    books.txn(date(2026, 3, 2), (books.food, -10))
    body = report(client, compare="previous_year")
    assert (body["total"], body["previous_total"], body["unconverted_currencies"]) == (10.0, 0.0, ["EUR"])
    assert report(client)["unconverted_currencies"] == []


@pytest.mark.parametrize(
    "start, end, compare, expected",
    [
        ("2024-02-01", "2024-02-29", "previous_year", ("2023-02-01", "2023-02-28")),
        ("2025-02-01", "2025-02-28", "previous_year", ("2024-02-01", "2024-02-29")),
        ("2024-02-29", "2024-02-29", "previous_year", ("2023-02-28", "2023-02-28")),
        ("2024-02-10", "2024-02-29", "previous_year", ("2023-02-10", "2023-02-28")),
        ("2026-03-05", "2026-04-20", "previous_year", ("2025-03-05", "2025-04-20")),
        ("2026-01-01", "2026-12-31", "previous_year", ("2025-01-01", "2025-12-31")),
        ("2026-03-01", "2026-03-31", "previous_period", ("2026-02-01", "2026-02-28")),
        ("2026-01-01", "2026-03-31", "previous_period", ("2025-10-01", "2025-12-31")),
        ("2026-01-01", "2026-12-31", "previous_period", ("2025-01-01", "2025-12-31")),
        ("2026-03-01", "2026-03-30", "previous_period", ("2026-01-30", "2026-02-28")),
        ("2026-03-02", "2026-03-31", "previous_period", ("2026-01-31", "2026-03-01")),
        ("2026-01-03", "2026-01-09", "previous_period", ("2025-12-27", "2026-01-02")),
    ],
)
def test_the_dates_compared_with(start, end, compare, expected):
    got = compared_range(date.fromisoformat(start), date.fromisoformat(end), compare)
    assert tuple(d.isoformat() for d in got) == expected


def test_comparing_lists_both_periods_and_lines_up_months(client, books):
    b = books
    b.txn(date(2025, 12, 5), (b.food, -50))
    b.txn(date(2025, 12, 6), (b.fun, -70))
    b.txn(date(2026, 1, 1), (b.pay, 10))
    b.txn(date(2026, 1, 10), (b.food, -80))
    b.txn(date(2026, 3, 10), (b.food, -20))

    body = report(client, "2026-01-01", "2026-03-31", compare="previous_period")
    assert (body["previous_start"], body["previous_end"]) == ("2025-10-01", "2025-12-31")
    assert (body["total"], body["previous_total"], body["previous_has_records"]) == (100.0, 120.0, True)
    assert [(g["label"], g["total"], g["previous_total"], g["transaction_count"], g["share_percent"])
            for g in body["groups"]] == [("T Food", 100.0, 50.0, 2, 100.0), ("T Fun", 0.0, 70.0, 0, 0.0)]
    assert [tuple(m.values()) for m in body["months"]] == [
        ("2026-01", 80.0, "2025-10", 0.0),
        ("2026-02", 0.0, "2025-11", 0.0),
        ("2026-03", 20.0, "2025-12", 120.0),
    ]


def test_a_partial_range_with_more_earlier_months(client, books):
    b = books
    b.txn(date(2026, 1, 31), (b.food, -5))
    b.txn(date(2026, 3, 1), (b.food, -7))
    body = report(client, "2026-03-02", "2026-03-31", compare="previous_period")
    # 31 January to 1 March touches three months; March alone has one to show.
    assert body["previous_total"] == 12.0
    assert body["months"] == [{"month": "2026-03", "total": 0.0, "previous_month": "2026-01", "previous_total": 5.0}]


def test_has_records_looks_at_either_kind_and_every_category(client, books):
    b = books
    assert report(client, compare="previous_year")["previous_has_records"] is False
    b.txn(date(2025, 3, 5), (b.move, -5))
    assert report(client, compare="previous_year")["previous_has_records"] is False
    b.txn(date(2025, 3, 5), (b.pay, 5))
    body = report(client, compare="previous_year", category_id=b.food)
    assert body["previous_has_records"] is True and body["previous_total"] == 0.0


def test_a_future_range_is_left_as_asked(client, books):
    body = report(client, "2099-11-01", "2100-02-28")
    assert (body["start"], body["end"]) == ("2099-11-01", "2100-02-28")
    assert [m["month"] for m in body["months"]] == ["2099-11", "2099-12", "2100-01", "2100-02"]
    assert body["total"] == 0.0 and body["groups"] == [] and body["other"] is None


def test_the_rest_are_summed_in_other(client, books):
    b = books
    for i in range(203):
        b.txn(date(2026, 3, 2), (b.food, -(1000 - i)), payee=f"P{i:03d}")
    b.txn(date(2025, 3, 2), (b.food, -4), payee="P202")
    b.txn(date(2025, 3, 2), (b.food, -9), payee="Gone")
    body = report(client, group_by="payee", compare="previous_year")
    assert len(body["groups"]) == 200
    # P200 to P202, and the payee only the earlier year has (sorted last: nothing now).
    assert body["other"] == {"group_count": 4, "total": 2397.0, "previous_total": 13.0}
    assert sum(g["total"] for g in body["groups"]) + body["other"]["total"] == body["total"]
    assert report(client, group_by="payee")["other"]["previous_total"] is None


@pytest.mark.parametrize(
    "query, status, message",
    [
        ("start=2026-03-02&end=2026-03-01", 422, "on or after"),
        ("start=1899-12-31&end=1900-03-01", 422, "between 1900 and 2100"),
        ("start=2026-03-02&end=2101-01-01", 422, "between 1900 and 2100"),
        ("start=2016-03-01&end=2026-03-01", 422, "10 years"),
        ("start=2026-03-01&end=2026-03-31&account_id=nope", 404, "Account not found"),
        ("start=2026-03-01&end=2026-03-31&category_id=nope", 404, "Category not found"),
        ("start=2026-03-01&end=2026-03-31&member_id=nope", 404, "member not found"),
        ("start=2026-03-01&end=2026-03-31&tag_id=nope", 404, "Tag not found"),
    ],
)
def test_refusals(client, books, query, status, message):
    res = client.get(f"/api/analytics/report?{query}")
    assert res.status_code == status
    assert message in res.json()["detail"]


def test_ten_years_and_transfer_categories(client, books):
    assert len(report(client, "2016-03-01", "2026-02-28", compare="previous_year")["months"]) == 120
    assert report(client, "1900-01-01", "1900-01-31", compare="previous_period")["previous_start"] == "1899-12-01"
    res = client.get(f"/api/analytics/report?start=2026-03-01&end=2026-03-31&category_id={books.move}")
    assert res.status_code == 422 and "Transfer categories" in res.json()["detail"]


@pytest.mark.parametrize("group_by", GROUPINGS)
def test_the_query_count_does_not_grow_with_the_data(client, march, group_by):
    params = {"group_by": group_by, "compare": "previous_year", "tag_id": march.trip, "account_id": march.main.id}
    with count_queries(march.db) as small:
        report(client, **params)
    for i in range(20):
        member = march.add(HouseholdMember(name=f"M{i}")).id
        march.txn(date(2026, 3, 2), (march.category(f"C{i}"), -1), payee=f"P{i}", member=member,
                  tags=[march.trip, march.tag(f"Tag {i}")])
        march.txn(date(2025, 3, 2), (march.food, -1), payee=f"Q{i}", tags=[march.trip])
    with count_queries(march.db) as large:
        report(client, "2021-03-01", **params)
    assert len(large) == len(small) <= 15


@pytest.fixture
def secrets(household, db_session):  # noqa: F811
    """Tag, member and earlier spending on each of Alex's accounts."""
    accounts = {name: household[name] for name in ("Joint", "Alex Savings", "Alex Secret")}
    home_id = current_household_id(db_session)
    for position, (name, account_id) in enumerate(accounts.items()):
        tag = Tag(name=f"{name} tag", name_key=f"{name} tag".casefold(), household_id=home_id)
        db_session.add(tag)
        for year in (2025, 2026):
            row = Transaction(
                account_id=account_id, transaction_date=datetime(year, 2, 2), raw_payee=f"{name} payee",
                amount=-(10 ** (position + 1)), assigned_member_id=household["alex"],
            )
            row.splits.append(TransactionSplit(amount=row.amount))
            db_session.add(row)
            db_session.flush()
            db_session.add(TransactionTag(transaction_id=row.id, tag_id=tag.id, household_id=home_id))
        household[f"{name} tag"] = tag.id
    db_session.commit()
    return household


@pytest.mark.parametrize("group_by", GROUPINGS)
def test_hidden_accounts_add_nothing(as_person, secrets, group_by):  # noqa: F811
    blair = as_person("blair-sub", "blair@example.com")
    body = report(blair, "2026-02-01", "2026-02-28", group_by=group_by, compare="previous_year")
    # Joint only: 5 and 10 this year, 10 the year before.
    assert (body["total"], body["previous_total"], body["transaction_count"]) == (15.0, 10.0, 2)
    assert sum(m["previous_total"] for m in body["months"]) == 10.0
    assert body["other"] is None
    assert "Alex Savings" not in str(body) and "Alex Secret" not in str(body)

    for name in ("Alex Savings", "Alex Secret"):
        res = blair.get(f"/api/analytics/report?start=2026-02-01&end=2026-02-28&account_id={secrets[name]}")
        assert (res.status_code, res.json()["detail"]) == (404, "Account not found.")
        hidden = report(blair, "2026-02-01", "2026-02-28", tag_id=secrets[f"{name} tag"], compare="previous_year")
        assert (hidden["total"], hidden["previous_total"], hidden["groups"]) == (0.0, 0.0, [])
        assert hidden["transaction_count"] == 0 and hidden["previous_has_records"] is False

    alex = as_person("alex-sub", "alex@example.com")
    assert report(alex, "2026-02-01", "2026-02-28", group_by=group_by)["total"] == 1125.0


def test_earlier_records_on_hidden_accounts_are_not_hinted_at(as_person, secrets, db_session):  # noqa: F811
    db_session.add(Transaction(account_id=secrets["Alex Secret"], transaction_date=datetime(2020, 2, 2),
                               raw_payee="Old", amount=-1, splits=[TransactionSplit(amount=-1)]))
    db_session.commit()
    blair = as_person("blair-sub", "blair@example.com")
    body = report(blair, "2021-02-01", "2021-02-28", compare="previous_year")
    assert body["previous_has_records"] is False


def test_a_viewer_can_read(as_person, household, db_session):  # noqa: F811
    db_session.add(AppUser(user_key="cognito:viewer-sub", role="VIEWER", status="ACTIVE"))
    db_session.commit()
    assert report(as_person("viewer-sub"), "2026-02-01", "2026-02-28")["total"] == 5.0


# ------------------------------------------------------------ the dashboard's month


@pytest.mark.parametrize(
    "query",
    ["year=1999&month=1", "year=2101&month=1", "year=99999&month=1", "year=2026&month=0", "month=13", "year=2026"],
)
def test_the_dashboard_refuses_a_silly_month(client, query):
    assert client.get(f"/api/analytics/dashboard?{query}").status_code == 422


def test_the_dashboard_for_past_and_later_months(client, books, monkeypatch):
    monkeypatch.setattr(clock, "now_local", lambda: datetime(2026, 11, 10, 12, tzinfo=ZoneInfo("America/Toronto")))
    b = books
    b.txn(date(2026, 2, 28), (b.food, -40))
    b.txn(date(2026, 3, 31), (b.fun, -60))
    b.txn(date(2026, 3, 5), (b.pay, 500))
    b.txn(date(2027, 1, 3), (b.food, -9))

    body = client.get("/api/analytics/dashboard?year=2026&month=3").json()
    flow = body["monthly_cash_flow"]
    assert (flow["total_income"], flow["total_expenses"]) == (500.0, 60.0)
    assert (flow["previous"]["start"], flow["previous"]["end"]) == ("2026-02-01", "2026-02-28")
    assert flow["previous"]["total_expenses"] == 40.0
    assert [(c["category_name"], c["amount"]) for c in body["category_spending"]] == [("T Fun", 60.0)]
    assert client.get("/api/analytics/dashboard?month=3").json()["monthly_cash_flow"] == flow

    ahead = client.get("/api/analytics/dashboard?year=2027&month=1").json()
    assert ahead["monthly_cash_flow"]["total_expenses"] == 9.0
    assert ahead["monthly_cash_flow"]["previous"]["end"] == "2026-12-31"
    empty = client.get("/api/analytics/dashboard?year=2100&month=12").json()
    assert empty["monthly_cash_flow"]["total_expenses"] == 0.0 and empty["category_spending"] == []
    assert client.get("/api/analytics/dashboard?year=2000&month=1").status_code == 200
