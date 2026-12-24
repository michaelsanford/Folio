"""Compiled rule matching picks exactly the rule the former one-by-one loop picked."""
import random
import re

from app.core.money import to_cents
from app.models.category import Category
from app.models.rule import CategorizationRule, RulePatternType
from app.services.categorization.engine import ClassificationContext, ClassificationEngine
from app.services.categorization.rules_engine import (
    CompiledRules,
    evaluate_rules,
    load_active_rules,
    safe_regex_search,
)

EXACT, CONTAINS, STARTS, REGEX = (
    RulePatternType.EXACT,
    RulePatternType.CONTAINS,
    RulePatternType.STARTS_WITH,
    RulePatternType.REGEX,
)


def _contains_as_word(text, literal):
    """The CONTAINS rule spelled as a regex: a word start before the literal,
    and for a short one a word end after it (a plural S or a glued COM aside)."""
    if not literal:
        return True
    letter = r"[^\W\d_]"
    before = rf"(?<!{letter})" if literal[0].isalpha() else ""
    after = rf"(?:S|COM)?(?!{letter})" if len(literal) <= 5 and literal[-1].isalpha() else ""
    return re.search(before + re.escape(literal) + after, text) is not None


def _reference_first_match(rules, raw_payee, amount=None, account_id=None):
    """The per-rule loop evaluate_rules once was, kept as the oracle."""
    target_text = raw_payee.upper().strip()
    abs_cents = abs(to_cents(amount)) if amount is not None else None
    for rule in rules:
        if rule.target_account_id and rule.target_account_id != account_id:
            continue
        if abs_cents is not None:
            if rule.min_amount_cents is not None and abs_cents < rule.min_amount_cents:
                continue
            if rule.max_amount_cents is not None and abs_cents > rule.max_amount_cents:
                continue
        rule_pattern = rule.pattern.upper().strip()
        if rule.pattern_type == EXACT:
            is_match = target_text == rule_pattern
        elif rule.pattern_type == CONTAINS:
            is_match = _contains_as_word(target_text, rule_pattern)
        elif rule.pattern_type == STARTS:
            is_match = target_text.startswith(rule_pattern)
        elif rule.pattern_type == REGEX:
            is_match = safe_regex_search(rule.pattern, raw_payee)
        else:
            is_match = False
        if is_match:
            return rule
    return None


def _rule(i, pattern_type, pattern, **kw):
    return CategorizationRule(id=f"rule-{i:03d}", pattern_type=pattern_type, pattern=pattern, **kw)


HAND_RULES = [
    (CONTAINS, "TIM HORTONS"),
    (STARTS, "TIM"),
    (EXACT, "TIM HORTONS #123"),
    (CONTAINS, "tim"),  # lower-case pattern: case-insensitive
    (CONTAINS, "  hortons  "),  # surrounding blanks are stripped
    (REGEX, r"^AMZN\s+MKTP"),
    (STARTS, "AMZN"),
    (CONTAINS, "MKTP"),
    (EXACT, "prêt hypothécaire"),
    (CONTAINS, "HYPOTHÉCAIRE"),
    (STARTS, "PRÊT"),
    (CONTAINS, "STRASSE"),  # "straße".upper() == "STRASSE"
    (REGEX, r"caf[eé]"),
    (CONTAINS, "CAFÉ"),
    (REGEX, r"(a+)+\1"),  # unsupported: never matches
    (CONTAINS, "A.B"),  # regex metacharacters are literals here
    (STARTS, "(SHOP"),
    (CONTAINS, "SHELL"),
    (CONTAINS, "SHELL"),  # duplicate pattern
    (EXACT, ""),  # only a blank payee
    (CONTAINS, "PAYROLL"),
    (STARTS, "PAY"),
    (REGEX, "PAY"),
]

PAYEES = [
    "TIM HORTONS #123",
    "tim hortons #123",
    "  Tim Hortons #123  ",
    "Timbits",
    "MR HORTONS",
    "AMZN Mktp CA*1A2B3",
    "amzn marketplace",
    "XX MKTP",
    "PRÊT HYPOTHÉCAIRE",
    "prêt hypothécaire",
    "Remboursement prêt hypothécaire",
    "PRET HYPOTHECAIRE",
    "Straße 5",
    "Königsstraße 5",
    "Café Olimpico",
    "CAFE DEPOT",
    "xa.bx",
    "AxB",
    "(shop) corner",
    "shell canada",
    "   ",
    "PAYROLL DEPOSIT",
    "Paypal *Netflix",
    "Netflix.com",
    "a" * 300,
]


def _hand_rules():
    rules = []
    i = 0
    for pattern_type, pattern in HAND_RULES:
        rules.append(_rule(i, pattern_type, pattern))
        i += 1
    # Constrained copies: account- and amount-limited rules that win only sometimes.
    rules.insert(1, _rule(900, CONTAINS, "HORTONS", target_account_id="acct-a"))
    rules.insert(0, _rule(901, STARTS, "AMZN", min_amount_cents=5000))
    rules.insert(0, _rule(902, CONTAINS, "SHELL", max_amount_cents=2000, target_account_id="acct-b"))
    rules.insert(5, _rule(903, REGEX, "HYPOTH", min_amount_cents=100000))
    return rules


