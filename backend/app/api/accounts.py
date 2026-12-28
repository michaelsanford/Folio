from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload
from app.core.actor import Actor, authorize
from app.core import receipt_store
from app.core.batching import delete_in_batches, update_in_batches
from app.services import receipts
from app.core import clock
from app.core.database import get_db
from app.core.money import to_cents
from app.core.period_lock import PeriodClosedError, TransferPartnerClosedError, locked_before
from app.core.visibility import is_restricted, totals_scope, unrestricted
from app.models.household import HouseholdMember
from app.models.goal import Goal
from app.models.investment import Holding, InvestmentActivity, Lot
from app.models.account_valuation import AccountValuation
from app.models.receipt import Receipt
from app.models.reconciliation import Reconciliation
from app.models.recurring_item import RecurringItem
from app.models.snapshot import AccountBalanceSnapshot
from app.models.statement_file import StatementFile
from app.models.tag import TransactionTag
from app.models.transaction import Transaction, TransactionSplit
from app.models.account import (
    LIABILITY_TYPES,
    TERM_LOAN_TYPES,
    VALUED_BY_HAND_TYPES,
    Account,
    AccountType,
    AccountVisibility,
    LoanCompounding,
    PaymentFrequency,
)
from app.models.loan_term import LoanPrepayment, LoanTerm
from app.schemas.account import AccountClose, AccountCreate, AccountUpdate, AccountResponse
from app.services.ledger.closing import close_account, reopen_account
from app.services.ledger.transactions import anchor_account_balance, recalculate_account_balances
from app.schemas.loans import (
    AmortizationScheduleResponse,
    LoanPrepaymentCreate,
    LoanPrepaymentResponse,
    LoanPrepaymentUpdate,
    LoanRenewalDraft,
    LoanPaymentEstimate,
    LoanSplitSuggestion,
    LoanTermCreate,
    LoanTermResponse,
    LoanTermUpdate,
)
from app.schemas.valuation import AccountValuationIn, AccountValuationResponse
from app.services.ledger.valuations import NewerValueError, list_valuations, prepare_new_value, set_valuation
from app.services.loans.amortization import (
    build_renewal_draft,
    estimate_payment,
    generate_amortization_schedule,
    suggest_loan_split,
)

router = APIRouter(prefix="/accounts", tags=["Accounts"])


def _sync_account_from_current_term(account: Account) -> None:
    """Mirror the active term's key fields onto the Account row for summary queries."""
    term = account.current_term
    if term is None:
        return
    account.interest_rate = term.interest_rate
    if term.compounding is not None:
        account.compounding = term.compounding
    account.payment_frequency = term.payment_frequency or PaymentFrequency.MONTHLY
    account.loan_term_months = term.amortization_months or term.term_months
    account.monthly_payment_cents = term.payment_cents
    if account.type == AccountType.MORTGAGE and term.escrow_cents is not None:
        account.escrow_payment_cents = term.escrow_cents


def _require_term_loan(db: Session, account_id: str, *, load_prepayments: bool = False) -> Account:
    opts = [selectinload(Account.terms)]
    if load_prepayments:
        opts.append(selectinload(Account.prepayments))
    account = db.query(Account).options(*opts).filter(Account.id == account_id).first()
    if not account:
        raise HTTPException(status_code=404, detail="Account not found")
    if account.type not in TERM_LOAN_TYPES:
        raise HTTPException(status_code=400, detail="Terms and prepayments are only available for term loan accounts")
    return account


def default_owners(db: Session, actor: Actor) -> list[HouseholdMember]:
    """Who owns a new account nobody named owners for: you, or everyone if your sign-in isn't a member yet."""
    if actor.member_id:
        me = db.query(HouseholdMember).filter(HouseholdMember.id == actor.member_id).first()
        if me is not None:
            return [me]
    return db.query(HouseholdMember).order_by(HouseholdMember.name.asc()).all()


