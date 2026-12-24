import logging
import re
import unicodedata
from functools import lru_cache

import re2
from sqlalchemy.orm import Session, selectinload

from app.core.log_safety import safe
from app.core.money import to_cents
from app.models.category import Category
from app.models.rule import CategorizationRule, RulePatternType
from app.services.categorization.default_rules import rule_order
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
        logger.warning("Ignoring categorization regex that cannot be compiled: %r", safe(pattern[:60]))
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
    """Active rules in evaluation order (``rule_order``), with their categories eagerly loaded.

    Load once per request and pass the list down: evaluating a statement used to
    re-query every rule for every row (and lazily load each matched category).
    """
    return sorted(
        db.query(CategorizationRule)
        .options(selectinload(CategorizationRule.category))
        .filter(CategorizationRule.is_active.is_(True))
        .all(),
        key=rule_order,
    )


# Longest CONTAINS literal that must also end at a word end. Short names turn up
# at the start of unrelated words (MOBIL in MOBILE, WATER in WATERLOO, SHELL in
# SHELLEY), while banks glue text onto the longer ones (NETFLIXCOM, COSTCOWHSE)
# and longer patterns often stop short of the full name (MCDONALD, TIM HORTON).
SHORT_LITERAL_LENGTH = 5
# Endings a short name may still carry: WENDYS, HULUCOM.
_SHORT_LITERAL_ENDINGS = ("", "S", "COM")


def _is_word_letter(ch: str) -> bool:
    """A letter in any script, or an accent combined onto one. Digits are not
    letters: ESSO matches in ESSO1234. Nor are the free-standing accents ("ˆ")
    that some bank exports put in front of a name."""
    return (ch.isalpha() and unicodedata.category(ch) != "Lm") or unicodedata.combining(ch) != 0


def _stands_as_word(text: str, literal: str) -> bool:
    """True when ``literal`` occurs in ``text`` at the start of a word.

    A short literal must reach the end of the word too. A literal whose first
    (or last) character is not a letter carries its own edge there. Both
    arguments are already upper-cased.
    """
    if not literal:
        return True
    check_start = _is_word_letter(literal[0])
    check_end = len(literal) <= SHORT_LITERAL_LENGTH and _is_word_letter(literal[-1])
    start = text.find(literal)
    while start != -1:
        if not (check_start and start and _is_word_letter(text[start - 1])):
            if not check_end:
                return True
            rest = text[start + len(literal) : start + len(literal) + 4]
            if any(
                rest.startswith(ending) and not any(map(_is_word_letter, rest[len(ending) : len(ending) + 1]))
                for ending in _SHORT_LITERAL_ENDINGS
            ):
                return True
        start = text.find(literal, start + 1)
    return False


def contains_matches(pattern: str, text: str) -> bool:
    """Whether a CONTAINS rule with this pattern matches ``text``."""
    return _stands_as_word(text.upper().strip(), pattern.upper().strip())


def _literal_set(anchor_start: bool, patterns: list[str]) -> re2.Set:
    """An RE2 set matching every literal in ``patterns`` at once.

    Patterns and text are both upper-cased in Python first and matched
    case-sensitively here, so case folding is exactly ``str.upper()`` (accents,
    ``ß`` -> ``SS`` and all) as in the per-rule comparison it replaces.
    """
    options = re2.Options()
    options.log_errors = False
    options.max_mem = 64 << 20
    literal_set = re2.Set.MatchSet(options) if anchor_start else re2.Set.SearchSet(options)
    for pattern in patterns:
        literal_set.Add(re2.escape(pattern))
    literal_set.Compile()
    return literal_set


