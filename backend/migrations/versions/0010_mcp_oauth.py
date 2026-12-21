"""OAuth 2.1 clients, authorization codes, and MCP tokens.

Revision ID: 0010
Revises: 0009

- ``oauth_clients``: Dynamic Client Registration (RFC 7591) and cached CIMD clients.
- ``oauth_auth_codes``: single-use PKCE S256 authorization codes (hashed).
- ``mcp_tokens``: hashed OAuth access/refresh tokens and revocable PATs.

One DDL statement per operation (Aurora DSQL safe; indexes build asynchronously).
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0010"
down_revision: Union[str, Sequence[str], None] = "0009"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Read by Alembic, not by this module.
__all__ = ["revision", "down_revision", "branch_labels", "depends_on", "upgrade", "downgrade"]


def upgrade() -> None:
    op.create_table(
        "oauth_clients",
        sa.Column("client_id", sa.String(length=512), nullable=False),
        sa.Column("client_name", sa.String(length=200), nullable=False),
        sa.Column("redirect_uris", sa.JSON(), nullable=False),
        sa.Column("token_endpoint_auth_method", sa.String(length=32), nullable=False),
        sa.Column("client_secret_hash", sa.String(length=64), nullable=True),
        sa.Column("is_cimd", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("last_used_at", sa.DateTime(), nullable=True),
        sa.PrimaryKeyConstraint("client_id"),
    )
    op.create_table(
        "oauth_auth_codes",
        sa.Column("code_hash", sa.String(length=64), nullable=False),
        sa.Column("client_id", sa.String(length=512), nullable=False),
        sa.Column("user_key", sa.String(length=128), nullable=False),
        sa.Column("redirect_uri", sa.String(length=1024), nullable=False),
        sa.Column("scopes", sa.String(length=255), nullable=False),
        sa.Column("code_challenge", sa.String(length=128), nullable=False),
        sa.Column("code_challenge_method", sa.String(length=16), nullable=False),
        sa.Column("resource", sa.String(length=512), nullable=True),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
        sa.Column("consumed_at", sa.DateTime(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("code_hash"),
    )
    op.create_index(
        op.f("ix_oauth_auth_codes_client_id"), "oauth_auth_codes", ["client_id"], unique=False
    )
    op.create_table(
        "mcp_tokens",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("token_prefix", sa.String(length=16), nullable=False),
        sa.Column("token_kind", sa.String(length=16), nullable=False),
        sa.Column("family_id", sa.String(length=36), nullable=True),
        sa.Column("user_key", sa.String(length=128), nullable=False),
        sa.Column("client_id", sa.String(length=512), nullable=True),
        sa.Column("label", sa.String(length=120), nullable=False),
        sa.Column("scopes", sa.String(length=255), nullable=False),
        sa.Column("resource", sa.String(length=512), nullable=True),
        sa.Column("expires_at", sa.DateTime(), nullable=True),
        sa.Column("last_used_at", sa.DateTime(), nullable=True),
        sa.Column("revoked_at", sa.DateTime(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_mcp_tokens_token_hash"), "mcp_tokens", ["token_hash"], unique=True
    )
    op.create_index(
        op.f("ix_mcp_tokens_family_id"), "mcp_tokens", ["family_id"], unique=False
    )
    op.create_index(
        op.f("ix_mcp_tokens_user_key"), "mcp_tokens", ["user_key"], unique=False
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_mcp_tokens_user_key"), table_name="mcp_tokens")
    op.drop_index(op.f("ix_mcp_tokens_family_id"), table_name="mcp_tokens")
    op.drop_index(op.f("ix_mcp_tokens_token_hash"), table_name="mcp_tokens")
    op.drop_table("mcp_tokens")
    op.drop_index(op.f("ix_oauth_auth_codes_client_id"), table_name="oauth_auth_codes")
    op.drop_table("oauth_auth_codes")
    op.drop_table("oauth_clients")