def _redacted(account: Account) -> AccountResponse:
    """Someone else's "totals only" account: enough for household totals, no more."""
    names = account.owner_names
    label = f"{names[0]}’s account" if len(names) == 1 else "A household member’s account"
    return AccountResponse(
        id=account.id,
        name=label,
        type=account.type,
        currency=account.currency,
        current_balance=account.current_balance,
        is_active=account.is_active,
        owner_member_ids=account.owner_member_ids,
        owner_names=names,
        visibility=AccountVisibility.TOTALS,
        redacted=True,
        created_at=account.created_at,
        updated_at=account.updated_at,
    )


@router.get("", response_model=list[AccountResponse])
def list_accounts(
    is_active: bool | None = None,
    account_type: AccountType | None = None,
    owner_member_id: str | None = None,
    db: Session = Depends(get_db),
):
    """Accounts the signed-in person can see, plus others' "totals only"
    accounts in redacted form (so net worth adds up). Private accounts of
    others are never listed."""

    def query():
        q = db.query(Account).options(selectinload(Account.owners), selectinload(Account.terms))
        if is_active is not None:
            q = q.filter(Account.is_active == is_active)
        if account_type is not None:
            q = q.filter(Account.type == account_type)
        if owner_member_id is not None:
            q = q.filter(Account.owners.any(HouseholdMember.id == owner_member_id))
        return q.order_by(Account.name.asc())

    visible = query().all()
    result: list = list(visible)
    if is_restricted():
        seen = {a.id for a in visible}
        with totals_scope():
            result.extend(_redacted(a) for a in query().all() if a.id not in seen)
    return result


def _check_ownership(
    db: Session,
    actor: Actor,
    account: Account | None,
    owner_ids: list[str] | None,
    visibility: AccountVisibility | None,
) -> tuple[list[HouseholdMember] | None, AccountVisibility | None]:
    """Validate a change of owners and/or visibility; returns what to apply.

    - Only an account's owners may change its visibility, or the owners of an
      account that is not visible to the household.
    - "Totals only" and "Private" need the person making the change among the
      owners, so nobody hides an account from themselves, or a child's account
      (no sign-in) from everybody.
    The single passphrase owner has nobody to hide anything from: any change goes.
    """
    members = None
    if owner_ids is not None:
        wanted = list(dict.fromkeys(i for i in owner_ids if i))
        members = db.query(HouseholdMember).filter(HouseholdMember.id.in_(wanted)).all() if wanted else []
        if len(members) != len(wanted):
            raise HTTPException(status_code=404, detail="Household member not found")
        # Every account has an owner, once there is anyone to own it.
        if not members and db.query(HouseholdMember.id).first() is not None:
            raise HTTPException(
                status_code=422,
                detail={"code": "owners_required", "message": "Choose at least one owner."},
            )
    if actor.local:
        return members, visibility

    current_owner_ids = set(account.owner_member_ids) if account is not None else set()
    current_visibility = account.effective_visibility if account is not None else AccountVisibility.HOUSEHOLD
    caller_owns = actor.member_id is not None and actor.member_id in current_owner_ids
    changes_visibility = visibility is not None and visibility != current_visibility
    changes_owners = members is not None and {m.id for m in members} != current_owner_ids

    if account is not None and current_owner_ids and not caller_owns:
        # Taking ownership of someone else's account is the first step of hiding
        # it from them, so a non-owner may not change owners at any visibility.
        if changes_visibility or changes_owners:
            raise HTTPException(
                status_code=403,
                detail={"code": "not_account_owner", "message": "Only the account’s owners can change who sees it."},
            )

    final_visibility = visibility or current_visibility
    final_owner_ids = {m.id for m in members} if members is not None else current_owner_ids
    if final_visibility != AccountVisibility.HOUSEHOLD and (
        actor.member_id is None or actor.member_id not in final_owner_ids
    ):
        raise HTTPException(
            status_code=400,
            detail={
                "code": "owner_required",
                "message": "Add yourself (or another person who signs in) as an owner first.",
            },
        )
    return members, visibility


