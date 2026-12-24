"""Failed passphrase sign-ins of the last few minutes, shared by every instance."""
from sqlalchemy import Column, DateTime, String

from app.core.database import Base


class SignInAttempt(Base):
    __tablename__ = "sign_in_attempts"

    # One row per attempt, so attempts made at the same moment never conflict.
    client_key = Column(String(64), primary_key=True)
    id = Column(String(36), primary_key=True)
    attempted_at = Column(DateTime, nullable=False)
