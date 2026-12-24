"""End-to-end Streamable HTTP MCP protocol, tools, resources, and prompts tests."""
from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.core.database import get_db
from app.core.security import require_auth
from app.main import app, mount_mcp_routes

MCP_HEADERS_BASE = {
    "Accept": "application/json, text/event-stream",
    "Content-Type": "application/json",
}


def _rpc(client: TestClient, token: str, method: str, params: dict | None = None, req_id: int = 1):
    payload: dict = {"jsonrpc": "2.0", "id": req_id, "method": method}
    if params is not None:
        payload["params"] = params
    return client.post(
        "/mcp",
        headers={**MCP_HEADERS_BASE, "Authorization": f"Bearer {token}"},
        json=payload,
        follow_redirects=False,
    )


@pytest.fixture
def mcp_env(db_session, sample_checking_account, monkeypatch):
    monkeypatch.setattr(settings, "FOLIO_MCP_ENABLED", True)
    monkeypatch.setattr(settings, "FOLIO_PUBLIC_URL", "")
    monkeypatch.setattr(settings, "FOLIO_ORIGIN_VERIFY_SECRET", "")
    mount_mcp_routes(app)

    def override_get_db():
        yield db_session

    def override_require_auth():
        return {"sub": "test-owner"}

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[require_auth] = override_require_auth
    try:
        with TestClient(app) as client:
            tok_rw = client.post(
                "/api/mcp/tokens",
                json={"label": "RW Test", "scopes": ["mcp:read", "mcp:write"], "expires_in_days": 7},
            ).json()["token"]
            yield client, tok_rw, sample_checking_account
    finally:
        app.dependency_overrides.clear()


def test_mcp_initialize_no_redirect_and_listings(mcp_env):
    client, token, _acct = mcp_env

    init_res = _rpc(
        client,
        token,
        "initialize",
        {
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": {"name": "pytest-client", "version": "1.0"},
        },
    )
    # CRITICAL: must NOT 307 redirect (would drop Authorization header in remote clients).
    assert init_res.status_code == 200
    assert init_res.headers["content-type"].startswith("application/json")
    assert init_res.headers["Cross-Origin-Resource-Policy"] == "cross-origin"
    assert init_res.headers["Cache-Control"] == "no-store"
    assert init_res.json()["result"]["serverInfo"]["name"] == "Folio"

    tools_res = _rpc(client, token, "tools/list", req_id=2)
    assert tools_res.status_code == 200
    tools = {t["name"]: t for t in tools_res.json()["result"]["tools"]}
    assert "get_dashboard_summary" in tools
    assert "search_transactions" in tools
    assert "create_transaction" in tools
    assert "delete_transaction" in tools
    assert "get_cra_contribution_limits" in tools
    assert "get_investment_portfolio" in tools
    assert tools["list_accounts"]["annotations"]["readOnlyHint"] is True
    assert tools["delete_transaction"]["annotations"]["destructiveHint"] is True
    assert tools["delete_goal"]["annotations"]["destructiveHint"] is True
    assert tools["delete_categorization_rule"]["annotations"]["destructiveHint"] is True
    # Excluded admin operations must never be exposed via MCP.
    assert "delete_account" not in tools
    assert "seed_demo_data" not in tools

    res_list = _rpc(client, token, "resources/list", req_id=3)
    assert res_list.status_code == 200
    uris = {r["uri"] for r in res_list.json()["result"]["resources"]}
    assert {"folio://overview", "folio://accounts", "folio://categories", "folio://budget/current", "folio://cra-limits"} <= uris

    prompts_list = _rpc(client, token, "prompts/list", req_id=4)
    assert prompts_list.status_code == 200
    names = {p["name"] for p in prompts_list.json()["result"]["prompts"]}
    assert {"monthly_review", "triage_uncategorized", "cash_flow_check", "cra_contribution_check"} <= names


