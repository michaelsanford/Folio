import logging
import re
from functools import lru_cache

import re2
from sqlalchemy.orm import Session, selectinload

from app.core.money import to_cents
from app.models.category import Category
from app.models.rule import CategorizationRule, RulePatternType
from app.services.categorization.normalizer import normalize_payee
from app.services.categorization.semantic_classifier import classify_by_semantic_keywords

logger = logging.getLogger("folio.rules")

# A user-authored pattern is compiled and run against every payee. Python's `re`
# backtracks, so a crafted pattern such as `(\w+\s?)+$` can take exponential time.
# User patterns are therefore compiled with RE2, whose matching time is linear in
# the input. RE2 deliberately omits backtracking-only features (backreferences,
# lookaround, possessive quantifiers); such patterns are rejected when a rule is
# saved and never match at evaluation time. Compilation is cached rather than
# repeated per transaction.
MAX_PATTERN_LENGTH = 255
# RE2 bounds its own memory use; this keeps one pathological pattern from
# claiming more than a modest slice (DFA falls back to the slower, still-linear NFA).
_RE2_MAX_MEM = 8 << 20

UNSUPPORTED_PATTERN_MESSAGE = (
    "This pattern uses features that aren't supported, such as back-references "
    "(\\1) or look-ahead/look-behind ((?=...), (?<=...)). Rewrite it without them."
)
INVALID_PATTERN_MESSAGE = "This pattern isn't a valid regular expression."
PATTERN_TOO_LONG_MESSAGE = f"Patterns can be at most {MAX_PATTERN_LENGTH} characters."


def _re2_options() -> re2.Options:
    options = re2.Options()
    options.case_sensitive = False  # same as the previous re.IGNORECASE
    options.log_errors = False  # invalid user input is expected; don't spam stderr
    options.max_mem = _RE2_MAX_MEM
    return options


@lru_cache(maxsize=512)
def _compile_pattern(pattern: str) -> re2._Regexp | None:
    if len(pattern) > MAX_PATTERN_LENGTH:
        logger.warning("Ignoring categorization regex over %d characters", MAX_PATTERN_LENGTH)
        return None
    try:
        return re2.compile(pattern, _re2_options())
    except re2.error:
        logger.warning("Ignoring categorization regex that cannot be compiled: %r", pattern[:60])
        return None


def regex_pattern_error(pattern: str) -> str | None:
    """Plain-language reason a user regex can't be saved, or None if it's usable."""
    if len(pattern) > MAX_PATTERN_LENGTH:
        return PATTERN_TOO_LONG_MESSAGE
    if _compile_pattern(pattern) is not None:
        return None
    # Distinguish "valid regex, unsupported feature" from plain syntax errors.
    # re.compile only parses here; nothing is ever matched with the backtracking engine.
    try:
        re.compile(pattern)
    except (re.error, OverflowError, RecursionError):
        return INVALID_PATTERN_MESSAGE
    return UNSUPPORTED_PATTERN_MESSAGE


def safe_regex_search(pattern: str, text: str) -> bool:
    """Match a user-supplied pattern in linear time; unusable patterns never match."""
    compiled = _compile_pattern(pattern)
    if compiled is None:
        return False
    return compiled.search(text) is not None


class RuleMatchResult:
    def __init__(
        self,
        matched: bool,
        rule_id: str | None = None,
        category_id: str | None = None,
        category_name: str | None = None,
        category_color: str | None = None,
        normalized_payee: str | None = None,
        confidence: float = 0.0,
    ):
        self.matched = matched
        self.rule_id = rule_id
        self.category_id = category_id
        self.category_name = category_name
        self.category_color = category_color
        self.normalized_payee = normalized_payee
        self.confidence = confidence


def load_active_rules(db: Session) -> list[CategorizationRule]:
    """Active rules in priority order, with their categories eagerly loaded.

    Load once per request and pass the list down: evaluating a statement used to
    re-query every rule for every row (and lazily load each matched category).
    """
    return (
        db.query(CategorizationRule)
        .options(selectinload(CategorizationRule.category))
        .filter(CategorizationRule.is_active.is_(True))
        .order_by(
            CategorizationRule.priority.asc(),
            CategorizationRule.created_at.asc(),
            CategorizationRule.id.asc(),
        )
        .all()
    )


def evaluate_rules(
    db: Session,
    raw_payee: str,
    amount: float | None = None,
    account_id: str | None = None,
    rules: list[CategorizationRule] | None = None,
    semantic: bool = True,
) -> RuleMatchResult:
    """
    Multi-tier transaction evaluation:
    - Tier 1: Explicit user and default priority rules (100% confidence)
    - Tier 2: Semantic Keyword Classifier (85% confidence), skipped when
      ``semantic`` is False (callers that only want an explicit rule).
    """
    if not raw_payee:
        return RuleMatchResult(matched=False)

    if rules is None:
        rules = load_active_rules(db)

    target_text = raw_payee.upper().strip()
    abs_cents = abs(to_cents(amount)) if amount is not None else None

    # Tier 1: Explicit Rules Engine
    for rule in rules:
        # Check account constraint
        if rule.target_account_id and rule.target_account_id != account_id:
            continue

        # Check amount constraints (absolute amount comparison) if amount is provided
        if abs_cents is not None:
            if rule.min_amount_cents is not None and abs_cents < rule.min_amount_cents:
                continue
            if rule.max_amount_cents is not None and abs_cents > rule.max_amount_cents:
                continue

        rule_pattern = rule.pattern.upper().strip()
        is_match = False

        if rule.pattern_type == RulePatternType.EXACT:
            is_match = (target_text == rule_pattern)
        elif rule.pattern_type == RulePatternType.CONTAINS:
            is_match = (rule_pattern in target_text)
        elif rule.pattern_type == RulePatternType.STARTS_WITH:
            is_match = target_text.startswith(rule_pattern)
        elif rule.pattern_type == RulePatternType.REGEX:
            is_match = safe_regex_search(rule.pattern, raw_payee)

        if is_match:
            category = rule.category
            cat_name = category.name if category else None
            cat_color = category.color if category else None
            norm_name = rule.normalized_payee_override or normalize_payee(raw_payee)
            
            return RuleMatchResult(
                matched=True,
                rule_id=rule.id,
                category_id=rule.category_id,
                category_name=cat_name,
                category_color=cat_color,
                normalized_payee=norm_name,
                confidence=1.0,
            )

    if not semantic:
        return RuleMatchResult(matched=False)

    # Tier 2: Semantic Keyword Classification
    semantic_match = classify_by_semantic_keywords(raw_payee)
    if semantic_match:
        category = db.query(Category).filter(Category.slug == semantic_match.category_slug).first()
        if category:
            return RuleMatchResult(
                matched=True,
                rule_id=None,
                category_id=category.id,
                category_name=category.name,
                category_color=category.color,
                normalized_payee=normalize_payee(raw_payee),
                confidence=semantic_match.confidence,
            )

    return RuleMatchResult(matched=False, normalized_payee=normalize_payee(raw_payee))
