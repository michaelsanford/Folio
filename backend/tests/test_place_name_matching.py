"""A merchant's city must not decide its category, and look-alike names must not merge."""
from datetime import datetime

import pytest

from app.api.rules import seed_default_rules
from app.models.category import Category
from app.models.transaction import Transaction, TransactionSplit
from app.services.categorization.generic_payees import is_generic_bank_payee
from app.services.categorization.historical_matcher import find_historical_category
from app.services.categorization.normalizer import normalize_payee
from app.services.categorization.places import distinctive_tokens
from app.services.categorization.rules_engine import evaluate_rules
from app.services.categorization.semantic_classifier import classify_by_semantic_heuristics


@pytest.mark.parametrize("payee", [
    "CHEZ EXEMPLE SAINT-LAMBERTQC",
    "TOUT UN EXEMPLE SAINT LAMBERTQC",
    "ACME WIDGETS SAINT-LAURENTQC",
    "ACME ST. BRUNO SAINT-BRUNO QC",
    "ACME WIDGETS WATERLOO ON",
    "ACME WIDGETS KITCHENER ON",
    "ACME WIDGETS PONT-ROUGE QC",
])
def test_place_names_are_not_keywords(payee):
    assert classify_by_semantic_heuristics(payee, amount=-20.0) is None


@pytest.mark.parametrize(("payee", "slug"), [
    ("BOULANGERIE DU COIN SAINT-LAMBERTQC", "restaurants"),
    ("PEINTURE EXPERT SAINT-BRUNO QC", "home-improvement"),
    ("BENJAMIN PAINT TORONTO ON", "home-improvement"),
    ("CLINIQU MEDICALE SAINT-LAMBERTQC", "health-medical"),
    ("123 MAIN ST PHARMACY", "health-medical"),
])
def test_the_merchant_itself_still_classifies(payee, slug):
    assert classify_by_semantic_heuristics(payee, amount=-20.0).category_slug == slug


def test_distinctive_tokens_drop_places_bank_wording_and_references():
    assert distinctive_tokens("SQ *CHEZ ASHTON SAINT-LAMBERTQC") == {"ashton"}
    assert distinctive_tokens("Interac purchase - 1234 ACME PLOMBERIE") == {"acme", "plomberie"}
    assert distinctive_tokens("ATM deposit - AB123456") == frozenset()
    assert distinctive_tokens("Café Olimpico") == {"olimpico"}


def _past(db, account_id, payee, slug, count=3):
    category = db.query(Category).filter(Category.slug == slug).one()
    for i in range(count):
        txn = Transaction(
            account_id=account_id, transaction_date=datetime(2026, 1, 1 + i),
            raw_payee=payee, normalized_payee=normalize_payee(payee), amount=-10,
        )
        txn.splits.append(TransactionSplit(category_id=category.id, amount=-10))
        db.add(txn)
    db.commit()
    return category.id


def test_history_ignores_a_shared_city(db_session, sample_checking_account):
    fuel = _past(db_session, sample_checking_account.id, "GARAGE TREMBLAY BROSSARD QC", "fuel")
    assert find_historical_category(db_session, "SUSHI EXEMPLE BROSSARD QC") is None
    assert find_historical_category(db_session, "BROSSARD QC") is None

    match = find_historical_category(db_session, "GARAGE TREMBLAY 2 SAINT-LAMBERTQC")
    assert match.category_id == fuel
    assert match.reason.startswith("Similar past merchant 'Garage Tremblay Brossard Qc'")


def test_history_ignores_a_shared_prefix_or_bank_wording(db_session, sample_checking_account):
    _past(db_session, sample_checking_account.id, "Online Banking payment - 1111 VILLE EXEMPLE", "utilities")
    _past(db_session, sample_checking_account.id, "PARCOMETRE", "transportation")
    assert find_historical_category(db_session, "Online Banking payment - 2222 ACME ASSURANCE") is None
    assert find_historical_category(db_session, "PARADE EXEMPLE") is None


@pytest.mark.parametrize(("raw", "expected"), [
    ("LA BELLE EXEMPLE", "La Belle Exemple"),
    ("GARAGE BELL ET FILS", "Garage Bell Et Fils"),
    ("BELL MOBILITE", "Bell Canada"),
    ("Online Banking payment - 12 BELL CANADA", "Bell Canada"),
    ("Mobile cheque deposit", "Mobile cheque deposit"),
    ("LA CIGALE", "La Cigale"),
    ("IGA EXTRA #12", "IGA"),
    ("SQ *STARBUCKS", "Starbucks"),
    ("WWW.AMAZON.CA", "Amazon"),
    ("ST-HUBERT #18 BROSSARD QC", "St-Hubert"),
    ("RÔTISSERIE ST-HUBERT BROSSARD QC", "St-Hubert"),
])
def test_known_merchants_match_whole_names(raw, expected):
    assert normalize_payee(raw) == expected


def test_the_town_of_saint_hubert_is_not_the_restaurant(db_session):
    seed_default_rules(db_session)
    for payee in ("ACME WIDGETS SAINT-HUBERT QC", "CENTRE ACME ST-HUBERT SAINT-HUBERT QC"):
        assert normalize_payee(payee) != "St-Hubert"
        assert not evaluate_rules(db_session, payee, semantic=False).matched

    restaurants = db_session.query(Category).filter(Category.slug == "restaurants").one()
    for payee in ("ST-HUBERT #18 BROSSARD QC", "SAINT-HUBERT EXPRESS", "ROTISSERIE ST-HUBERT LAVAL QC"):
        assert evaluate_rules(db_session, payee, semantic=False).category_id == restaurants.id


def test_online_banking_payment_alone_is_generic():
    assert is_generic_bank_payee("Online Banking payment - 1234")
    assert not is_generic_bank_payee("Online Banking payment - 1234 ACME ASSURANCE")