@router.post("", response_model=AccountResponse, status_code=status.HTTP_201_CREATED)
def create_account(
    account_in: AccountCreate,
    actor: Actor = Depends(authorize),
    db: Session = Depends(get_db),
):
    data = account_in.model_dump(exclude={"owner_member_ids", "visibility", "current_term", "balance_as_of_date"})
    # A Canadian fixed-rate mortgage compounds semi-annually; default new mortgage
    # accounts accordingly unless the caller said otherwise.
    if data.get("type") == AccountType.MORTGAGE and "compounding" not in account_in.model_fields_set:
        data["compounding"] = LoanCompounding.SEMI_ANNUAL
    owner_ids = account_in.owner_member_ids
    if owner_ids is None:
        owner_ids = [m.id for m in default_owners(db, actor)]
    members, visibility = _check_ownership(db, actor, None, owner_ids, account_in.visibility)
    # One created closed is opened, then closed like any other, so the same rules apply.
    closed = not data.pop("is_active", True)
    if data.get("type") != AccountType.CREDIT_CARD:
        data["payment_due_day"] = None
    account = Account(**data, is_active=True)
    account.owners = members or []
    account.visibility = None if visibility in (None, AccountVisibility.HOUSEHOLD) else visibility.value
    db.add(account)

    if account_in.current_term is not None and account.type in TERM_LOAN_TYPES:
        ct = account_in.current_term
        term = LoanTerm(
            start_date=ct.start_date or ct.balance_as_of_date,
            balance_as_of_date=ct.balance_as_of_date,
            balance_as_of=ct.balance_as_of,
            next_payment_date=ct.next_payment_date,
            interest_rate=ct.interest_rate,
            compounding=ct.compounding or account.compounding,
            payment_frequency=ct.payment_frequency,
            payment=ct.payment,
            escrow=ct.escrow,
            term_months=ct.term_months,
            amortization_months=ct.amortization_months,
        )
        account.terms.append(term)
        if ("current_balance" not in account_in.model_fields_set or account.current_balance_cents == 0) and ct.balance_as_of > 0:
            # The term's checkpoint is the balance.
            anchor_account_balance(account, term.balance_as_of_cents, term.balance_as_of_date)
        elif account.current_balance_cents:
            anchor_account_balance(
                account, account.current_balance_cents, account_in.balance_as_of_date or ct.balance_as_of_date
            )
        _sync_account_from_current_term(account)
    elif account.current_balance_cents:
        # The balance entered survives the transactions imported later.
        anchor_account_balance(account, account.current_balance_cents, account_in.balance_as_of_date)

    if account.balance_anchor_date is not None:
        db.flush()
        recalculate_account_balances(db, [account.id], commit=False)
    if closed:
        close_account(db, account)
    db.commit()
    db.refresh(account)
    return account


# Declared before the /{account_id} routes so "loans" is never read as an account id.
@router.get("/loans/payment-estimate", response_model=LoanPaymentEstimate)
def get_loan_payment_estimate(
    principal: float = Query(..., ge=0, le=1_000_000_000, description="Balance to amortize"),
    interest_rate: float = Query(..., ge=0, le=100, description="Nominal annual rate, in percent"),
    compounding: LoanCompounding = Query(LoanCompounding.MONTHLY),
    payment_frequency: PaymentFrequency = Query(PaymentFrequency.MONTHLY),
    amortization_months: int | None = Query(None, ge=1, le=1200),
):
    """The regular payment and first period's interest for a loan as it is typed,
    computed by the same arithmetic as the amortization schedule."""
    return estimate_payment(principal, interest_rate, compounding, payment_frequency, amortization_months)


