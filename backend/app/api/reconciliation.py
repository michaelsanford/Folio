"""Reconciling an account with a statement (services/ledger/reconcile)."""
from datetime import date

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.schemas.reconciliation import ReconcileInput, ReconcileSheet, ReconcileSummary
from app.services.ledger import reconcile

router = APIRouter(prefix="/accounts/{account_id}/reconciliation", tags=["Reconciliation"])


@router.get("", response_model=ReconcileSheet)
def get_sheet(account_id: str, statement_date: date, since: date | None = None, db: Session = Depends(get_db)):
    return reconcile.sheet(db, account_id, statement_date, since)


@router.post("", response_model=ReconcileSummary)
def finish(account_id: str, data: ReconcileInput, db: Session = Depends(get_db)):
    return reconcile.finish(db, account_id, data)
