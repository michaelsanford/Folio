"""GET /analytics/comparison: the household next to typical families, and who may learn what from it."""
import csv
import importlib.util
import io
import zipfile
from datetime import datetime
from pathlib import Path
from typing import get_args
from zoneinfo import ZoneInfo

import pytest

from app.core import clock
from app.models.account import Account, AccountType
from app.models.app_user import AppUser
from app.models.category import Category
from app.models.household import HouseholdMember
from app.models.transaction import Transaction, TransactionSplit
from app.schemas.comparison import AgeGroup, FamilyType, Region, RowKey
from app.services.comparison import published
from tests.test_people_and_roles import as_person, invited  # noqa: F401 - fixture

URL = "/api/analytics/comparison"
QC = {"age_group": "35_44", "region": "QC", "family_type": "family"}


@pytest.fixture(autouse=True)
def mid_june(monkeypatch):
    now = datetime(2026, 6, 16, 9, 0, tzinfo=ZoneInfo("America/Toronto"))
    monkeypatch.setattr(clock, "now_local", lambda: now)


def _account(db, name, type_, balance, **fields):
    account = Account(name=name, type=type_, current_balance=balance, **fields)
    db.add(account)
    db.commit()
    return account


def _add(db, account, month, *splits, linked=None):
    txn = Transaction(
        account_id=account.id,
        transaction_date=datetime(2026, month, 10),
        raw_payee="ROW",
        amount=sum(amount for _, amount in splits),
        transfer_transaction_id=linked,
    )
    for slug, amount in splits:
        category_id = db.query(Category.id).filter(Category.slug == slug).scalar()
        assert category_id, slug
        txn.splits.append(TransactionSplit(amount=amount, category_id=category_id))
    db.add(txn)
    db.commit()
    return txn


def _get(client, **group):
    response = client.get(URL, params={**QC, **group})
    assert response.status_code == 200, response.text
    return response.json()


def _yours(body):
    return {row["key"]: row["yours"] for row in body["rows"]}


# ------------------------------------------------------------ published figures

def test_every_group_has_every_figure_or_says_it_is_not_published():
    for region in get_args(Region):
        for age in get_args(AgeGroup):
            for family in get_args(FamilyType):
                amounts = published.typical_amounts(region, age, family)
                assert set(amounts) == set(get_args(RowKey))
                for amount in amounts.values():
                    # Never 0 for a figure the survey holds back.
                    assert amount.median != 0
                    assert (amount.median is None) == (amount.holders_percentage is None)
    assert all(published.typical_debt_share(age)[0] > 0 for age in get_args(AgeGroup))


def test_published_figures_flags_and_sources(client):
    body = _get(client)
    rows = {r["key"]: (r["typical"], r["holders_percentage"], r["less_reliable"]) for r in body["rows"]}
    assert rows == {
        "net_worth": (362300, 100, False),
        "home": (430000, 64.4, False),
        "mortgage": (190000, 55.9, False),
        "rrsp": (33000, 70.4, True),
        "tfsa": (12500, 45.2, True),
        "cash": (5000, 87.8, False),
    }
    assert (body["next_age_group"], body["next_typical_net_worth"]) == ("45_54", 697000)
    assert (body["debt_share"]["typical"], body["debt_share"]["source"]["period"]) == (28.2, "Q4 2025")
    assert (body["saving_rate"]["typical"], body["saving_rate"]["source"]["period"]) == (3.0, "Q3 2026")
    assert body["source"]["period"] == "2023"

    assert _get(client, region="MONTREAL")["rows"][0]["typical"] == 345000
    assert _get(client, region="CA")["rows"][0]["typical"] == 517500


def test_the_oldest_group_has_no_next_one_and_a_withheld_median_is_null(client):
    body = _get(client, age_group="65_plus")
    assert body["next_age_group"] is None and body["next_typical_net_worth"] is None
    body = _get(client, age_group="under_35", region="NL", family_type="person")
    assert {r["key"]: r["typical"] for r in body["rows"]}["rrsp"] is None


@pytest.mark.parametrize("bad", [{"region": "YT"}, {"age_group": "40"}, {"family_type": "couple"}])
def test_an_unknown_group_is_refused(client, bad):
    assert client.get(URL, params={**QC, **bad}).status_code == 422


