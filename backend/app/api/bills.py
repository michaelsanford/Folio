"""Bills: recurring charges found in the history or entered by hand."""
from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.schemas.bill import BillCreate, BillDecision, BillResponse, BillsResponse, BillUpdate
from app.services.bills import service

router = APIRouter(prefix="/bills", tags=["Bills"])


@router.get("", response_model=BillsResponse)
def list_bills(db: Session = Depends(get_db)):
    return service.list_bills(db)


@router.post("", response_model=BillResponse, status_code=status.HTTP_201_CREATED)
def create_bill(bill_in: BillCreate, db: Session = Depends(get_db)):
    return service.create_bill(db, bill_in)


@router.post("/decisions", response_model=BillResponse)
def decide_bill(decision: BillDecision, db: Session = Depends(get_db)):
    """Confirm or dismiss a bill found in the history."""
    return service.decide_bill(db, decision)


@router.put("/{bill_id}", response_model=BillResponse)
def update_bill(bill_id: str, changes: BillUpdate, db: Session = Depends(get_db)):
    return service.update_bill(db, bill_id, changes)


@router.delete("/{bill_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_bill(bill_id: str, db: Session = Depends(get_db)):
    service.delete_bill(db, bill_id)
    return None