class CompiledRules:
    """Active rules compiled once for evaluating many payees.

    Evaluating a payee used to test every rule in turn. Here EXACT patterns are
    a dict lookup, all CONTAINS patterns are one RE2 set search and all
    STARTS_WITH patterns one anchored RE2 set search, each returning every
    pattern that matches. A CONTAINS hit then has to stand as a word
    (``_stands_as_word``): RE2 only narrows the candidates, so the rule is the
    same whichever way they were found. The winner is still the first rule in list (priority)
    order that matches and passes its account and amount constraints: the
    literal hits give the best literal candidate, and REGEX rules are only run
    while they precede it.
    """

    __slots__ = (
        "rules", "_filters", "_exact", "_regex", "_literal_groups",
    )

    def __init__(self, rules: list[CategorizationRule]):
        self.rules = list(rules)
        self._filters: list[tuple[str | None, int | None, int | None]] = []
        self._exact: dict[str, list[int]] = {}
        contains: dict[str, list[int]] = {}
        starts: dict[str, list[int]] = {}
        self._regex: list[tuple[int, re2._Regexp | None]] = []

        for index, rule in enumerate(self.rules):
            self._filters.append((rule.target_account_id, rule.min_amount_cents, rule.max_amount_cents))
            pattern_type = rule.pattern_type
            if pattern_type == RulePatternType.REGEX:
                self._regex.append((index, _compile_pattern(rule.pattern)))
                continue
            literal = rule.pattern.upper().strip()
            if pattern_type == RulePatternType.EXACT:
                self._exact.setdefault(literal, []).append(index)
            elif pattern_type == RulePatternType.CONTAINS:
                contains.setdefault(literal, []).append(index)
            elif pattern_type == RulePatternType.STARTS_WITH:
                starts.setdefault(literal, []).append(index)

        # (anchored, compiled set, literals, rule indices per literal)
        self._literal_groups = [
            (anchored, _literal_set(anchored, list(group)), list(group), list(group.values()))
            for anchored, group in ((False, contains), (True, starts))
            if group
        ]

    def _passes(self, index: int, abs_cents: int | None, account_id: str | None) -> bool:
        target_account_id, min_cents, max_cents = self._filters[index]
        if target_account_id and target_account_id != account_id:
            return False
        if abs_cents is not None:
            if min_cents is not None and abs_cents < min_cents:
                return False
            if max_cents is not None and abs_cents > max_cents:
                return False
        return True

    def first_match(
        self, raw_payee: str, abs_cents: int | None, account_id: str | None
    ) -> CategorizationRule | None:
        """The first rule, in priority order, that applies to this payee."""
        target_text = raw_payee.upper().strip()
        candidates: list[int] = list(self._exact.get(target_text, ()))
        for anchored, literal_set, literals, rule_groups in self._literal_groups:
            try:
                hits = literal_set.Match(target_text) or ()
            except UnicodeEncodeError:
                # Text RE2 cannot take (a lone surrogate): compare in Python.
                hits = [
                    k for k, literal in enumerate(literals)
                    if (target_text.startswith(literal) if anchored else literal in target_text)
                ]
            for hit in hits:
                if not anchored and not _stands_as_word(target_text, literals[hit]):
                    continue
                candidates.extend(rule_groups[hit])

        best: int | None = None
        for index in sorted(candidates):
            if self._passes(index, abs_cents, account_id):
                best = index
                break

        for index, compiled in self._regex:
            if best is not None and index > best:
                break
            if (
                compiled is not None
                and self._passes(index, abs_cents, account_id)
                and compiled.search(raw_payee) is not None
            ):
                return self.rules[index]

        return self.rules[best] if best is not None else None


def evaluate_rules(
    db: Session,
    raw_payee: str,
    amount: float | None = None,
    account_id: str | None = None,
    rules: list[CategorizationRule] | CompiledRules | None = None,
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
    # Callers evaluating many payees pass a CompiledRules built once
    # (ClassificationContext does); a plain list is compiled for this call.
    compiled = rules if isinstance(rules, CompiledRules) else CompiledRules(rules)

    abs_cents = abs(to_cents(amount)) if amount is not None else None

    # Tier 1: Explicit Rules Engine (account and absolute-amount constraints,
    # then the pattern; first rule in priority order wins)
    rule = compiled.first_match(raw_payee, abs_cents, account_id)
    if rule is not None:
        category = rule.category
        return RuleMatchResult(
            matched=True,
            rule_id=rule.id,
            category_id=rule.category_id,
            category_name=category.name if category else None,
            category_color=category.color if category else None,
            normalized_payee=rule.normalized_payee_override or normalize_payee(raw_payee),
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
