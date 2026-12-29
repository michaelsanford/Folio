"""One-shot maintenance operations for existing installations.

These backfill data that older versions never recorded: balance history (so the
net worth chart has a real series) and transfer pairing (so historical
credit-card payments stop counting as both income and expense).

Production guard: endpoints that overwrite or wipe data in bulk
(seed-demo-data, which can wipe the vault with force=true, and
backfill-snapshots, which overwrites recorded balance history with
reconstructed values) return 403 when FOLIO_ENV is prod/production.
Both also need a household OWNER. detect-transfers stays available: it only links unpaired offsetting
transactions, never deletes or overwrites data, and is the supported way to
repair transfer pairing on an existing vault.
"""
import logging
import tempfile
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import Response
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import clock
from app.core.actor import Actor, require_owner
from app.core.config import settings
from app.core.database import get_db
from app.core.log_safety import safe
from app.core.visibility import unrestricted, visible_account_ids
from app.models.account import Account
from app.models.receipt import Receipt
from app.services.categorization.transfer_matcher import link_offsetting_transfers
from app.services.snapshots.balance_history import backfill_all

logger = logging.getLogger("folio.maintenance")

router = APIRouter(prefix="/maintenance", tags=["Maintenance"])


def _refuse_hidden_accounts(db: Session) -> None:
    visible = visible_account_ids(db)
    with unrestricted():
        existing = set(db.scalars(select(Account.id)))
    if existing - visible:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": "backup_has_hidden_accounts",
                "message": "A backup holds every account, and some accounts aren’t visible to you.",
            },
        )


@router.get("/backup")
def download_backup(actor: Actor = Depends(require_owner), db: Session = Depends(get_db)):
    """The household's records as the command-line export writes them
    (``.db.zst``), without what is private to other people. The receipt files
    are listed by ``/backup/receipts``; the browser adds them."""
    # Loads the migration library, which would slow every cold start.
    from app.services.archive.export import ExportFor, export_database

    _refuse_hidden_accounts(db)
    # The single passphrase owner is the operator: theirs is complete.
    private_to = None if actor.local else ExportFor(user_key=actor.user_key, member_id=actor.member_id)
    with tempfile.TemporaryDirectory(prefix="folio-backup-") as tmp:
        path = Path(tmp) / "folio.db.zst"
        export_database(db, path, private_to)
        size = path.stat().st_size
        if size > settings.MAX_DOWNLOAD_BYTES:
            raise HTTPException(
                status_code=413,
                detail={
                    "code": "backup_too_large",
                    "message": "This backup is too large to download here. "
                    "Use the command-line export described in the README.",
                },
            )
        data = path.read_bytes()
    logger.info("Backup of %d bytes downloaded by %s", size, safe(actor.user_key))
    return Response(
        content=data,
        media_type="application/zstd",
        headers={
            "Content-Disposition": f'attachment; filename="folio-backup-{clock.today().isoformat()}.db.zst"',
            "Cache-Control": "no-store",
        },
    )


class BackupReceipt(BaseModel):
    id: str
    filename: str
    path: str
    sha256: str
    size_bytes: int


@router.get("/backup/receipts", response_model=list[BackupReceipt], dependencies=[Depends(require_owner)])
def list_backup_receipts(response: Response, db: Session = Depends(get_db)):
    """The files that belong beside the database export, which holds every
    receipt row once no account is hidden from the person asking."""
    _refuse_hidden_accounts(db)
    with unrestricted():
        rows = db.execute(
            select(Receipt.id, Receipt.filename, Receipt.storage_key, Receipt.sha256, Receipt.size_bytes)
            .order_by(Receipt.id)
        ).all()
    response.headers["Cache-Control"] = "no-store"
    return [
        BackupReceipt(id=i, filename=name, path=key, sha256=digest, size_bytes=size)
        for i, name, key, digest, size in rows
    ]


def forbid_in_production() -> None:
    """Dependency: refuse destructive bulk operations on a production vault."""
    if settings.is_production:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This maintenance operation is disabled in production.",
        )


class BackfillSnapshotsResponse(BaseModel):
    snapshots_written: int
    months: int


class DetectTransfersResponse(BaseModel):
    pairs_linked: int
    transactions_scanned: int


@router.post(
    "/backfill-snapshots",
    response_model=BackfillSnapshotsResponse,
    dependencies=[Depends(require_owner), Depends(forbid_in_production)],
)
def backfill_snapshots(
    months: int = Query(24, ge=1, le=120, description="How many months of history to reconstruct"),
    db: Session = Depends(get_db),
):
    """Reconstruct month-end balances by replaying transactions from today backwards."""
    written = backfill_all(db, months=months)
    return BackfillSnapshotsResponse(snapshots_written=written, months=months)


@router.post("/detect-transfers", response_model=DetectTransfersResponse)
def detect_transfers(
    window_days: int = Query(3, ge=0, le=14, description="Date tolerance when matching the opposite half"),
    db: Session = Depends(get_db),
):
    """Link offsetting transactions across accounts so they stop reading as cash flow."""
    linked, scanned = link_offsetting_transfers(db, window_days=window_days)
    return DetectTransfersResponse(pairs_linked=linked, transactions_scanned=scanned)

class SeedDemoDataResponse(BaseModel):
    message: str
    accounts_count: int
    transactions_count: int
    categories_count: int
    rules_count: int
    goals_count: int
    household_members_count: int
    snapshots_count: int


@router.post(
    "/seed-demo-data",
    response_model=SeedDemoDataResponse,
    dependencies=[Depends(require_owner), Depends(forbid_in_production)],
)
def seed_demo_data(
    force: bool = Query(False, description="Wipe and recreate demo data even if data exists"),
    db: Session = Depends(get_db),
):
    """Seed comprehensive Canadian demo dataset with household accounts, budgets, goals, and 90-day ledger history."""
    from app.services.seed.demo_seeder import seed_canadian_demo_dataset

    stats = seed_canadian_demo_dataset(db, force=force)
    return SeedDemoDataResponse(**stats)
