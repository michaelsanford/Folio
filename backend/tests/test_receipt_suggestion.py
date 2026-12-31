"""A category suggested from a receipt's text: only when it is clear, and only locally."""
from datetime import date, datetime

import pytest
from sqlalchemy import func, select

from app.api.rules import seed_default_rules
from app.core.config import settings
from app.models.category import Category
from app.models.period_closure import PeriodClosure
from app.models.rule import CategorizationRule
from app.models.transaction import Transaction, TransactionSplit
from app.services.categorization import engine
from tests.test_account_visibility import household  # noqa: F401 - fixture
from tests.test_people_and_roles import as_person  # noqa: F401 - fixture
from tests.test_receipt_search import _receipt, _txn
from tests.test_receipts import ALEX, BLAIR


@pytest.fixture(autouse=True)
def rules(db_session, monkeypatch):
    """The built-in rules of a real install, and an AI tier that is on but must stay unused."""
    seed_default_rules(db_session)
    db_session.commit()
    monkeypatch.setattr(settings, "FOLIO_BEDROCK_ENABLED", True)

    def never(*args, **kwargs):
        raise AssertionError("receipt text reached the AI tier")

    monkeypatch.setattr(engine, "classify_with_bedrock", never)


def _category(db, slug) -> Category:
    return db.scalars(select(Category).where(Category.slug == slug)).one()


def _lines(*lines) -> str:
    return "\n".join(lines)


def _suggest(client, txn_id):
    res = client.get(f"/api/transactions/{txn_id}/receipt-suggestion")
    assert res.status_code == 200, res.text
    return res.json()


def _slug_for(client, db, account, text, amount=-10.0):
    txn = _txn(db, account.id, amount=amount)
    _receipt(db, txn, text)
    found = _suggest(client, txn)
    return found and db.get(Category, found["category_id"]).slug


PHARMACY = _lines(
    "PHARMAPRIX", "1234 rue Principale", "Montréal (Qc) H2X 1Y4", "Pansements 6,99",
    "TOTAL 6,99", "VISA 6,99", "Merci!",
)


@pytest.mark.parametrize(
    "text, slug",
    [
        (PHARMACY, "health-medical"),
        (_lines("Bienvenue chez Métro Plus", "Lait 5,49", "Total 5,49"), "groceries"),
        (_lines("BOULANGERIE DU QUARTIER", "Croissant 3,50", "Total 3,50"), "restaurants"),
        (_lines("Clinique Dentaire du Parc", "Examen 165,00", "Total 165,00"), "health-medical"),
        (_lines("Quincaillerie du Coin", "Marteau 10,00", "Total 10,00 $"), "home-maintenance"),
        (_lines("SAQ Sélection", "Bouteille 18,00", "Total 18,00"), "alcohol-bars"),
        (_lines("The Corner Coffee Roastery", "Latte 5.25", "Total 5.25"), "coffee-shops"),
        (_lines("HOME DEPOT #7000", "Screws 8.99", "Subtotal 8.99", "HST 1.17", "Total 10.16"), "home-maintenance"),
        (_lines("Au Vieux Port", "Essence ordinaire 20,00", "Diesel 30,00", "Total 50,00"), "fuel"),
    ],
)
def test_a_clear_merchant_is_suggested(client, db_session, sample_checking_account, text, slug):
    assert _slug_for(client, db_session, sample_checking_account, text) == slug


def test_the_answer_names_the_receipt_and_nothing_is_written(client, db_session, sample_checking_account):
    txn = _txn(db_session, sample_checking_account.id)
    receipt = _receipt(db_session, txn, PHARMACY)
    count = select(func.count(CategorizationRule.id))
    before = db_session.scalar(count)
    health = _category(db_session, "health-medical")
    assert _suggest(client, txn) == {"receipt_id": receipt, "category_id": health.id, "category_name": health.name}
    db_session.expire_all()
    assert db_session.scalar(count) == before
    assert db_session.get(Transaction, txn).splits[0].category_id is None


