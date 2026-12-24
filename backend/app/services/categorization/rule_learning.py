"""Learning categorization rules from the categories people choose.

Used by the rules API, the categorization engine and ingestion. It lives in
the services layer so the engine doesn't import an API module.
"""

from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from app.core.visibility import unrestricted
from app.models.account import Account, AccountVisibility
from app.models.category import Category
from app.models.rule import CategorizationRule, RulePatternType
from app.services.categorization.default_rules import is_built_in
from app.services.categorization.generic_payees import (
    extract_learnable_pattern,
    is_generic_bank_payee,
)
from app.services.categorization.rules_engine import CompiledRules, load_active_rules


def _non_household_account_ids(db: Session, account_ids: set[str]) -> set[str]:
    """Ids among ``account_ids`` whose visibility is not HOUSEHOLD (NULL counts as HOUSEHOLD).

    Rules are readable by the whole household, so a payee seen only on a
    PRIVATE or TOTALS account must never be turned into one. The lookup runs
    unrestricted: the answer must not depend on who is asking.
    """
    if not account_ids:
        return set()
    with unrestricted():
        accounts = db.query(Account).filter(Account.id.in_(account_ids)).all()
    return {a.id for a in accounts if a.effective_visibility != AccountVisibility.HOUSEHOLD}


LEARNED_RULE_INDEX = "uq_categorization_rules_pattern"


class _LostRuleRace(Exception):
    """Another session added the same rule after this one's snapshot.

    Carries a serialization-failure SQLSTATE so the request is treated as a
    write conflict and replayed (core/db_retry.py); the replay sees the rule.
    """

    sqlstate = "40001"


def _is_learned_rule_conflict(exc: IntegrityError) -> bool:
    diag = getattr(exc.orig, "diag", None)
    name = getattr(diag, "constraint_name", None)
    return name == LEARNED_RULE_INDEX if name else LEARNED_RULE_INDEX in str(exc.orig)


def _learned_rules_for(db: Session, patterns: list[str]) -> dict[str, CategorizationRule]:
    """The rule each pattern already has: an active one of any type, else the
    (possibly inactive) CONTAINS rule a learned rule would collide with."""
    found: dict[str, CategorizationRule] = {}
    for i in range(0, len(patterns), 500):
        rules = (
            db.query(CategorizationRule)
            .filter(
                CategorizationRule.pattern.in_(patterns[i : i + 500]),
                or_(
                    CategorizationRule.is_active.is_(True),
                    CategorizationRule.pattern_type == RulePatternType.CONTAINS,
                ),
            )
            .order_by(CategorizationRule.is_active.desc())
            .all()
        )
        for rule in rules:
            found.setdefault(rule.pattern, rule)
    return found


def _learned_rule_for(db: Session, pattern: str) -> CategorizationRule | None:
    return _learned_rules_for(db, [pattern]).get(pattern)


def _relearn(rule: CategorizationRule, category_id: str, norm: str) -> None:
    """Point an existing rule at the category just chosen for its payee."""
    if rule.category_id != category_id:
        rule.category_id = category_id
        rule.normalized_payee_override = norm
    if not rule.is_active:
        # Choosing a category for the payee again turns its rule back on (this
        # used to add a second, active rule beside the inactive one).
        rule.is_active = True


def _new_learned_rule(category_id: str, pattern: str, norm: str) -> CategorizationRule:
    return CategorizationRule(
        category_id=category_id,
        priority=10,
        pattern_type=RulePatternType.CONTAINS,
        pattern=pattern,
        normalized_payee_override=norm,
        is_active=True,
    )


def _insert_learned_rules(
    db: Session, rules: list[CategorizationRule], *, only_new: bool = False
) -> dict[str, CategorizationRule]:
    """Insert new learned rules; a pattern another session added meanwhile is
    reused instead. Returns the rule now in place for each pattern.

    The unique index on (pattern, pattern_type) settles the race. Each insert
    runs in a savepoint so losing it leaves the caller's transaction usable;
    the first attempt inserts the whole batch in one savepoint and only a
    conflict falls back to one savepoint per rule. The serverless database
    has no savepoints: there a lost race replays the request.
    """
    if not rules:
        return {}
    if db.get_bind().dialect.name == "auroradsql":
        db.add_all(rules)
        try:
            db.flush()
        except IntegrityError as exc:
            if not _is_learned_rule_conflict(exc):
                raise
            raise OperationalError("learn categorization rule", None, _LostRuleRace(str(exc.orig))) from exc
        return {r.pattern: r for r in rules}

    try:
        with db.begin_nested():
            db.add_all(rules)
        return {r.pattern: r for r in rules}
    except IntegrityError as exc:
        if not _is_learned_rule_conflict(exc):
            raise

    placed: dict[str, CategorizationRule] = {}
    for candidate in rules:
        # The rolled-back savepoint left each candidate transient: add a fresh copy.
        rule = _new_learned_rule(candidate.category_id, candidate.pattern, candidate.normalized_payee_override)
        try:
            with db.begin_nested():
                db.add(rule)
            placed[rule.pattern] = rule
            continue
        except IntegrityError as exc:
            if not _is_learned_rule_conflict(exc):
                raise
        winner = _learned_rule_for(db, rule.pattern)
        if winner is None:
            # Committed after this transaction's snapshot: not visible here.
            raise OperationalError("learn categorization rule", None, _LostRuleRace(rule.pattern))
        if not only_new:
            _relearn(winner, rule.category_id, rule.normalized_payee_override)
        placed[rule.pattern] = winner
    return placed


