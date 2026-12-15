"""User regex rules must run in linear time and reject what the safe engine can't run."""

import time

import pytest

from app.models.rule import RulePatternType
from app.schemas.classification import MAX_CLASSIFICATION_TEXT_LENGTH
from app.services.categorization.rules_engine import (
    INVALID_PATTERN_MESSAGE,
    UNSUPPORTED_PATTERN_MESSAGE,
    regex_pattern_error,
    safe_regex_search,
)

# Shapes that slipped past the old nested-quantifier blocklist and backtrack
# exponentially under a backtracking engine.
BYPASS_PATTERNS = [r"(\w+\s?)+$", r"(a|aa)+$", r"(a+){2,}$", r"(.*a){12}"]
ADVERSARIAL_PAYEE = "a" * 5000 + "!"


def _category_id(client, slug="restaurants"):
    return next(c["id"] for c in client.get("/api/categories").json() if c["slug"] == slug)


@pytest.mark.parametrize("pattern", BYPASS_PATTERNS)
def test_bypass_patterns_evaluate_in_linear_time(pattern):
    if regex_pattern_error(pattern) is not None:
        assert safe_regex_search(pattern, ADVERSARIAL_PAYEE) is False
        return
    safe_regex_search(pattern, "warm-up")  # exclude compilation from the timing
    start = time.perf_counter()
    safe_regex_search(pattern, ADVERSARIAL_PAYEE)
    assert time.perf_counter() - start < 0.05


@pytest.mark.parametrize("pattern", BYPASS_PATTERNS)
def test_bypass_patterns_via_api_are_fast_or_rejected(client, pattern):
    resp = client.post(
        "/api/rules",
        json={
            "category_id": _category_id(client),
            "pattern": pattern,
            "pattern_type": RulePatternType.REGEX.value,
            "priority": 1,
        },
    )
    assert resp.status_code in (201, 422)
    payee = "a" * (MAX_CLASSIFICATION_TEXT_LENGTH - 1) + "!"
    start = time.perf_counter()
    evaluated = client.post("/api/classification/evaluate", json={"raw_payee": payee})
    assert evaluated.status_code == 200
    assert time.perf_counter() - start < 2.0  # request overhead included; ReDoS would take far longer


def test_normal_regex_rule_matches_case_insensitively(client):
    created = client.post(
        "/api/rules",
        json={
            "category_id": _category_id(client),
            "pattern": r"uber\s*eats|doordash",
            "pattern_type": RulePatternType.REGEX.value,
            "priority": 1,
            "normalized_payee_override": "Food Delivery",
        },
    )
    assert created.status_code == 201
    resp = client.post("/api/rules/test", json={"raw_payee": "UBER   EATS PENDING", "amount": -12.0})
    assert resp.status_code == 200
    assert resp.json()["matched"] is True
    assert resp.json()["suggested_payee"] == "Food Delivery"

    assert safe_regex_search(r"^AMZN\s+MKTP", "amzn mktp ca") is True
    assert safe_regex_search(r"^AMZN", "SHELL") is False


@pytest.mark.parametrize("pattern", [r"(AB)\1", r"STARBUCKS(?=\s)", r"(?<!NOT )TIM"])
def test_unsupported_features_rejected_on_create(client, pattern):
    resp = client.post(
        "/api/rules",
        json={
            "category_id": _category_id(client),
            "pattern": pattern,
            "pattern_type": RulePatternType.REGEX.value,
        },
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == UNSUPPORTED_PATTERN_MESSAGE
    assert safe_regex_search(pattern, "ABAB STARBUCKS TIM") is False


def test_invalid_regex_rejected_with_syntax_message(client):
    resp = client.post(
        "/api/rules",
        json={
            "category_id": _category_id(client),
            "pattern": "[unclosed",
            "pattern_type": RulePatternType.REGEX.value,
        },
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == INVALID_PATTERN_MESSAGE


def test_non_regex_rule_may_contain_regex_metacharacters(client):
    resp = client.post(
        "/api/rules",
        json={
            "category_id": _category_id(client),
            "pattern": r"(AB)\1",
            "pattern_type": RulePatternType.CONTAINS.value,
        },
    )
    assert resp.status_code == 201


def test_update_to_unsupported_regex_is_rejected(client):
    created = client.post(
        "/api/rules",
        json={
            "category_id": _category_id(client),
            "pattern": r"(AB)\1",
            "pattern_type": RulePatternType.CONTAINS.value,
        },
    )
    rule_id = created.json()["id"]
    # Switching only the type must still validate the stored pattern.
    resp = client.put(f"/api/rules/{rule_id}", json={"pattern_type": RulePatternType.REGEX.value})
    assert resp.status_code == 422
    resp = client.put(
        f"/api/rules/{rule_id}",
        json={"pattern": r"ABC(?=D)", "pattern_type": RulePatternType.REGEX.value},
    )
    assert resp.status_code == 422
    resp = client.put(
        f"/api/rules/{rule_id}",
        json={"pattern": r"ABC\s*D", "pattern_type": RulePatternType.REGEX.value},
    )
    assert resp.status_code == 200


def test_overlong_raw_payee_is_rejected(client):
    resp = client.post(
        "/api/classification/evaluate",
        json={"raw_payee": "A" * (MAX_CLASSIFICATION_TEXT_LENGTH + 1)},
    )
    assert resp.status_code == 422
    ok = client.post(
        "/api/classification/evaluate",
        json={"raw_payee": "A" * MAX_CLASSIFICATION_TEXT_LENGTH},
    )
    assert ok.status_code == 200


def test_overlong_batch_payee_is_rejected(client):
    resp = client.post(
        "/api/classification/batch-evaluate",
        json={"transactions": [{"raw_payee": "A" * (MAX_CLASSIFICATION_TEXT_LENGTH + 1)}]},
    )
    assert resp.status_code == 422
