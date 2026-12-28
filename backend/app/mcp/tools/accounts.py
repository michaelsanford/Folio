"""Account, loan amortization, payment estimate, and prepayment MCP tools."""
from __future__ import annotations

from datetime import date
from typing import Any, Literal

from mcp.server import MCPServer
from mcp.types import ToolAnnotations

from app.api.accounts import (
    create_account as api_create_account,
    create_loan_term as api_create_term,
    create_loan_prepayment as api_create_prepayment,
    delete_account_valuation as api_delete_valuation,
    delete_loan_prepayment as api_delete_prepayment,
    delete_loan_term as api_delete_term,
    get_account as api_get_account,
    get_loan_amortization as api_get_loan_amortization,
    get_loan_payment_estimate as api_payment_estimate,
    get_loan_renewal_draft as api_get_renewal_draft,
    get_loan_split_suggestion as api_get_split_suggestion,
    list_account_valuations as api_list_valuations,
    list_accounts as api_list_accounts,
    list_loan_prepayments as api_list_prepayments,
    list_loan_terms as api_list_terms,
    set_account_valuation as api_set_valuation,
    update_account as api_update_account,
    update_loan_prepayment as api_update_prepayment,
    update_loan_term as api_update_term,
)
from app.mcp.context import mcp_db_session, run_mcp_tool, serialize_value
from app.models.account import Account, AccountType, LoanCompounding, PaymentFrequency
from app.models.loan_term import PrepaymentType
from app.schemas.account import AccountCreate, AccountResponse, AccountUpdate, AccountVisibility
from app.schemas.loans import (
    LoanPrepaymentCreate,
    LoanPrepaymentResponse,
    LoanPrepaymentUpdate,
    LoanTermCreate,
    LoanTermResponse,
    LoanTermUpdate,
)
from app.schemas.valuation import AccountValuationIn

READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)
WRITE_DESTRUCTIVE = ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=False, openWorldHint=False)