def _built_in_covers(rules: CompiledRules, raw_payee: str, category_id: str, account_id: str | None) -> bool:
    """True when a built-in rule already gives this payee this category.

    Accepting that suggestion teaches nothing, and a rule learned from it would
    outrank the built-in ones: METRO learned from a grocery bill must not
    decide GAZ METRO. A generic bank label is classified by its notes instead.
    """
    if is_generic_bank_payee(raw_payee):
        return False
    rule = rules.first_match(raw_payee, None, account_id)
    return rule is not None and rule.category_id == category_id and is_built_in(rule)


def auto_learn_rule(
    db: Session,
    raw_payee: str,
    category_id: str,
    normalized_payee: str | None = None,
    notes: str | None = None,
    account_id: str | None = None,
    only_new: bool = False,
) -> CategorizationRule | None:
    """
    Adaptive Learning: When a user assigns a category to a transaction,
    Folio extracts a clean merchant pattern and automatically creates/updates
    a persistent CategorizationRule so future occurrences match seamlessly.

    Generic bank labels (e.g. ``MISC PAYMENT``, ``Transfer``) learn from
    ``notes`` when available, or skip creating an over-broad rule.

    ``only_new`` (AI answers) leaves a rule that already exists for the pattern
    as it is, active or not, and returns None.

    Flush-only: the caller owns the transaction boundary. This used to commit,
    which meant a failure part-way through an import left the earlier rows
    permanently committed despite the surrounding rollback.
    """
    if not raw_payee or not category_id:
        return None

    if account_id is not None and _non_household_account_ids(db, {account_id}):
        return None

    cat = db.query(Category).filter(Category.id == category_id).first()
    if not cat:
        return None

    extracted = extract_learnable_pattern(
        raw_payee,
        normalized_payee=normalized_payee,
        notes=notes,
    )
    if not extracted:
        return None

    pattern, norm = extracted
    if _built_in_covers(CompiledRules(load_active_rules(db)), raw_payee, category_id, account_id):
        return None

    existing_rule = _learned_rule_for(db, pattern)
    if existing_rule is not None:
        if only_new:
            return None
        _relearn(existing_rule, category_id, norm)
        return existing_rule
    return _insert_learned_rules(
        db, [_new_learned_rule(category_id, pattern, norm)], only_new=only_new
    ).get(pattern)


def auto_learn_rules_bulk(
    db: Session,
    learned: dict,
    *,
    only_new: bool = False,
) -> int:
    """Apply a batch of learned merchant->category associations in one pass.

    Accepts ``{raw_payee: (category_id, normalized_payee)}`` as well as
    ``{(raw_payee, note_key): (category_id, normalized_payee, notes)}``.
    Collecting during a loop and applying once afterwards avoids the two queries
    per transaction that the per-row path incurred on every import.
    ``only_new`` (AI answers) never changes a rule that already exists.
    """
    if not learned:
        return 0

    # Same outcome as calling auto_learn_rule per entry in order, but with one
    # category query and one rule query per chunk of patterns rather than two
    # queries per entry.
    # A value may carry a trailing account id as a 4th element; learning from a
    # non-HOUSEHOLD account is skipped (see _non_household_account_ids).
    blocked = _non_household_account_ids(
        db, {v[3] for v in learned.values() if len(v) == 4 and v[3] is not None}
    )
    rules = CompiledRules(load_active_rules(db))
    entries: list[tuple[str, str, str]] = []
    for key, val in learned.items():
        raw_payee = key[0] if isinstance(key, tuple) else key
        account_id = None
        if len(val) == 4:
            category_id, normalized_payee, notes, account_id = val
        elif len(val) == 3:
            category_id, normalized_payee, notes = val
        else:
            category_id, normalized_payee = val
            notes = key[1] if isinstance(key, tuple) and len(key) > 1 else None
        if not raw_payee or not category_id:
            continue
        if account_id in blocked:
            continue
        extracted = extract_learnable_pattern(raw_payee, normalized_payee=normalized_payee, notes=notes)
        if not extracted:
            continue
        pattern, norm = extracted
        if _built_in_covers(rules, raw_payee, category_id, account_id):
            continue
        entries.append((category_id, pattern, norm))

    if not entries:
        return 0

    category_ids = list({e[0] for e in entries})
    valid_categories = {
        row[0] for row in db.query(Category.id).filter(Category.id.in_(category_ids)).all()
    }

    existing = _learned_rules_for(db, list({e[1] for e in entries}))

    applied = 0
    new_rules: dict[str, CategorizationRule] = {}
    for category_id, pattern, norm in entries:
        if category_id not in valid_categories:
            continue
        rule = existing.get(pattern) or new_rules.get(pattern)
        if rule is not None:
            if only_new:
                continue
            _relearn(rule, category_id, norm)
        else:
            new_rules[pattern] = _new_learned_rule(category_id, pattern, norm)
        applied += 1

    _insert_learned_rules(db, list(new_rules.values()), only_new=only_new)
    db.flush()
    return applied
