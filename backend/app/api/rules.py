from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload, selectinload
from app.core.batching import batched_commits
from app.core.database import get_db
from app.core.visibility import visible_account_ids
from app.models.rule import CategorizationRule, RulePatternType
from app.models.category import Category
from app.core.period_lock import open_period
from app.models.transaction import Transaction, TransactionSplit
from app.schemas.rule import (
    CategorizationRuleCreate,
    CategorizationRuleUpdate,
    CategorizationRuleResponse,
    TestRuleMatchRequest,
    TestRuleMatchResponse,
)
from app.services.categorization.default_rules import DEFAULT_RULES, default_rule_id, rule_order
from app.services.categorization.rule_learning import _is_learned_rule_conflict
from app.services.categorization.rules_engine import evaluate_rules, regex_pattern_error

router = APIRouter(prefix="/rules", tags=["Categorization Rules"])

def seed_default_rules(db: Session):
    """Populates default categorization rules, adding any missing rules incrementally."""
    categories = db.query(Category).all()
    slug_map = {cat.slug: cat.id for cat in categories}

    existing = db.query(CategorizationRule.id, CategorizationRule.pattern).all()
    existing_ids = {rule_id for rule_id, _ in existing}
    existing_patterns = {pattern.upper() for _, pattern in existing}

    new_rules = []
    for rule_def in DEFAULT_RULES:
        if rule_def["pattern"].upper() in existing_patterns:
            continue
        rule_id = default_rule_id(rule_def["pattern_type"], rule_def["pattern"])
        if rule_id in existing_ids:
            continue  # a built-in rule whose pattern was edited: keep the edit

        cat_id = slug_map.get(rule_def["category_slug"])
        if not cat_id:
            continue

        new_rules.append(
            CategorizationRule(
                id=rule_id,
                category_id=cat_id,
                priority=rule_def["priority"],
                pattern_type=rule_def["pattern_type"],
                pattern=rule_def["pattern"],
                normalized_payee_override=rule_def["normalized_payee"],
                is_active=True,
            )
        )

    if new_rules:
        db.add_all(new_rules)
        db.commit()


@router.get("", response_model=list[CategorizationRuleResponse])
def list_rules(db: Session = Depends(get_db)):
    # Default rules are seeded at startup; a read must not write.
    # Listed in the order they are evaluated.
    return sorted(
        db.query(CategorizationRule).options(joinedload(CategorizationRule.category)).all(),
        key=rule_order,
    )


def _reject_unusable_regex(pattern_type: RulePatternType | None, pattern: str | None) -> None:
    """A regex rule that can't be compiled would silently never match: refuse it."""
    if pattern_type != RulePatternType.REGEX or not pattern:
        return
    error = regex_pattern_error(pattern)
    if error:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=error)


def _check_account(db: Session, account_id: str | None, rule: CategorizationRule | None = None) -> None:
    """A rule may only be newly limited to an account the person sees in detail."""
    if account_id is None or (rule is not None and account_id == rule.target_account_id):
        return
    if account_id not in visible_account_ids(db):
        raise HTTPException(status_code=404, detail="Account not found")


DUPLICATE_RULE_MESSAGE = "A rule with that pattern and match type already exists."


def _commit_rule(db: Session) -> None:
    """Commit a created or edited rule; a second rule for the same pattern is a 409."""
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        if _is_learned_rule_conflict(exc):
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=DUPLICATE_RULE_MESSAGE) from exc
        raise


@router.post("", response_model=CategorizationRuleResponse, status_code=status.HTTP_201_CREATED)
def create_rule(rule_in: CategorizationRuleCreate, db: Session = Depends(get_db)):
    category = db.query(Category).filter(Category.id == rule_in.category_id).first()
    if not category:
        raise HTTPException(status_code=404, detail="Category not found")
    _reject_unusable_regex(rule_in.pattern_type, rule_in.pattern)
    _check_account(db, rule_in.target_account_id)

    rule = CategorizationRule(**rule_in.model_dump())
    db.add(rule)
    _commit_rule(db)
    db.refresh(rule)
    return rule