# ------------------------------------------------------------------ the household

def test_each_row_counts_the_survey_s_account_types(client, db_session):
    for type_, balance in (
        ("REAL_ESTATE", 400_000), ("MORTGAGE", 250_000), ("RRSP", 20_000), ("LIRA", 3_000), ("RRIF", 200),
        ("LIF", 10), ("IPP", 7_000), ("FHSA", 5_000), ("TFSA", 9_000), ("CHECKING", 1_000), ("SAVINGS", 2_000),
        ("HISA", 3_000), ("CASH", 50), ("CREDIT_CARD", 500),
    ):
        _account(db_session, type_, AccountType[type_], balance)
    _account(db_session, "Closed", AccountType.TFSA, 99_999, is_active=False)
    body = _get(client)
    assert _yours(body) == {
        "net_worth": 199_760, "home": 400_000, "mortgage": 250_000, "rrsp": 23_210, "tfsa": 9_000, "cash": 6_050,
    }
    assert _yours(body)["net_worth"] == client.get("/api/analytics/dashboard").json()["current_net_worth"]
    assert body["debt_share"]["yours"] == 55.6
    assert body["partial"] is False


def test_an_empty_household_has_nothing_to_work_out(client):
    body = _get(client)
    assert set(_yours(body).values()) == {0}
    assert body["debt_share"]["yours"] is None and body["saving_rate"]["yours"] is None
    assert (body["saving_rate_months"], body["cash_months"], body["untracked"]) == (0, None, [])


def test_a_currency_without_a_rate_is_named_and_not_counted(client, db_session):
    _account(db_session, "US", AccountType.SAVINGS, 1_000, currency="USD")
    body = _get(client)
    assert (_yours(body)["cash"], body["unconverted_currencies"]) == (0, ["USD"])


# ------------------------------------------------------------------- saving rate

@pytest.fixture
def chequing(db_session):
    account = _account(db_session, "Chequing", AccountType.CHECKING, 6_000)
    # Two complete months, and the one in progress, which doesn't count.
    for month in (4, 5, 6):
        _add(db_session, account, month, ("salary", 5_000))
        _add(db_session, account, month, ("groceries", -3_000))
    return account


def _mortgage(db, **fields):
    # 12% compounded monthly on 100,000 is 1,000 of interest a month.
    return _account(db, "Mortgage", AccountType.MORTGAGE, 100_000, **{"interest_rate": 12.0, **fields})


def test_saving_rate_and_cash_over_the_complete_months(client, db_session, chequing):
    body = _get(client)
    assert (body["saving_rate"]["yours"], body["saving_rate_months"]) == (40.0, 2)
    assert body["cash_months"] == 2.0


def test_principal_filed_apart_from_interest_is_saving(client, db_session, chequing):
    from app.models.category import Category, CategoryType

    db_session.add(
        Category(name="Mortgage interest", slug="mortgage-interest", color="indigo", icon="percent", type=CategoryType.EXPENSE)
    )
    db_session.commit()
    for month in (4, 5):
        _add(db_session, chequing, month, ("mortgage-principal", -500), ("mortgage-interest", -1_000))
    # 5,000 - 4,500 + 500: with or without the loan's account.
    assert _get(client)["saving_rate"]["yours"] == 20.0
    _mortgage(db_session)
    assert _get(client)["saving_rate"]["yours"] == 20.0


def test_a_whole_payment_filed_as_principal_has_its_interest_taken_out(client, db_session, chequing):
    for month in (4, 5):
        _add(db_session, chequing, month, ("mortgage-principal", -1_500))
    # Nothing says how much of it is interest: none of it counts as saved.
    assert _get(client)["saving_rate"]["yours"] == 10.0
    _mortgage(db_session)
    assert _get(client)["saving_rate"]["yours"] == 20.0


def test_a_payment_recorded_as_a_transfer_still_costs_its_interest(client, db_session, chequing):
    mortgage = _mortgage(db_session)
    for month in (4, 5):
        out = _add(db_session, chequing, month, ("mortgage-principal", -1_500))
        back = _add(db_session, mortgage, month, ("mortgage-principal", 1_500), linked=out.id)
        out.transfer_transaction_id = back.id
        db_session.commit()
    assert _get(client)["saving_rate"]["yours"] == 20.0


