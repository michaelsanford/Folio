"""CONTAINS rules match words, a household's own rules come first, and a learned
pattern always matches the payee it came from."""
import pytest

from app.api.rules import seed_default_rules
from app.models.category import Category
from app.models.rule import CategorizationRule, RulePatternType
from app.services.categorization.default_rules import default_rule_id, is_built_in
from app.services.categorization.generic_payees import extract_learnable_pattern
from app.services.categorization.rule_learning import auto_learn_rule, auto_learn_rules_bulk
from app.services.categorization.rules_engine import (
    CompiledRules,
    contains_matches,
    evaluate_rules,
    load_active_rules,
)


@pytest.mark.parametrize(("pattern", "payee"), [
    ("UDIO", "YOGA STUDIO"),
    ("ESSO", "CAFE ESPRESSO"),
    ("HBO", "NEIGHBOURHOOD GRILL"),
    ("IGA", "LA CIGALE"),
    ("ADP", "HEADPHONES PLUS"),
    ("MOBIL", "VIRGIN MOBILE"),
    ("WATER", "WATERLOO BOOKS"),
    ("CAFE", "DÉCAFE"),
    ("COLE", "ÉCOLE EXEMPLE"),  # É is a letter
    ("COLE", "E\u0301COLE EXEMPLE"),  # ... also when the accent is a separate character
    ("CAF", "CAFÉ EXEMPLE"),
])
def test_contains_does_not_match_inside_a_word(pattern, payee):
    assert not contains_matches(pattern, payee)


@pytest.mark.parametrize(("pattern", "payee"), [
    ("ESSO", "ESSO1234"),
    ("ESSO", "CAFE ESPRESSO / ESSO"),  # a later occurrence counts
    ("ESSO", "SQ *ESSO"),
    ("ESSO", "1234ESSO"),
    ("NETFLIX", "NETFLIXCOM"),
    ("COSTCO", "COSTCOWHSE W123"),
    ("COSTCO WHOLESALE", "COSTCO WHOLESALEW123"),
    ("MCDONALD", "MCDONALDS 12"),
    ("WENDY", "WENDYS 12"),
    ("WENDY", "Wendy's"),
    ("HULU", "HULUCOM"),
    ("CAFÉ", "café exemple"),
    ("A&W", "A&W 123"),
    ("#12", "SHOP#123"),
    ("NETFLIX", "\u02c6NETFLIX INC"),  # a stray accent some exports put in front
])
def test_contains_matches_whole_glued_and_truncated_names(pattern, payee):
    assert contains_matches(pattern, payee)


def test_text_re2_cannot_take_follows_the_same_word_rule():
    rule = CategorizationRule(id="r", pattern_type=RulePatternType.CONTAINS, pattern="ESSO")
    compiled = CompiledRules([rule])
    assert compiled.first_match("ESSO \ud800", None, None) is rule
    assert compiled.first_match("CAFE ESPRESSO \ud800", None, None) is None


@pytest.fixture
def cats(db_session):
    seed_default_rules(db_session)
    return {c.slug: c.id for c in db_session.query(Category).all()}


@pytest.mark.parametrize("payee", ["STEAMGAMES.COM 123", "HBOMAX", "EXXONMOBIL 123", "OPUSENLIGNE.CA", "WWW.CPEXEMPLE.COM", "MAPIZZERIA 12"])
def test_glued_names_of_short_built_in_brands_still_match(db_session, cats, payee):
    assert evaluate_rules(db_session, payee, semantic=False).matched


def test_a_correction_outranks_every_built_in_rule(client, db_session, cats):
    payee = "PRESTO PIZZA PLUS"
    before = evaluate_rules(db_session, payee)
    assert before.category_id != cats["groceries"]
    learned = auto_learn_rule(db_session, payee, cats["groceries"])
    db_session.commit()

    result = evaluate_rules(db_session, payee)
    assert (result.rule_id, result.category_id) == (learned.id, cats["groceries"])
    assert client.post("/api/rules/test", json={"raw_payee": payee}).json()["matched_rule"]["id"] == learned.id
    # The list shows the evaluation order.
    listed = [r["id"] for r in client.get("/api/rules").json()]
    assert listed == [r.id for r in load_active_rules(db_session)]
    assert listed[0] == learned.id


def test_priority_orders_the_households_own_rules(db_session, cats):
    for priority, slug, pattern in ((20, "shopping", "NETFLIX EXTRA"), (15, "personal", "EXTRA")):
        cat = cats.get(slug) or cats["travel"]
        db_session.add(CategorizationRule(category_id=cat, priority=priority, pattern=pattern))
    db_session.commit()
    match = evaluate_rules(db_session, "NETFLIX EXTRA")
    assert db_session.get(CategorizationRule, match.rule_id).pattern == "EXTRA"


def test_a_repointed_built_in_rule_keeps_working(client, db_session, cats):
    rule_id = default_rule_id(RulePatternType.CONTAINS, "NETFLIX")
    assert client.put(f"/api/rules/{rule_id}", json={"category_id": cats["travel"]}).status_code == 200
    match = evaluate_rules(db_session, "NETFLIX.COM")
    assert (match.rule_id, match.category_id) == (rule_id, cats["travel"])


def test_built_in_rules_from_older_vaults_are_recognised(db_session, cats):
    legacy = CategorizationRule(id="legacy", pattern="NETFLIX", pattern_type=RulePatternType.CONTAINS)
    own = CategorizationRule(id="own", pattern="NETFLIX", pattern_type=RulePatternType.CONTAINS, created_by="local")
    assert is_built_in(legacy)
    assert not is_built_in(own)


@pytest.mark.parametrize(("payee", "pattern"), [
    ("CHATGPT SUBSCRIPTION", "CHATGPT SUBSCRIPTION"),
    ("COSTCO GAS W123 LAVAL", "COSTCO GAS"),
    ("AMZN MKTP CA*1A2B3", "AMZN MKTP"),
    ("CORNER  BAKERY", "CORNER  BAKERY"),
    ("CORNER CAFE #12 LAVAL", "CORNER CAFE"),
    ("SQ *CORNER BAKERY", "CORNER BAKERY"),
    ("UBER EATS LAVAL", "UBER EATS"),
    ("GAZ METRO 1234", "GAZ METRO"),
])
def test_a_learned_pattern_matches_its_own_payee(payee, pattern):
    learned, _ = extract_learnable_pattern(payee)
    assert learned == pattern
    assert contains_matches(learned, payee)


def test_a_custom_payee_name_does_not_become_the_pattern():
    assert extract_learnable_pattern("EXAMPLE SHOP 123", "Our corner shop") == ("EXAMPLE SHOP", "Our corner shop")


def test_accepting_a_built_in_suggestion_learns_nothing(db_session, cats):
    before = db_session.query(CategorizationRule).count()
    assert auto_learn_rules_bulk(db_session, {"METRO 123": (cats["groceries"], None)}) == 0
    assert auto_learn_rule(db_session, "METRO 123", cats["groceries"]) is None
    assert db_session.query(CategorizationRule).count() == before
    assert evaluate_rules(db_session, "GAZ METRO").category_id == cats["utilities"]
