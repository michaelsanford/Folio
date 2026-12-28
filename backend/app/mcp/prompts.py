"""Reusable MCP prompt workflows for household finance reviews."""
from __future__ import annotations

from mcp.server import MCPServer


def register_prompts(mcp: MCPServer) -> None:
    @mcp.prompt(
        name="monthly_review",
        description="Generate a monthly household finance review comparing income, spending, budget, and net worth.",
    )
    def monthly_review(year: int | None = None, month: int | None = None) -> str:
        period = f"{year}-{month:02d}" if (year and month) else "the current month"
        return (
            f"Please review my Folio finances for {period}. "
            "Use get_dashboard_summary, get_budget, and list_accounts to summarize: "
            "1) Net worth and biggest changes, "
            "2) Income vs spending vs cash flow, "
            "3) Budget categories that are over or significantly under target, and "
            "4) Two concrete recommendations for next month."
        )

    @mcp.prompt(
        name="triage_uncategorized",
        description="Inspect uncategorized transactions, preview auto-classification, and recommend categorization rules.",
    )
    def triage_uncategorized() -> str:
        return (
            "Check my uncategorized transactions in Folio using search_transactions(uncategorized_only=True) "
            "and auto_classify_uncategorized(dry_run=True). Summarize what can be auto-classified cleanly, "
            "group ambiguous merchants, and ask for my approval before applying batch categorizations or creating new rules."
        )

    @mcp.prompt(
        name="cash_flow_check",
        description="Check the next 90 days of projected cash flow for shortfalls or upcoming loan payments.",
    )
    def cash_flow_check(days: int = 90) -> str:
        return (
            f"Run get_cash_flow_forecast(days={days}) and list_accounts to inspect upcoming liquidity. "
            "Highlight any projected low-balance or negative days, list major upcoming debt payments, "
            "and suggest steps if a cash cushion gap is approaching."
        )

    @mcp.prompt(
        name="cra_contribution_check",
        description="Check registered plan contributions across household members and warn of any over-contribution risk.",
    )
    def cra_contribution_check(year: int | None = None) -> str:
        yr = f" for tax year {year}" if year else ""
        return (
            f"Use get_cra_contribution_limits{f'(year={year})' if year else '()'} and list_goals to report "
            f"each household member's TFSA and FHSA contribution room{yr}, and their RRSP and RESP contributions. "
            "Flag any risk of exceeding CRA annual or lifetime limits."
        )