def test_mcp_tool_roundtrip_crud_and_resources(mcp_env):
    client, token, checking = mcp_env

    # List accounts & categories
    accts_res = _rpc(client, token, "tools/call", {"name": "list_accounts", "arguments": {}}, req_id=10)
    assert accts_res.status_code == 200
    assert accts_res.json()["result"].get("isError") is not True
    assert checking.name in accts_res.text

    cats_res = _rpc(client, token, "tools/call", {"name": "list_categories", "arguments": {}}, req_id=11)
    assert cats_res.status_code == 200
    assert cats_res.json()["result"].get("isError") is not True

    # Create transaction -> search -> update -> delete
    create_res = _rpc(
        client,
        token,
        "tools/call",
        {
            "name": "create_transaction",
            "arguments": {
                "account_id": checking.id,
                "transaction_date": "2026-12-10",
                "raw_payee": "TIM HORTONS #401",
                "amount": -6.75,
            },
        },
        req_id=12,
    )
    assert create_res.status_code == 200
    assert create_res.json()["result"].get("isError") is not True
    txn_data = json.loads(create_res.json()["result"]["content"][0]["text"])
    txn_id = txn_data["id"]
    assert txn_data["amount"] == -6.75

    search_res = _rpc(
        client,
        token,
        "tools/call",
        {"name": "search_transactions", "arguments": {"search": "TIM HORTONS"}},
        req_id=13,
    )
    assert search_res.status_code == 200
    search_data = json.loads(search_res.json()["result"]["content"][0]["text"])
    assert search_data["total_count"] == 1
    assert search_data["matching_sum"] == -6.75

    upd_res = _rpc(
        client,
        token,
        "tools/call",
        {"name": "update_transaction", "arguments": {"transaction_id": txn_id, "notes": "Morning coffee"}},
        req_id=14,
    )
    assert upd_res.status_code == 200
    assert "Morning coffee" in upd_res.text

    del_res = _rpc(
        client,
        token,
        "tools/call",
        {"name": "delete_transaction", "arguments": {"transaction_id": txn_id, "confirm": True}},
        req_id=15,
    )
    assert del_res.status_code == 200
    assert del_res.json()["result"].get("isError") is not True
    assert json.loads(del_res.json()["result"]["content"][0]["text"])["deleted"] is True

    # Read resource & prompt
    read_res = _rpc(client, token, "resources/read", {"uri": "folio://accounts"}, req_id=16)
    assert read_res.status_code == 200
    assert checking.name in read_res.text

    prompt_res = _rpc(client, token, "prompts/get", {"name": "monthly_review", "arguments": {}}, req_id=17)
    assert prompt_res.status_code == 200
    assert "get_dashboard_summary" in prompt_res.text

    # Dashboard, CRA limits, forecast, and loan payment estimate
    for idx, (tool_name, args) in enumerate([
        ("get_dashboard_summary", {}),
        ("get_cra_contribution_limits", {}),
        ("get_cash_flow_forecast", {"days": 30}),
        ("estimate_loan_payment", {"principal": 500000, "interest_rate": 4.99, "compounding": "SEMI_ANNUAL", "payment_frequency": "MONTHLY", "amortization_months": 300}),
    ], start=20):
        res = _rpc(client, token, "tools/call", {"name": tool_name, "arguments": args}, req_id=idx)
        assert res.status_code == 200
        assert res.json()["result"].get("isError") is not True, f"{tool_name} failed: {res.text}"


def test_readme_lists_every_tool(mcp_env):
    import re
    from pathlib import Path

    client, token, _acct = mcp_env
    listing = _rpc(client, token, "tools/list").json()["result"]["tools"]

    readme = (Path(__file__).resolve().parents[2] / "README.md").read_text(encoding="utf-8")
    section = readme.split("### Tools\n", 1)[1].split("\n### ", 1)[0]
    bullets = "\n".join(line for line in section.splitlines() if line.startswith("- "))
    documented = {name for name in re.findall(r"`([a-z_]+)`", bullets)}
    assert documented == {tool["name"] for tool in listing}


def test_prepayment_types_offered_to_clients_are_real(mcp_env):
    from app.models.loan_term import PrepaymentType

    client, token, _acct = mcp_env
    listing = _rpc(client, token, "tools/list").json()["result"]["tools"]
    schema = next(t for t in listing if t["name"] == "manage_loan_prepayment")["inputSchema"]
    offered = next(o["enum"] for o in schema["properties"]["prepayment_type"]["anyOf"] if "enum" in o)
    assert set(offered) == {t.value for t in PrepaymentType}