def register_account_tools(mcp: MCPServer) -> None:
    @mcp.tool(
        name="list_accounts",
        description="List visible household accounts (plus others' totals-only accounts in redacted form). Liability balances are positive amounts owed.",
        annotations=READ_ONLY,
    )
    def list_accounts(
        is_active: bool | None = None,
        account_type: str | None = None,
        owner_member_id: str | None = None,
    ) -> list[dict[str, Any]]:
        def work():
            with mcp_db_session() as (db, _principal):
                parsed_type = AccountType(account_type.upper()) if account_type else None
                return serialize_value(
                    api_list_accounts(
                        is_active=is_active,
                        account_type=parsed_type,
                        owner_member_id=owner_member_id,
                        db=db,
                    ),
                    schema=AccountResponse,
                )

        return run_mcp_tool(work)

    @mcp.tool(
        name="get_account_details",
        description="Get full details for a single account by ID.",
        annotations=READ_ONLY,
    )
    def get_account_details(account_id: str) -> dict[str, Any]:
        def work():
            with mcp_db_session() as (db, _principal):
                return serialize_value(api_get_account(account_id=account_id, db=db), schema=AccountResponse)

        return run_mcp_tool(work)

    @mcp.tool(
        name="upsert_account",
        description=(
            "Create a new account or update an existing account (omit account_id to create; provide account_id to "
            "update). is_active=false closes the account: its balance must be exactly zero with no open holdings, "
            "and its history is kept. payment_due_day (1-31, 0 to clear) is for credit cards only. A closed account's money (transactions, balance, holdings, terms) can't change "
            "until is_active=true reopens it. Requires mcp:write."
        ),
        annotations=WRITE_DESTRUCTIVE,
    )
    def upsert_account(
        account_id: str | None = None,
        name: str | None = None,
        type: str | None = None,
        institution: str | None = None,
        account_number_mask: str | None = None,
        currency: str | None = None,
        current_balance: float | None = None,
        balance_as_of_date: str | None = None,
        credit_limit: float | None = None,
        interest_rate: float | None = None,
        compounding: str | None = None,
        payment_frequency: str | None = None,
        is_active: bool | None = None,
        owner_member_ids: list[str] | None = None,
        visibility: str | None = None,
        notes: str | None = None,
        payment_due_day: int | None = None,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=True) as (db, principal):
                parsed_date = date.fromisoformat(balance_as_of_date) if balance_as_of_date else None
                parsed_vis = AccountVisibility(visibility.upper()) if visibility else None
                parsed_comp = LoanCompounding(compounding.upper()) if compounding else None
                parsed_freq = PaymentFrequency(payment_frequency.upper()) if payment_frequency else None

                if account_id:
                    fields: dict[str, Any] = {}
                    for k, v in {
                        "name": name,
                        "type": AccountType(type.upper()) if type else None,
                        "institution": institution,
                        "account_number_mask": account_number_mask,
                        "currency": currency.upper() if currency else None,
                        "current_balance": current_balance,
                        "balance_as_of_date": parsed_date,
                        "credit_limit": credit_limit,
                        "interest_rate": interest_rate,
                        "compounding": parsed_comp,
                        "payment_frequency": parsed_freq,
                        "is_active": is_active,
                        "owner_member_ids": owner_member_ids,
                        "visibility": parsed_vis,
                        "notes": notes,
                    }.items():
                        if v is not None:
                            fields[k] = v
                    if payment_due_day is not None:
                        fields["payment_due_day"] = payment_due_day or None
                    return serialize_value(
                        api_update_account(
                            account_id=account_id,
                            account_in=AccountUpdate(**fields),
                            actor=principal.actor,
                            db=db,
                        ),
                        schema=AccountResponse,
                    )

                if not name or not type:
                    raise ValueError("Creating an account requires both name and type.")
                payload = AccountCreate(
                    name=name,
                    type=AccountType(type.upper()),
                    institution=institution,
                    account_number_mask=account_number_mask,
                    currency=(currency or "CAD").upper(),
                    current_balance=current_balance if current_balance is not None else 0.0,
                    balance_as_of_date=parsed_date,
                    credit_limit=credit_limit,
                    interest_rate=interest_rate,
                    compounding=parsed_comp or LoanCompounding.MONTHLY,
                    payment_frequency=parsed_freq or PaymentFrequency.MONTHLY,
                    is_active=True if is_active is None else is_active,
                    owner_member_ids=owner_member_ids,
                    visibility=parsed_vis or AccountVisibility.HOUSEHOLD,
                    notes=notes,
                    payment_due_day=payment_due_day or None,
                )
                return serialize_value(api_create_account(account_in=payload, actor=principal.actor, db=db), schema=AccountResponse)

        return run_mcp_tool(work)

    @mcp.tool(
        name="get_loan_amortization",
        description="Get a loan or mortgage amortization schedule summary, upcoming payments, and an optional principal/interest split suggestion.",
        annotations=READ_ONLY,
    )
    def get_loan_amortization(
        account_id: str,
        schedule_limit: int = 12,
        payment_amount_for_split: float | None = None,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session() as (db, _principal):
                sched = serialize_value(api_get_loan_amortization(account_id=account_id, db=db))
                cap = max(0, min(schedule_limit, 120))
                if isinstance(sched, dict) and isinstance(sched.get("schedule"), list):
                    sched["schedule_total_entries"] = len(sched["schedule"])
                    sched["schedule"] = sched["schedule"][:cap]
                split = serialize_value(
                    api_get_split_suggestion(
                        account_id=account_id,
                        payment_amount=payment_amount_for_split,
                        db=db,
                    )
                )
                return {"amortization": sched, "split_suggestion": split}

        return run_mcp_tool(work)

    @mcp.tool(
        name="estimate_loan_payment",
        description="Compute exact Canadian semi-annual or monthly compounded loan payment and first-period interest.",
        annotations=READ_ONLY,
    )
    def estimate_loan_payment(
        principal: float,
        interest_rate: float,
        compounding: str = "SEMI_ANNUAL",
        payment_frequency: str = "MONTHLY",
        amortization_months: int | None = 300,
    ) -> dict[str, Any]:
        def work():
            return api_payment_estimate(
                principal=principal,
                interest_rate=interest_rate,
                compounding=LoanCompounding(compounding.upper()),
                payment_frequency=PaymentFrequency(payment_frequency.upper()),
                amortization_months=amortization_months,
            )

        return run_mcp_tool(work)

    @mcp.tool(
        name="manage_loan_prepayment",
        description="Create, update, or delete a modeled prepayment on a term loan: LUMP_SUM (once), ANNUAL_LUMP_SUM (yearly), or RECURRING_EXTRA (added to every payment). delete only previews the prepayment until called with confirm=true: show the user first. Previews are read-only; the rest requires mcp:write.",
        annotations=ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=False, openWorldHint=False),
    )
    def manage_loan_prepayment(
        account_id: str,
        action: Literal["create", "update", "delete"],
        prepayment_id: str | None = None,
        prepayment_type: Literal["LUMP_SUM", "ANNUAL_LUMP_SUM", "RECURRING_EXTRA"] | None = None,
        amount: float | None = None,
        effective_date: str | None = None,
        label: str | None = None,
        confirm: bool = False,
    ) -> dict[str, Any]:
        def work():
            act = action.lower()
            previewing = act == "delete" and not confirm
            with mcp_db_session(write=not previewing) as (db, principal):
                if act == "delete":
                    if not prepayment_id:
                        raise ValueError("prepayment_id is required to delete.")
                    prepayments = api_list_prepayments(account_id=account_id, db=db)
                    prepayment = next((p for p in prepayments if p.id == prepayment_id), None)
                    if prepayment is None:
                        raise ValueError("Prepayment not found")
                    summary = serialize_value(prepayment, schema=LoanPrepaymentResponse)
                    if previewing:
                        return {"deleted": False, "preview": summary}
                    api_delete_prepayment(
                        account_id=account_id,
                        prepayment_id=prepayment_id,
                        actor=principal.actor,
                        db=db,
                    )
                    return {"deleted": True, "prepayment": summary}
                if act == "update":
                    if not prepayment_id:
                        raise ValueError("prepayment_id is required to update.")
                    updates: dict[str, Any] = {}
                    if prepayment_type is not None:
                        updates["type"] = PrepaymentType(prepayment_type.upper())
                    if amount is not None:
                        updates["amount"] = amount
                    if effective_date is not None:
                        updates["effective_date"] = date.fromisoformat(effective_date)
                    if label is not None:
                        updates["note"] = label
                    return serialize_value(
                        api_update_prepayment(
                            account_id=account_id,
                            prepayment_id=prepayment_id,
                            prep_in=LoanPrepaymentUpdate(**updates),
                            actor=principal.actor,
                            db=db,
                        ),
                        schema=LoanPrepaymentResponse,
                    )
                if not prepayment_type or amount is None or not effective_date:
                    raise ValueError("Creating a prepayment requires prepayment_type, amount, and effective_date.")
                payload = LoanPrepaymentCreate(
                    type=PrepaymentType(prepayment_type.upper()),
                    amount=amount,
                    effective_date=date.fromisoformat(effective_date),
                    note=label,
                )
                return serialize_value(
                    api_create_prepayment(
                        account_id=account_id,
                        prep_in=payload,
                        actor=principal.actor,
                        db=db,
                    ),
                    schema=LoanPrepaymentResponse,
                )

        return run_mcp_tool(work)

    @mcp.tool(
        name="manage_loan_term",
        description=(
            "Manage the rate/payment terms of a mortgage or other term loan. action: list, renewal_draft, "
            "create, update, or delete. To record a renewal, call renewal_draft first, show the draft to the "
            "user (the rate and other figures are carried over from the current term and must be confirmed), "
            "then create. create needs balance_as_of_date, balance_as_of, interest_rate (percent), term_months, "
            "and either payment or amortization_months. update changes only the fields you pass and needs "
            "term_id, as does delete. update_account_balance=true also resets the account balance to the "
            "term's balance checkpoint (current term only). delete only previews the term until called with "
            "confirm=true: show the user first. list, renewal_draft and previews are read-only; the rest "
            "require mcp:write."
        ),
        annotations=ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=False, openWorldHint=False),
    )
    def manage_loan_term(
        account_id: str,
        action: Literal["list", "renewal_draft", "create", "update", "delete"],
        term_id: str | None = None,
        start_date: str | None = None,
        balance_as_of_date: str | None = None,
        balance_as_of: float | None = None,
        next_payment_date: str | None = None,
        interest_rate: float | None = None,
        compounding: str | None = None,
        payment_frequency: str | None = None,
        payment: float | None = None,
        escrow: float | None = None,
        term_months: int | None = None,
        amortization_months: int | None = None,
        update_account_balance: bool | None = None,
        confirm: bool = False,
    ) -> dict[str, Any]:
        def work():
            reads_only = action in ("list", "renewal_draft") or (action == "delete" and not confirm)
            with mcp_db_session(write=not reads_only) as (db, principal):
                if action == "list":
                    terms = api_list_terms(account_id=account_id, db=db)
                    return {"terms": serialize_value(terms, schema=LoanTermResponse)}
                if action == "renewal_draft":
                    return {"renewal_draft": serialize_value(api_get_renewal_draft(account_id=account_id, db=db))}
                if action in ("update", "delete") and not term_id:
                    raise ValueError(f"term_id is required to {action}.")
                if action == "delete" and not confirm:
                    term = next((t for t in api_list_terms(account_id=account_id, db=db) if t.id == term_id), None)
                    if term is None:
                        raise ValueError("Loan term not found")
                    return {"deleted": False, "preview": serialize_value(term, schema=LoanTermResponse)}
                if action == "delete":
                    api_delete_term(account_id=account_id, term_id=term_id, actor=principal.actor, db=db)
                    return {"deleted": True, "term_id": term_id}

                fields: dict[str, Any] = {
                    k: v
                    for k, v in {
                        "start_date": date.fromisoformat(start_date) if start_date else None,
                        "balance_as_of_date": date.fromisoformat(balance_as_of_date) if balance_as_of_date else None,
                        "balance_as_of": balance_as_of,
                        "next_payment_date": date.fromisoformat(next_payment_date) if next_payment_date else None,
                        "interest_rate": interest_rate,
                        "compounding": LoanCompounding(compounding.upper()) if compounding else None,
                        "payment_frequency": PaymentFrequency(payment_frequency.upper()) if payment_frequency else None,
                        "payment": payment,
                        "escrow": escrow,
                        "term_months": term_months,
                        "amortization_months": amortization_months,
                        "update_account_balance": update_account_balance,
                    }.items()
                    if v is not None
                }
                if action == "update":
                    if update_account_balance:
                        api_list_terms(account_id=account_id, db=db)  # 404/422 unless a visible term loan
                        current = db.query(Account).filter(Account.id == account_id).one().current_term
                        if current is None or current.id != term_id:
                            raise ValueError(
                                "update_account_balance only works on the loan's current term. Nothing was changed."
                            )
                    term = api_update_term(
                        account_id=account_id,
                        term_id=term_id,
                        term_in=LoanTermUpdate(**fields),
                        actor=principal.actor,
                        db=db,
                    )
                else:
                    term = api_create_term(
                        account_id=account_id,
                        term_in=LoanTermCreate(**fields),
                        actor=principal.actor,
                        db=db,
                    )
                return serialize_value(term, schema=LoanTermResponse)

        return run_mcp_tool(work)

    @mcp.tool(
        name="manage_asset_value",
        description=(
            "Record what a home, vehicle or other asset (REAL_ESTATE, VEHICLE_ASSET, OTHER_ASSET) was worth over "
            "time, such as the price paid or an appraisal, so net worth history includes it. action: list, set, or "
            "delete. set needs as_of_date and value and replaces that day's value; the latest value is the "
            "account's balance. delete needs valuation_id and only previews until called with confirm=true: show "
            "the user first. list and previews are read-only; the rest require mcp:write."
        ),
        annotations=ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=False, openWorldHint=False),
    )
    def manage_asset_value(
        account_id: str,
        action: Literal["list", "set", "delete"],
        as_of_date: str | None = None,
        value: float | None = None,
        note: str | None = None,
        valuation_id: str | None = None,
        confirm: bool = False,
    ) -> dict[str, Any]:
        def work():
            writes = action == "set" or (action == "delete" and confirm)
            with mcp_db_session(write=writes) as (db, principal):
                if action == "list":
                    return {"values": serialize_value(api_list_valuations(account_id=account_id, db=db))}
                if action == "set":
                    if as_of_date is None or value is None:
                        raise ValueError("set needs as_of_date and value.")
                    return serialize_value(
                        api_set_valuation(
                            account_id=account_id,
                            valuation_in=AccountValuationIn(
                                as_of_date=date.fromisoformat(as_of_date), value=value, note=note
                            ),
                            actor=principal.actor,
                            db=db,
                        )
                    )
                if not valuation_id:
                    raise ValueError("valuation_id is required to delete.")
                if not confirm:
                    values = api_list_valuations(account_id=account_id, db=db)
                    entry = next((v for v in values if v.id == valuation_id), None)
                    if entry is None:
                        raise ValueError("Value not found")
                    return {"deleted": False, "preview": serialize_value(entry)}
                api_delete_valuation(
                    account_id=account_id, valuation_id=valuation_id, actor=principal.actor, db=db
                )
                return {"deleted": True, "valuation_id": valuation_id}

        return run_mcp_tool(work)
