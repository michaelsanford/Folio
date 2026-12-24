"""Categorization rules and 4-tier auto-classification MCP tools."""
from __future__ import annotations

from typing import Any

from mcp.server import MCPServer
from mcp.types import ToolAnnotations

from app.api.classification import (
    auto_classify_uncategorized as api_auto_classify,
    evaluate_transaction as api_evaluate,
)
from app.api.rules import (
    create_rule as api_create_rule,
    delete_rule as api_delete_rule,
    list_rules as api_list_rules,
    update_rule as api_update_rule,
)
from app.mcp.context import mcp_db_session, run_mcp_tool, serialize_value
from app.models.rule import CategorizationRule, RulePatternType
from app.schemas.classification import (
    AutoClassifyUncategorizedRequest,
    ClassificationEvaluateRequest,
)
from app.schemas.rule import (
    CategorizationRuleCreate,
    CategorizationRuleResponse,
    CategorizationRuleUpdate,
)

READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)
WRITE_SAFE = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=False, openWorldHint=False)
WRITE_DESTRUCTIVE = ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=False, openWorldHint=False)


def register_classification_tools(mcp: MCPServer) -> None:
    @mcp.tool(
        name="list_categorization_rules",
        description="List deterministic Tier 1 categorization rules (optionally filtered by search text or category_id).",
        annotations=READ_ONLY,
    )
    def list_categorization_rules(
        search: str | None = None,
        category_id: str | None = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        def work():
            with mcp_db_session() as (db, _principal):
                rules = api_list_rules(db=db)
                if category_id:
                    rules = [r for r in rules if r.category_id == category_id]
                if search:
                    needle = search.lower()
                    rules = [
                        r for r in rules
                        if needle in (r.pattern or "").lower()
                        or needle in (r.normalized_payee_override or "").lower()
                    ]
                return serialize_value(rules[: max(1, min(limit, 500))], schema=CategorizationRuleResponse)

        return run_mcp_tool(work)

    @mcp.tool(
        name="upsert_categorization_rule",
        description="Create or update a Tier 1 categorization rule (EXACT, STARTS_WITH, CONTAINS, or safe RE2 REGEX). CONTAINS matches from the start of a word; use REGEX to match inside one. Rules created here run before the built-in ones, then by priority (1 first). Requires mcp:write.",
        annotations=WRITE_DESTRUCTIVE,
    )
    def upsert_categorization_rule(
        pattern: str | None = None,
        category_id: str | None = None,
        pattern_type: str | None = None,
        priority: int | None = None,
        normalized_payee_override: str | None = None,
        target_account_id: str | None = None,
        is_active: bool | None = None,
        rule_id: str | None = None,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=True) as (db, _principal):
                if rule_id:
                    updates: dict[str, Any] = {}
                    if pattern is not None:
                        updates["pattern"] = pattern
                    if category_id is not None:
                        updates["category_id"] = category_id
                    if pattern_type:
                        updates["pattern_type"] = RulePatternType(pattern_type.upper())
                    if priority is not None:
                        updates["priority"] = priority
                    if normalized_payee_override is not None:
                        updates["normalized_payee_override"] = normalized_payee_override
                    if target_account_id is not None:
                        updates["target_account_id"] = target_account_id
                    if is_active is not None:
                        updates["is_active"] = is_active
                    return serialize_value(
                        api_update_rule(
                            rule_id=rule_id,
                            rule_in=CategorizationRuleUpdate(**updates),
                            db=db,
                        ),
                        schema=CategorizationRuleResponse,
                    )

                if not pattern or not category_id:
                    raise ValueError("Creating a rule requires pattern and category_id.")
                return serialize_value(
                    api_create_rule(
                        rule_in=CategorizationRuleCreate(
                            pattern=pattern,
                            category_id=category_id,
                            pattern_type=RulePatternType((pattern_type or "CONTAINS").upper()),
                            priority=10 if priority is None else priority,
                            normalized_payee_override=normalized_payee_override,
                            target_account_id=target_account_id,
                            is_active=True if is_active is None else is_active,
                        ),
                        db=db,
                    ),
                    schema=CategorizationRuleResponse,
                )

        return run_mcp_tool(work)

    @mcp.tool(
        name="delete_categorization_rule",
        description=(
            "Delete a Tier 1 categorization rule. Call with confirm=False to preview, show the user the "
            "rule, and only call with confirm=True (requires mcp:write) once they agree."
        ),
        annotations=WRITE_DESTRUCTIVE,
    )
    def delete_categorization_rule(rule_id: str, confirm: bool = False) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=confirm) as (db, _principal):
                rule = db.get(CategorizationRule, rule_id)
                if rule is None:
                    raise ValueError("Rule not found")
                summary = serialize_value(rule, schema=CategorizationRuleResponse)
                if not confirm:
                    return {"deleted": False, "preview": summary}
                api_delete_rule(rule_id=rule_id, db=db)
                return {"deleted": True, "rule": summary}

        return run_mcp_tool(work)

    @mcp.tool(
        name="test_classification",
        description="Dry-run Folio's 4-tier auto-classification engine against a payee/amount/notes without saving.",
        annotations=READ_ONLY,
    )
    def test_classification(
        raw_payee: str,
        amount: float,
        notes: str | None = None,
        account_type: str | None = None,
        min_confidence: float = 0.75,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session() as (db, _principal):
                return api_evaluate(
                    req=ClassificationEvaluateRequest(
                        raw_payee=raw_payee,
                        amount=amount,
                        notes=notes,
                        account_type=account_type,
                        enable_bedrock=False,
                        min_confidence=min_confidence,
                    ),
                    db=db,
                )

        return run_mcp_tool(work)

    @mcp.tool(
        name="auto_classify_uncategorized",
        description="Preview (dry_run=True) or apply (dry_run=False, requires mcp:write) Folio's auto-classification engine to uncategorized transactions in open years. A preview lists up to 200 proposed categories with the reason for each, least certain first; check them with the user before applying.",
        annotations=WRITE_SAFE,
    )
    def auto_classify_uncategorized(
        account_id: str | None = None,
        min_confidence: float = 0.75,
        dry_run: bool = True,
    ) -> dict[str, Any]:
        def work():
            # Allow dry_run preview with read-only mcp:read access.
            with mcp_db_session(write=not dry_run) as (db, _principal):
                return api_auto_classify(
                    req=AutoClassifyUncategorizedRequest(
                        account_id=account_id,
                        threshold=min_confidence,
                        dry_run=dry_run,
                        enable_bedrock=False,
                    ),
                    db=db,
                )

        return run_mcp_tool(work)