def _check(rules, payees, amounts, accounts):
    compiled = CompiledRules(rules)
    checked = 0
    for payee in payees:
        for amount in amounts:
            for account_id in accounts:
                expected = _reference_first_match(rules, payee, amount, account_id)
                actual = compiled.first_match(
                    payee, abs(to_cents(amount)) if amount is not None else None, account_id
                )
                assert actual is expected, (payee, amount, account_id, expected and expected.id, actual and actual.id)
                checked += 1
    return checked


def test_compiled_rules_match_reference_on_hand_picked_rules():
    rules = _hand_rules()
    _check(rules, PAYEES, [None, -15.0, 15.0, -75.0, 2500.0], [None, "acct-a", "acct-b"])
    compiled = CompiledRules(rules)
    assert compiled.first_match("PRÊT HYPOTHÉCAIRE", 1500, None).pattern == "prêt hypothécaire"
    assert compiled.first_match("PRÊT HYPOTHÉCAIRE", None, None).id == "rule-903"
    assert compiled.first_match("Straße 5", None, None).pattern == "STRASSE"
    assert compiled.first_match("AMZN Mktp CA", 10000, None).id == "rule-901"
    assert compiled.first_match("shell", 1000, "acct-b").id == "rule-902"


def test_compiled_rules_match_reference_in_every_priority_order():
    base = _hand_rules()
    rng = random.Random(7)  # noqa: S311 - test data
    for _ in range(30):
        rules = base[:]
        rng.shuffle(rules)
        _check(rules, PAYEES, [None, -15.0, -75.0], [None, "acct-a", "acct-b"])


def test_compiled_rules_match_reference_on_random_rules():
    rng = random.Random(1234)  # noqa: S311 - test data
    words = ["TIM", "HORTONS", "AMZN", "MKTP", "PRÊT", "HYPOTHÉCAIRE", "CAFÉ", "SHELL", "PAY", "ROLL", "É", "A"]
    payees = [" ".join(rng.choice(words) for _ in range(rng.randint(1, 4))) for _ in range(150)]
    payees += [p.lower() for p in payees[:40]] + [f"  {p}  " for p in payees[40:60]]
    for trial in range(8):
        rules = []
        for i in range(120):
            pattern_type = rng.choice((EXACT, CONTAINS, CONTAINS, STARTS, REGEX))
            n = rng.randint(1, 2)
            pattern = " ".join(rng.choice(words) for _ in range(n))
            if rng.random() < 0.3:
                pattern = pattern.lower()
            if pattern_type == REGEX:
                pattern = rng.choice((f"^{pattern}", f"{pattern}$", pattern.replace(" ", r"\s+")))
            kw = {}
            if rng.random() < 0.2:
                kw["target_account_id"] = rng.choice(("acct-a", "acct-b"))
            if rng.random() < 0.2:
                kw["min_amount_cents"] = rng.choice((1000, 5000))
            if rng.random() < 0.2:
                kw["max_amount_cents"] = rng.choice((2000, 8000))
            rules.append(_rule(trial * 1000 + i, pattern_type, pattern, **kw))
        _check(rules, payees, [None, -15.0, -60.0, 100.0], [None, "acct-a"])


def test_empty_rule_set_matches_nothing():
    assert CompiledRules([]).first_match("ANYTHING", None, None) is None


def test_evaluate_rules_with_db_rules_including_inactive(db_session):
    db = db_session
    groceries = db.query(Category).filter(Category.slug == "groceries").first()
    restaurants = db.query(Category).filter(Category.slug == "restaurants").first()
    specs = [
        (1, CONTAINS, "MAXI", groceries, True),
        (1, CONTAINS, "TIM HORTONS", restaurants, False),  # inactive: never wins
        (2, STARTS, "TIM", groceries, True),
        (5, EXACT, "PRÊT HYPOTHÉCAIRE", groceries, True),
        (5, CONTAINS, "HYPOTHÉCAIRE", restaurants, True),
        (0, REGEX, r"^MAXI\s+#\d+$", restaurants, True),
        (3, CONTAINS, "CAFÉ", restaurants, True),
    ]
    for priority, pattern_type, pattern, category, active in specs:
        db.add(CategorizationRule(
            priority=priority, pattern_type=pattern_type, pattern=pattern,
            category_id=category.id, is_active=active,
        ))
    db.commit()
    active = load_active_rules(db)
    assert all(r.is_active for r in active)
    ctx = ClassificationContext.build(db)

    for payee in ("MAXI #123", "maxi st-hubert", "TIM HORTONS", "Timbits", "PRÊT HYPOTHÉCAIRE",
                  "prêt hypothécaire 2", "café cherrier", "nothing here"):
        expected = _reference_first_match(active, payee)
        for rules_arg in (active, ctx.compiled_rules, None):
            result = evaluate_rules(db, payee, rules=rules_arg, semantic=False)
            assert result.rule_id == (expected.id if expected else None), (payee, rules_arg)
            if expected:
                assert result.category_id == expected.category_id
        res = ClassificationEngine.classify_transaction(db, payee, context=ctx, persist=False)
        if expected:
            assert res.rule_id == expected.id