def test_the_estimate_uses_the_current_term_and_no_more_than_was_paid(client, db_session, chequing):
    _mortgage(db_session, interest_rate=60.0)
    for month in (4, 5):
        _add(db_session, chequing, month, ("mortgage-principal", -1_500))
    assert _get(client)["saving_rate"]["yours"] == 10.0


# --------------------------------------------------------------------- untracked

def test_vehicle_and_its_loan_are_missing_only_while_payments_are_recent(client, db_session, chequing):
    _add(db_session, chequing, 1, ("vehicle-loan-principal", -400))
    assert _get(client)["untracked"] == []
    _add(db_session, chequing, 5, ("vehicle-loan-principal", -400))
    assert _get(client)["untracked"] == ["vehicle", "vehicle_loan"]
    _account(db_session, "Car loan", AccountType.VEHICLE_LOAN, 9_000)
    assert _get(client)["untracked"] == ["vehicle"]
    _account(db_session, "Car", AccountType.VEHICLE_ASSET, 15_000)
    assert _get(client)["untracked"] == []


# ----------------------------------------------------------------------- privacy

def test_a_total_only_account_is_in_the_totals_and_never_in_a_row(as_person, db_session):
    as_person("alex-sub", "alex@example.com").get("/api/people/me")
    invited(db_session, "blair-sub", "blair@example.com")
    alex, blair = HouseholdMember(name="Alex"), HouseholdMember(name="Blair")
    db_session.add_all([alex, blair])
    db_session.flush()
    db_session.get(AppUser, "cognito:alex-sub").member_id = alex.id
    db_session.get(AppUser, "cognito:blair-sub").member_id = blair.id
    joint = _account(db_session, "Joint", AccountType.CHECKING, 1_000, owners=[alex, blair])
    _account(db_session, "Alex RRSP", AccountType.RRSP, 30_000, visibility="TOTALS", owners=[alex])
    loan = _account(
        db_session, "Alex mortgage", AccountType.MORTGAGE, 10_000, visibility="TOTALS", owners=[alex], interest_rate=12.0
    )
    for month in (4, 5):
        _add(db_session, joint, month, ("salary", 5_000))
        _add(db_session, joint, month, ("mortgage-principal", -1_000))
        _add(db_session, joint, month, ("vehicle-loan-principal", -100))

    body = _get(as_person("blair-sub", "blair@example.com"))
    assert _yours(body) == {"net_worth": 21_000, "home": 0, "mortgage": 0, "rrsp": 0, "tfsa": 0, "cash": 1_000}
    assert body["partial"] is True
    assert body["debt_share"]["yours"] == 32.3
    # Nor does what is "missing", or an interest estimate, describe the hidden ones.
    assert body["untracked"] == []
    rate = body["saving_rate"]["yours"]
    loan.interest_rate, loan.current_balance = 6.0, 20_000
    db_session.commit()
    assert _get(as_person("blair-sub", "blair@example.com"))["saving_rate"]["yours"] == rate == 78.0

    body = _get(as_person("alex-sub", "alex@example.com"))
    assert (_yours(body)["rrsp"], _yours(body)["mortgage"], body["partial"]) == (30_000, 20_000, False)
    assert body["untracked"] == ["vehicle", "vehicle_loan"]


def test_a_private_account_leaves_no_trace(as_person, db_session):
    as_person("alex-sub", "alex@example.com").get("/api/people/me")
    invited(db_session, "blair-sub", "blair@example.com")
    alex = HouseholdMember(name="Alex")
    db_session.add(alex)
    db_session.flush()
    db_session.get(AppUser, "cognito:alex-sub").member_id = alex.id
    _account(db_session, "Secret", AccountType.TFSA, 5_000, visibility="PRIVATE", owners=[alex])
    body = _get(as_person("blair-sub", "blair@example.com"))
    assert set(_yours(body).values()) == {0} and body["partial"] is False


def test_requires_auth(unauthenticated_client):
    assert unauthenticated_client.get(URL, params=QC).status_code == 401


