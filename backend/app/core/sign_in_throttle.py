"""Passphrase sign-in attempts, counted in the database for all instances.

The passphrase is the only thing between the internet and the household's data
when individual sign-ins are off, so its limit can't be per process like
``rate_limit.login_limiter`` (which stays in front and spares the database once
an instance has seen enough). Same ceiling, same window, same caller key: one
caller's failures never lock out another.

An attempt takes its row *before* the passphrase is checked. Counting only
afterwards would let any number of simultaneous guesses through, each having
read the count before the others were written.

- A refused attempt gives its row back, so hammering doesn't extend the wait.
- A successful one clears the caller's rows.
- Every failure also deletes a batch of expired rows, more than it adds, so the
  table holds little beyond the last window.
"""
from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, select, tuple_
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from app.core.db_retry import is_write_conflict, retry_on_conflict
from app.core.rate_limit import DEFAULT_MAX_ATTEMPTS, DEFAULT_WINDOW_SECONDS
from app.models.sign_in_attempt import SignInAttempt

logger = logging.getLogger("folio.auth")

WINDOW = timedelta(seconds=DEFAULT_WINDOW_SECONDS)
CLEANUP_BATCH = 200


def _utcnow() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def _seconds_until_allowed(db: Session, key: str, limit: int) -> int:
    """0 while fewer than ``limit`` attempts are in the window, else the wait."""
    now = _utcnow()
    # The attempt that has to leave the window before the count drops below the limit.
    blocking = db.scalar(
        select(SignInAttempt.attempted_at)
        .where(SignInAttempt.client_key == key, SignInAttempt.attempted_at > now - WINDOW)
        .order_by(SignInAttempt.attempted_at.desc())
        .offset(limit - 1)
        .limit(1)
    )
    if blocking is None:
        return 0
    return max(1, int((blocking + WINDOW - now).total_seconds()))


def begin_attempt(db: Session, key: str) -> int:
    """Count this attempt. Returns 0 to go ahead, or the seconds to wait."""
    key = key[:64]
    wait = _seconds_until_allowed(db, key, DEFAULT_MAX_ATTEMPTS)
    if wait:
        db.rollback()
        return wait
    attempt_id = str(uuid.uuid4())
    db.add(SignInAttempt(client_key=key, id=attempt_id, attempted_at=_utcnow()))
    db.commit()
    # Read again with the row saved: whoever is over the limit now sees it.
    wait = _seconds_until_allowed(db, key, DEFAULT_MAX_ATTEMPTS + 1)
    if wait:
        db.execute(
            delete(SignInAttempt)
            .where(SignInAttempt.client_key == key, SignInAttempt.id == attempt_id)
            .execution_options(synchronize_session=False)
        )
    db.commit()
    return wait


def clear_attempts(db: Session, key: str) -> None:
    """Forget the caller's failures after a correct passphrase."""

    def clear() -> None:
        db.execute(
            delete(SignInAttempt)
            .where(SignInAttempt.client_key == key[:64])
            .execution_options(synchronize_session=False)
        )
        db.commit()

    try:
        retry_on_conflict(db, clear)
    except DBAPIError as exc:
        if not is_write_conflict(exc):
            raise
        logger.info("Failed sign-ins were left to expire after a write conflict")


def delete_expired_attempts(db: Session) -> None:
    """Best effort: a conflict means another request is deleting the same rows."""
    try:
        expired = db.execute(
            select(SignInAttempt.client_key, SignInAttempt.id)
            .where(SignInAttempt.attempted_at <= _utcnow() - WINDOW)
            .limit(CLEANUP_BATCH)
        ).all()
        if expired:
            db.execute(
                delete(SignInAttempt)
                .where(tuple_(SignInAttempt.client_key, SignInAttempt.id).in_([tuple(r) for r in expired]))
                .execution_options(synchronize_session=False)
            )
        db.commit()
    except DBAPIError as exc:
        db.rollback()
        if not is_write_conflict(exc):
            raise