@router.get("/{account_id}", response_model=AccountResponse)
def get_account(account_id: str, db: Session = Depends(get_db)):
    account = (
        db.query(Account)
        .options(selectinload(Account.owners), selectinload(Account.terms))
        .filter(Account.id == account_id)
        .first()
    )
    if not account:
        raise HTTPException(status_code=404, detail="Account not found")
    return account


@router.put("/{account_id}", response_model=AccountResponse)
def update_account(
    account_id: str,
    account_in: AccountUpdate,
    actor: Actor = Depends(authorize),
    db: Session = Depends(get_db),
):
    account = (
        db.query(Account)
        .options(selectinload(Account.owners), selectinload(Account.terms))
        .filter(Account.id == account_id)
        .first()
    )
    if not account:
        raise HTTPException(status_code=404, detail="Account not found")

    update_data = account_in.model_dump(exclude_unset=True, exclude={"current_term"})
    new_balance = update_data.pop("current_balance", None)
    balance_as_of = update_data.pop("balance_as_of_date", None)
    owner_ids = update_data.pop("owner_member_ids", None)
    visibility = update_data.pop("visibility", None)
    is_active = update_data.pop("is_active", None)
    members, visibility = _check_ownership(db, actor, account, owner_ids, visibility)
    # Reopened before the other changes, closed after them.
    if is_active:
        reopen_account(db, account)
    closed = not account.is_active
    was_liability = account.type in LIABILITY_TYPES
    if members is not None:
        account.owners = members
    if visibility is not None:
        account.visibility = None if visibility == AccountVisibility.HOUSEHOLD else visibility.value
    for field, value in update_data.items():
        setattr(account, field, value)
    if account.type != AccountType.CREDIT_CARD:
        account.payment_due_day = None

    reanchor = False
    if (account.type in LIABILITY_TYPES) != was_liability:
        reanchor = _keep_balance_across_sign_change(db, account)
    if account_in.current_term is not None and account.type in TERM_LOAN_TYPES:
        ct = account_in.current_term
        term = account.current_term
        if term is None:
            term = LoanTerm(
                start_date=ct.start_date or ct.balance_as_of_date,
                balance_as_of_date=ct.balance_as_of_date,
                balance_as_of=ct.balance_as_of,
                next_payment_date=ct.next_payment_date,
                interest_rate=ct.interest_rate,
                compounding=ct.compounding or account.compounding,
                payment_frequency=ct.payment_frequency,
                payment=ct.payment,
                escrow=ct.escrow,
                term_months=ct.term_months,
                amortization_months=ct.amortization_months,
            )
            account.terms.append(term)
            term_changed = True
        else:
            term.start_date = ct.start_date or ct.balance_as_of_date
            term.balance_as_of_date = ct.balance_as_of_date
            term.balance_as_of = ct.balance_as_of
            term.next_payment_date = ct.next_payment_date
            term.interest_rate = ct.interest_rate
            term.compounding = ct.compounding or account.compounding
            term.payment_frequency = ct.payment_frequency
            term.payment = ct.payment
            term.escrow = ct.escrow
            term.term_months = ct.term_months
            term.amortization_months = ct.amortization_months
            term_changed = db.is_modified(term)
        _sync_account_from_current_term(account)
        # A closed loan's unchanged term, sent back with a rename, must not put its balance back.
        if term.balance_as_of_cents > 0 and (term_changed or not closed):
            # A term loan's balance is its current term's checkpoint.
            anchor_account_balance(account, term.balance_as_of_cents, term.balance_as_of_date)
            reanchor = True
    if not reanchor and new_balance is not None and (
        to_cents(new_balance) != account.current_balance_cents or (balance_as_of is not None and not closed)
    ):
        # A new balance, or the same one for another day: it holds from then on.
        try:
            prepare_new_value(db, account, balance_as_of or clock.today())
        except NewerValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        anchor_account_balance(account, to_cents(new_balance), balance_as_of)
        reanchor = True

    if reanchor:
        db.flush()
        recalculate_account_balances(db, [account.id], commit=False)
    if is_active is False:
        close_account(db, account)
    db.commit()
    db.refresh(account)
    return account