# ----------------------------------------------------------------- update script

@pytest.fixture(scope="module")
def script():
    path = Path(__file__).resolve().parents[1] / "scripts" / "update_comparison_data.py"
    spec = importlib.util.spec_from_file_location("update_comparison_data", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _zip(folder, table, rows):
    text = io.StringIO()
    writer = csv.DictWriter(text, fieldnames=list(rows[0]))
    writer.writeheader()
    writer.writerows(rows)
    with zipfile.ZipFile(folder / f"{table}-eng.zip", "w") as archive:
        archive.writestr(f"{table}.csv", text.getvalue().encode("utf-8-sig"))


@pytest.fixture
def tables(script, tmp_path):
    """Small tables laid out like the real ones; returns a function that builds from them."""
    common = {"GEO": "Canada", "SCALAR_FACTOR": "units", "STATUS": "", "VECTOR": "v1"}
    survey = [
        {
            **common, "REF_DATE": year, "GEO": geo, "Age group": age, "Economic family type": family,
            "Assets and debts": item, "Statistics": statistic, "Confidence intervals": "Estimate",
            "UOM": "2023 constant dollars" if statistic == script.MEDIAN else "Percentage",
            "VALUE": value if statistic == script.MEDIAN else "50.5",
        }
        for year, value in (("2019", "100"), ("2023", "200"))
        for geo in script.REGIONS
        for age in script.SURVEY_AGES
        for family in script.FAMILY_TYPES
        for item in script.ITEMS
        for statistic in (script.MEDIAN, script.HOLDERS)
    ]
    debt = [
        {**common, "REF_DATE": when, "Characteristics": age, "UOM": "Percent", "VALUE": value,
         "Net worth indicators (wealth)": "Liabilities as a share of total assets"}
        for when, value in (("2025-07", "20.0"), ("2025-10", "21.0"))
        for age in script.ACCOUNTS_AGES
    ]
    saving = [
        {**common, "REF_DATE": "2026-07", "Estimates": "Household saving rate", "UOM": "Percent", "VALUE": "3.0",
         "Seasonal adjustment": "Seasonally adjusted at annual rates"}
    ]

    def build():
        for table, rows in ((script.SURVEY, survey), (script.DEBT_SHARE, debt), (script.SAVING_RATE, saving)):
            _zip(tmp_path, table, rows)
        return script.build(tmp_path)

    build.survey, build.debt = survey, debt
    return build


def test_script_keeps_the_newest_figures_and_their_flags(tables):
    def row(geo, statistic):
        return next(
            r for r in tables.survey
            if (r["REF_DATE"], r["GEO"], r["Statistics"][:6]) == ("2023", geo, statistic)
        )

    row("Quebec", "Median")["STATUS"] = "E"
    row("Manitoba", "Median").update(VALUE="", STATUS="F")
    row("Manitoba", "Percen").update(VALUE="", STATUS="x")
    data = tables()
    groups = data["survey"]["groups"]
    assert data["survey"]["period"] == "2023"
    assert groups["ON/under_35/family"]["net_worth"] == [200, 50.5, False]
    assert groups["QC/under_35/family"]["net_worth"] == [200, 50.5, True]
    assert groups["MB/under_35/family"]["net_worth"] == [None, None, False]
    assert data["debt_share"]["period"] == "Q4 2025" and set(data["debt_share"]["values"].values()) == {21.0}


@pytest.mark.parametrize(
    "change",
    [
        lambda t: t.survey[-1].update({"Assets and debts": "TFSAs"}),
        lambda t: t.survey[-1].update({"UOM": "Dollars"}),
        lambda t: t.survey[-1].update({"SCALAR_FACTOR": "thousands"}),
        lambda t: t.survey[-1].update({"VALUE": "", "STATUS": ""}),
        lambda t: t.survey[-1].update({"STATUS": "?"}),
        lambda t: [r.update({"Characteristics": "Other"}) for r in t.debt if r["Characteristics"] == "35 to 44 years"],
    ],
)
def test_script_stops_when_a_table_has_changed(script, tables, change):
    change(tables)
    with pytest.raises(script.TableChanged):
        tables()