@router.put("/{rule_id}", response_model=CategorizationRuleResponse)
def update_rule(rule_id: str, rule_in: CategorizationRuleUpdate, db: Session = Depends(get_db)):
    rule = db.query(CategorizationRule).filter(CategorizationRule.id == rule_id).first()
    if not rule:
        raise HTTPException(status_code=404, detail="Rule not found")

    update_data = rule_in.model_dump(exclude_unset=True)
    _reject_unusable_regex(
        update_data.get("pattern_type") or rule.pattern_type,
        update_data.get("pattern") or rule.pattern,
    )
    if "category_id" in update_data and update_data["category_id"] != rule.category_id:
        if db.query(Category.id).filter(Category.id == update_data["category_id"]).first() is None:
            raise HTTPException(status_code=404, detail="Category not found")
    _check_account(db, update_data.get("target_account_id"), rule)
    for field, val in update_data.items():
        setattr(rule, field, val)

    _commit_rule(db)
    db.refresh(rule)
    return rule


@router.delete("/{rule_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_rule(rule_id: str, db: Session = Depends(get_db)):
    rule = db.query(CategorizationRule).filter(CategorizationRule.id == rule_id).first()
    if not rule:
        raise HTTPException(status_code=404, detail="Rule not found")

    db.delete(rule)
    db.commit()
    return None


@router.post("/test", response_model=TestRuleMatchResponse)
def test_rule_match(req: TestRuleMatchRequest, db: Session = Depends(get_db)):
    match_result = evaluate_rules(db, req.raw_payee, req.amount, req.account_id)
    if not match_result.matched:
        return TestRuleMatchResponse(matched=False, suggested_payee=match_result.normalized_payee)

    rule = db.query(CategorizationRule).filter(CategorizationRule.id == match_result.rule_id).first() if match_result.rule_id else None
    rule_resp = CategorizationRuleResponse.model_validate(rule) if rule else None

    return TestRuleMatchResponse(
        matched=True,
        matched_rule=rule_resp,
        suggested_category_id=match_result.category_id,
        suggested_payee=match_result.normalized_payee,
    )


@router.post("/apply-batch", status_code=status.HTTP_200_OK)
def apply_rules_batch(db: Session = Depends(get_db)):
    """
    Applies active categorization rules, user history, and semantic heuristics
    (including transaction notes) to all uncategorized transactions.
    """
    from app.services.categorization.engine import ClassificationEngine

    # Filter in SQL: only rows with no categorized split are loaded, instead of
    # every transaction in the vault being materialized and filtered in Python.
    has_category = (
        select(TransactionSplit.id)
        .where(
            TransactionSplit.transaction_id == Transaction.id,
            TransactionSplit.category_id.isnot(None),
        )
        .exists()
    )
    uncategorized_txns = (
        db.query(Transaction)
        .options(selectinload(Transaction.splits), joinedload(Transaction.account))
        .filter(~has_category, open_period(db))  # closed years stay as they were
        .all()
    )

    if not uncategorized_txns:
        return {"applied_count": 0}

    items = [
        {
            "raw_payee": txn.raw_payee,
            "notes": txn.notes,
            "amount": txn.amount,
            "account_id": txn.account_id,
            "account_type": (
                txn.account.type.value
                if txn.account and hasattr(txn.account.type, "value")
                else (str(txn.account.type) if txn.account else None)
            ),
        }
        for txn in uncategorized_txns
    ]

    results = ClassificationEngine.classify_batch(db, items, enable_bedrock=False)

    applied_count = 0
    # Rules the classifier learned are pending in the session; they go out with
    # the first batch.
    with batched_commits(db) as batch:
        for txn, match in zip(uncategorized_txns, results):
            if not match.matched or not match.category_id:
                continue
            if match.normalized_payee:
                txn.normalized_payee = match.normalized_payee

            if txn.splits:
                txn.splits[0].category_id = match.category_id
            else:
                txn.splits.append(TransactionSplit(category_id=match.category_id, amount=txn.amount))

            applied_count += 1
            batch.changed(2)

    return {"applied_count": applied_count}