def _editable_account(db: Session, account_id: str) -> Account:
    account = (
        db.query(Account)
        .options(selectinload(Account.owners), selectinload(Account.terms))
        .filter(Account.id == account_id)
        .first()
    )
    if not account:
        raise HTTPException(status_code=404, detail="Account not found")
    return account


@router.post("/{account_id}/close", response_model=AccountResponse)
def close(account_id: str, payload: AccountClose | None = None, db: Session = Depends(get_db)):
    """Close an empty account: it leaves lists and today's totals, and keeps its history."""
    account = _editable_account(db, account_id)
    close_account(db, account, payload.closed_on if payload else None)
    db.commit()
    db.refresh(account)
    return account


@router.post("/{account_id}/reopen", response_model=AccountResponse)
def reopen(account_id: str, db: Session = Depends(get_db)):
    account = _editable_account(db, account_id)
    reopen_account(db, account)
    db.commit()
    db.refresh(account)
    return account


def _keep_balance_across_sign_change(db: Session, account: Account) -> bool:
    """An account moved between something owned and something owed: the balance
    the person entered keeps its value ("2,000" is then 2,000 owed), so the
    anchor, stored in ledger sign, flips. True when the balance needs
    recalculating."""
    if account.balance_anchor_date is not None:
        account.balance_anchor_cents = -(account.balance_anchor_cents or 0)
        return True
    with unrestricted():
        has_transactions = db.query(Transaction.id).filter(Transaction.account_id == account.id).first() is not None
    if not has_transactions and account.current_balance_cents:
        anchor_account_balance(account, account.current_balance_cents)
    return True