@pytest.mark.parametrize(
    "text",
    [
        # A street, a card, a greeting, a return policy and taxes name no merchant.
        _lines("Les Trouvailles", "12 Rue Shell", "Longueuil QC", "Objet 4,00", "Total 4,00"),
        _lines("Les Trouvailles", "Visa Payment", "Merci de votre visite au restaurant", "Total 4,00"),
        _lines("Les Trouvailles", "Objet 4,00", "Total 4,00", "Merci! Pharmacie, hôtel et garage"),
        # One item word, or items that disagree or are the few among many.
        _lines("Les Trouvailles", "Huile d'olive / olive oil 9,00", "Total 9,00"),
        _lines("Les Trouvailles", "Eau 1,00", "Eau pétillante 2,00", "Total 3,00"),
        _lines("Les Trouvailles", "Chocolate bar 2,00", "Vin rouge 15,00", "Pain 3,00", "Clou 1,00", "Vis 1,00"),
        _lines("Les Trouvailles", "Diesel 2,00", "Shampooing pharmacie 3,00", "Total 5,00"),
        # Two merchants named at the same strength.
        _lines("Boulangerie", "Quincaillerie", "Total 5,00"),
        _lines("Les Trouvailles", "Total 4,00"),
    ],
)
def test_nothing_clear_is_no_suggestion(client, db_session, sample_checking_account, text):
    assert _slug_for(client, db_session, sample_checking_account, text) is None


def test_receipts_that_disagree_give_nothing(client, db_session, sample_checking_account):
    txn = _txn(db_session, sample_checking_account.id)
    _receipt(db_session, txn, PHARMACY)
    _receipt(db_session, txn, "Sans nom\nTotal 1,00", created=2)
    assert _suggest(client, txn)["category_name"] == _category(db_session, "health-medical").name
    _receipt(db_session, txn, "Quincaillerie du Coin\nTotal 5,00", created=3)
    assert _suggest(client, txn) is None


def test_the_households_own_rule_wins(client, db_session, sample_checking_account):
    gaming = _category(db_session, "gaming")
    db_session.add(CategorizationRule(pattern="TROUVAILLES", category_id=gaming.id, created_by="someone"))
    db_session.commit()
    text = _lines("Les Trouvailles", "Boulangerie", "Total 4,00")
    assert _slug_for(client, db_session, sample_checking_account, text) == "gaming"


def test_past_choices_count_for_the_merchant(client, db_session, sample_checking_account):
    gifts = _category(db_session, "shopping")
    past = _txn(db_session, sample_checking_account.id, payee="Les Trouvailles")
    db_session.get(Transaction, past).splits[0].category_id = gifts.id
    db_session.commit()
    assert _slug_for(client, db_session, sample_checking_account, "Les Trouvailles\nTotal 4,00") == "shopping"


def test_transfers_and_income_keywords_are_never_suggested(client, db_session, sample_checking_account):
    account = sample_checking_account
    assert _slug_for(client, db_session, account, "Paiement - merci\nVisa payment\nTotal 9,00") is None
    assert _slug_for(client, db_session, account, "Payroll Services\nTotal 9.00", amount=9.0) is None
    # Money back from a shop goes where the purchase went.
    assert _slug_for(client, db_session, account, PHARMACY, amount=6.99) == "health-medical"


def test_no_suggestion_without_a_read_receipt(client, db_session, sample_checking_account):
    txn = _txn(db_session, sample_checking_account.id)
    assert _suggest(client, txn) is None
    _receipt(db_session, txn)
    assert _suggest(client, txn) is None


@pytest.mark.parametrize("case", ["categorized", "split", "transfer", "closed"])
def test_no_suggestion_where_one_does_not_apply(client, db_session, sample_checking_account, case):
    txn_id = _txn(db_session, sample_checking_account.id)
    _receipt(db_session, txn_id, PHARMACY)
    assert _suggest(client, txn_id) is not None
    txn = db_session.get(Transaction, txn_id)
    if case == "categorized":
        txn.splits[0].category_id = _category(db_session, "gaming").id
    elif case == "split":
        txn.splits.append(TransactionSplit(amount=-1.0))
    elif case == "transfer":
        txn.transfer_transaction_id = _txn(db_session, sample_checking_account.id, amount=10.0)
    else:
        db_session.add(PeriodClosure(year=2026, closed_through=date(2026, 12, 31), closed_at=datetime(2027, 1, 2)))
    db_session.commit()
    assert _suggest(client, txn_id) is None


def test_only_people_who_see_the_transaction(as_person, household, db_session):  # noqa: F811
    by_account = {t.account_id: t.id for t in db_session.scalars(select(Transaction))}
    for account in ("Joint", "Alex Savings", "Alex Secret"):
        _receipt(db_session, by_account[household[account]], PHARMACY)
    alex = as_person(*ALEX)
    assert _suggest(alex, by_account[household["Alex Secret"]]) is not None
    blair = as_person(*BLAIR)
    assert _suggest(blair, by_account[household["Joint"]]) is not None
    for account in ("Alex Savings", "Alex Secret"):
        res = blair.get(f"/api/transactions/{by_account[household[account]]}/receipt-suggestion")
        assert res.status_code == 404