@router.delete("/{account_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_account(account_id: str, db: Session = Depends(get_db)):
    account = db.query(Account).filter(Account.id == account_id).first()
    if not account:
        raise HTTPException(status_code=404, detail="Account not found")

    delete_account_history(db, account)
    db.delete(account)
    db.commit()
    return None


def delete_account_history(db: Session, account: Account) -> None:
    """Remove everything that belongs to an account, in bounded transactions.

    An account can hold tens of thousands of transactions, more than one
    database transaction may change, so its history goes in batches before
    the account row itself. Links from other rows (the other half of a
    transfer, statement files, goals) are cleared rather than relying on the
    database's ON DELETE actions. Transactions in a closed year block the
    delete, as editing them would.

    The caller already found the account, so it may delete it; the history
    is removed unrestricted, because the other half of a transfer can sit in
    an account the caller cannot see.
    """
    with unrestricted():
        _delete_account_rows(db, account)


def _delete_account_rows(db: Session, account: Account) -> None:
    boundary = locked_before(db)
    if boundary is not None:
        locked = db.scalar(
            select(Transaction.transaction_date)
            .where(Transaction.account_id == account.id, Transaction.transaction_date < boundary)
            .order_by(Transaction.transaction_date.desc())
            .limit(1)
        )
        if locked is not None:
            raise PeriodClosedError(locked.year)
        own = select(Transaction.id).where(Transaction.account_id == account.id).scalar_subquery()
        partner = db.scalar(
            select(func.max(Transaction.transaction_date)).where(
                Transaction.transfer_transaction_id.in_(own), Transaction.transaction_date < boundary
            )
        )
        if partner is not None:
            raise TransferPartnerClosedError(partner.year)

    account_id = account.id
    own_txns = select(Transaction.id).where(Transaction.account_id == account_id).scalar_subquery()
    update_in_batches(
        db,
        Transaction,
        {"transfer_transaction_id": None},
        Transaction.transfer_transaction_id.in_(own_txns),
    )
    delete_in_batches(db, TransactionSplit, TransactionSplit.transaction_id.in_(own_txns))
    delete_in_batches(db, TransactionTag, TransactionTag.transaction_id.in_(own_txns))
    files = receipts.storage_keys(db, Receipt.transaction_id.in_(own_txns))
    delete_in_batches(db, Receipt, Receipt.transaction_id.in_(own_txns))
    receipt_store.discard(files)
    delete_in_batches(db, Transaction, Transaction.account_id == account_id)
    delete_in_batches(db, AccountBalanceSnapshot, AccountBalanceSnapshot.account_id == account_id)
    delete_in_batches(db, AccountValuation, AccountValuation.account_id == account_id)
    own_holdings = select(Holding.id).where(Holding.account_id == account_id).scalar_subquery()
    delete_in_batches(db, Lot, Lot.holding_id.in_(own_holdings))
    delete_in_batches(db, Holding, Holding.account_id == account_id)
    delete_in_batches(db, InvestmentActivity, InvestmentActivity.account_id == account_id)
    delete_in_batches(db, LoanPrepayment, LoanPrepayment.account_id == account_id)
    delete_in_batches(db, LoanTerm, LoanTerm.account_id == account_id)
    delete_in_batches(db, RecurringItem, RecurringItem.account_id == account_id)
    delete_in_batches(db, Reconciliation, Reconciliation.account_id == account_id)
    db.query(StatementFile).filter(StatementFile.account_id == account_id).update(
        {StatementFile.account_id: None}, synchronize_session=False
    )
    db.query(Goal).filter(Goal.linked_account_id == account_id).update(
        {Goal.linked_account_id: None}, synchronize_session=False
    )
    # Left uncommitted, so the caller removes the account row (and with it the
    # owner links) in the same commit: a conflict there can't leave a private
    # account with no owner, visible to nobody.
    db.expire(account)


@router.get("/{account_id}/amortization", response_model=AmortizationScheduleResponse)
def get_loan_amortization(account_id: str, db: Session = Depends(get_db)):
    account = (
        db.query(Account)
        .options(selectinload(Account.terms), selectinload(Account.prepayments))
        .filter(Account.id == account_id)
        .first()
    )
    if not account:
        raise HTTPException(status_code=404, detail="Account not found")
    if account.type not in (
        AccountType.MORTGAGE,
        AccountType.VEHICLE_LOAN,
        AccountType.LINE_OF_CREDIT,
        AccountType.STUDENT_LOAN,
        AccountType.PERSONAL_LOAN,
        AccountType.OTHER_LIABILITY,
    ):
        raise HTTPException(status_code=400, detail="Amortization only available for loan/mortgage accounts")

    return generate_amortization_schedule(account)


@router.get("/{account_id}/suggest-split", response_model=LoanSplitSuggestion)
def get_loan_split_suggestion(
    account_id: str,
    payment_amount: float | None = Query(None, description="Optional payment amount override"),
    db: Session = Depends(get_db),
):
    account = (
        db.query(Account)
        .options(selectinload(Account.terms), selectinload(Account.prepayments))
        .filter(Account.id == account_id)
        .first()
    )
    if not account:
        raise HTTPException(status_code=404, detail="Account not found")
    return suggest_loan_split(account, payment_amount)


# ------------------------------------------------------------------ Loan terms


@router.get("/{account_id}/terms", response_model=list[LoanTermResponse])
def list_loan_terms(account_id: str, db: Session = Depends(get_db)):
    account = _require_term_loan(db, account_id)
    return list(account.terms)


@router.get("/{account_id}/terms/renewal-draft", response_model=LoanRenewalDraft)
def get_loan_renewal_draft(account_id: str, db: Session = Depends(get_db)):
    account = _require_term_loan(db, account_id, load_prepayments=True)
    return build_renewal_draft(account)


@router.post("/{account_id}/terms", response_model=LoanTermResponse, status_code=status.HTTP_201_CREATED)
def create_loan_term(
    account_id: str,
    term_in: LoanTermCreate,
    actor: Actor = Depends(authorize),
    db: Session = Depends(get_db),
):
    account = _require_term_loan(db, account_id)
    start_dt = term_in.start_date or term_in.balance_as_of_date
    if account.terms and start_dt <= account.terms[-1].start_date:
        raise HTTPException(
            status_code=422,
            detail="New term start_date must be after the latest existing term's start_date",
        )
    term = LoanTerm(
        account_id=account.id,
        start_date=start_dt,
        balance_as_of_date=term_in.balance_as_of_date,
        balance_as_of=term_in.balance_as_of,
        next_payment_date=term_in.next_payment_date,
        interest_rate=term_in.interest_rate,
        compounding=term_in.compounding or account.compounding,
        payment_frequency=term_in.payment_frequency,
        payment=term_in.payment,
        escrow=term_in.escrow,
        term_months=term_in.term_months,
        amortization_months=term_in.amortization_months,
    )
    account.terms.append(term)
    db.flush()
    if term_in.update_account_balance:
        anchor_account_balance(account, term.balance_as_of_cents, term.balance_as_of_date)
        recalculate_account_balances(db, [account.id], commit=False)
    _sync_account_from_current_term(account)
    db.commit()
    db.refresh(term)
    return term


@router.put("/{account_id}/terms/{term_id}", response_model=LoanTermResponse)
def update_loan_term(
    account_id: str,
    term_id: str,
    term_in: LoanTermUpdate,
    actor: Actor = Depends(authorize),
    db: Session = Depends(get_db),
):
    account = _require_term_loan(db, account_id)
    term = next((t for t in account.terms if t.id == term_id), None)
    if term is None:
        raise HTTPException(status_code=404, detail="Loan term not found")

    data = term_in.model_dump(exclude_unset=True, exclude={"update_account_balance"})
    for field, value in data.items():
        setattr(term, field, value)

    if term.balance_as_of_date < term.start_date:
        raise HTTPException(status_code=422, detail="balance_as_of_date cannot be before start_date")
    if term.balance_as_of_cents > 0 and term.payment_cents is None and term.amortization_months is None:
        raise HTTPException(status_code=422, detail="Provide either payment or amortization_months")

    if term_in.update_account_balance and term.id == account.current_term.id:
        anchor_account_balance(account, term.balance_as_of_cents, term.balance_as_of_date)
        db.flush()
        recalculate_account_balances(db, [account.id], commit=False)
    _sync_account_from_current_term(account)
    db.commit()
    db.refresh(term)
    return term


@router.delete("/{account_id}/terms/{term_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_loan_term(
    account_id: str,
    term_id: str,
    actor: Actor = Depends(authorize),
    db: Session = Depends(get_db),
):
    account = _require_term_loan(db, account_id)
    term = next((t for t in account.terms if t.id == term_id), None)
    if term is None:
        raise HTTPException(status_code=404, detail="Loan term not found")
    account.terms.remove(term)
    db.delete(term)
    db.flush()
    _sync_account_from_current_term(account)
    db.commit()
    return None


# ----------------------------------------------------------- Loan prepayments


@router.get("/{account_id}/prepayments", response_model=list[LoanPrepaymentResponse])
def list_loan_prepayments(account_id: str, db: Session = Depends(get_db)):
    account = _require_term_loan(db, account_id, load_prepayments=True)
    return list(account.prepayments)


@router.post("/{account_id}/prepayments", response_model=LoanPrepaymentResponse, status_code=status.HTTP_201_CREATED)
def create_loan_prepayment(
    account_id: str,
    prep_in: LoanPrepaymentCreate,
    actor: Actor = Depends(authorize),
    db: Session = Depends(get_db),
):
    account = _require_term_loan(db, account_id, load_prepayments=True)
    prep = LoanPrepayment(
        account_id=account.id,
        type=prep_in.type,
        amount=prep_in.amount,
        effective_date=prep_in.effective_date,
        end_date=prep_in.end_date,
        note=prep_in.note,
    )
    db.add(prep)
    db.commit()
    db.refresh(prep)
    return prep


@router.put("/{account_id}/prepayments/{prepayment_id}", response_model=LoanPrepaymentResponse)
def update_loan_prepayment(
    account_id: str,
    prepayment_id: str,
    prep_in: LoanPrepaymentUpdate,
    actor: Actor = Depends(authorize),
    db: Session = Depends(get_db),
):
    account = _require_term_loan(db, account_id, load_prepayments=True)
    prep = next((p for p in account.prepayments if p.id == prepayment_id), None)
    if prep is None:
        raise HTTPException(status_code=404, detail="Prepayment not found")

    data = prep_in.model_dump(exclude_unset=True)
    for field, value in data.items():
        setattr(prep, field, value)

    if prep.type.value == "LUMP_SUM":
        prep.end_date = None
    elif prep.end_date is not None and prep.end_date < prep.effective_date:
        raise HTTPException(status_code=422, detail="end_date cannot be before effective_date")

    db.commit()
    db.refresh(prep)
    return prep


@router.delete("/{account_id}/prepayments/{prepayment_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_loan_prepayment(
    account_id: str,
    prepayment_id: str,
    actor: Actor = Depends(authorize),
    db: Session = Depends(get_db),
):
    account = _require_term_loan(db, account_id, load_prepayments=True)
    prep = next((p for p in account.prepayments if p.id == prepayment_id), None)
    if prep is None:
        raise HTTPException(status_code=404, detail="Prepayment not found")
    db.delete(prep)
    db.commit()
    return None


def _require_valued_asset(db: Session, account_id: str) -> Account:
    account = db.query(Account).filter(Account.id == account_id).first()
    if not account:
        raise HTTPException(status_code=404, detail="Account not found")
    if account.type not in VALUED_BY_HAND_TYPES:
        raise HTTPException(
            status_code=400, detail="Past values are only for homes, vehicles and other assets you value yourself"
        )
    return account


@router.get("/{account_id}/valuations", response_model=list[AccountValuationResponse])
def list_account_valuations(account_id: str, db: Session = Depends(get_db)):
    """What a home, vehicle or other asset was worth over time, the current value included."""
    return list_valuations(db, _require_valued_asset(db, account_id))


@router.put("/{account_id}/valuations", response_model=AccountValuationResponse)
def set_account_valuation(
    account_id: str,
    valuation_in: AccountValuationIn,
    actor: Actor = Depends(authorize),
    db: Session = Depends(get_db),
):
    """Record what an asset was worth on a day. The latest value is the account's balance."""
    account = _require_valued_asset(db, account_id)
    if valuation_in.as_of_date > clock.today():
        raise HTTPException(status_code=422, detail="Choose today or an earlier date.")
    set_valuation(
        db, account, valuation_in.as_of_date, to_cents(valuation_in.value), (valuation_in.note or "").strip() or None
    )
    db.commit()
    return next(v for v in list_valuations(db, account) if v.as_of_date == valuation_in.as_of_date)


@router.delete("/{account_id}/valuations/{valuation_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_account_valuation(
    account_id: str,
    valuation_id: str,
    actor: Actor = Depends(authorize),
    db: Session = Depends(get_db),
):
    account = _require_valued_asset(db, account_id)
    row = (
        db.query(AccountValuation)
        .filter(AccountValuation.id == valuation_id, AccountValuation.account_id == account.id)
        .first()
    )
    if row is None:
        raise HTTPException(status_code=404, detail="Value not found")
    if row.as_of_date == account.balance_anchor_date:
        raise HTTPException(status_code=409, detail="This is the current value. Enter a new one instead.")
    db.delete(row)
    db.commit()
    return None
