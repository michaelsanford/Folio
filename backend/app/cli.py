"""Deploy-time database tasks.

    uv run python -m app.cli migrate [--app-role-arn ARN]
    uv run python -m app.cli export <dir outside the repo>/folio-backup.zip [--no-receipts]
    uv run python -m app.cli import <dir outside the repo>/folio-backup.zip

Brings the schema to head, seeds the default categories and rules, and, on the
serverless database, makes sure the app's own database role exists, may read
and write every table, and is mapped to the Lambda's IAM role. deploy.ps1 runs
it from the deployer's machine before `sam deploy` (after it on a first deploy,
when the database does not exist yet), signed in as the database admin; the app
itself never changes the schema on AWS. Running it again is harmless, and a run
that stopped half way continues from where it stopped.

Locally the same command migrates and seeds the DATABASE_URL database.

``export`` writes a ``.zip`` holding every table, as a portable, compressed
SQLite file, and the receipt files (services/archive/backup_zip.py);
``--no-receipts`` leaves the files out. A path ending in ``.db.zst`` gets the
database file alone (the teardown backup). ``import`` loads either into an
empty, migrated database (run ``migrate`` first, then import before anything
else writes to it). ``--receipts`` also copies the files out to
``<folder>/<household>/<year>/<id>``, or back from there under the same keys.
Against the serverless database, set S3_BUCKET_NAME to the stack's bucket when
receipts are involved.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
import logging
import os
import re
import sys
from typing import Any

from alembic import command
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import settings

logger = logging.getLogger("folio.cli")

_ROLE_RE = re.compile(r"[a-z_][a-z0-9_]{0,62}")
_ARN_RE = re.compile(r"arn:aws[a-z-]*:iam::[0-9]{12}:role/[A-Za-z0-9_+=,.@/-]{1,512}")


def _admin_engine():
    if not settings.is_dsql:
        from app.core.database import build_engine

        return build_engine(settings.DATABASE_URL)
    from app.core.database import dsql_engine

    return dsql_engine(os.getenv("DSQL_MIGRATION_USER", "admin"), "folio-migrate", pool_size=1, max_overflow=0)


_ALLOWED_PRIVILEGES = frozenset({"SELECT", "SELECT, INSERT, UPDATE, DELETE"})


def ensure_app_role(
    engine,
    role: str,
    iam_role_arn: str | None,
    *,
    privileges: str = "SELECT, INSERT, UPDATE, DELETE",
) -> None:
    """Create the database login role, grant it row access, and map it to IAM."""
    if not _ROLE_RE.fullmatch(role):
        raise ValueError(f"Invalid database role name: {role!r}")
    if iam_role_arn and not _ARN_RE.fullmatch(iam_role_arn):
        raise ValueError(f"Invalid IAM role ARN: {iam_role_arn!r}")
    if privileges not in _ALLOWED_PRIVILEGES:
        raise ValueError(f"Invalid privileges: {privileges!r}")

    # Each statement in its own transaction: the serverless database allows one
    # DDL statement per transaction.
    from app.core.dsql_ddl import run_alone

    with engine.connect() as conn:
        conn = conn.execution_options(isolation_level="AUTOCOMMIT")

        def run(sql: str) -> None:
            run_alone(conn, lambda: conn.execute(text(sql)))

        exists = conn.execute(text("SELECT 1 FROM pg_roles WHERE rolname = :r"), {"r": role}).first()
        if not exists:
            run(f"CREATE ROLE {role} WITH LOGIN")
            logger.info("Created database role %s", role)
        # Every role may use the public schema already (it is a system entity
        # there and cannot be granted on); grant row access table by table.
        tables = conn.execute(
            text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")
        ).scalars().all()
        for table in tables:
            if not _ROLE_RE.fullmatch(table):
                continue
            run(f'GRANT {privileges} ON public."{table}" TO {role}')
        if iam_role_arn:
            mapped = conn.execute(
                text("SELECT 1 FROM sys.iam_pg_role_mappings WHERE pg_role_name = :r AND arn = :a"),
                {"r": role, "a": iam_role_arn},
            ).first()
            if not mapped:
                run(f"AWS IAM GRANT {role} TO '{iam_role_arn}'")
                logger.info("Mapped database role %s to %s", role, iam_role_arn)


def ensure_reader_role(engine, role: str, iam_role_arn: str | None) -> None:
    """Create a read-only database login role, grant SELECT, and map it to IAM."""
    ensure_app_role(engine, role, iam_role_arn, privileges="SELECT")


def seed(engine, attempts: int = 5) -> None:
    """Seed default categories and rules, retrying a conflict (idempotent).

    After schema changes a pooled connection's catalog can be stale (OC001);
    a retry on a fresh connection picks up the new catalog.
    """
    from app.core.db_retry import is_write_conflict
    from app.main import seed_defaults_with
    from sqlalchemy.exc import DBAPIError

    for attempt in range(1, attempts + 1):
        engine.dispose()
        try:
            with Session(engine) as db:
                seed_defaults_with(db)
            return
        except DBAPIError as exc:
            if not is_write_conflict(exc) or attempt == attempts:
                raise
            logger.info("Seeding conflicted (%s); retrying", exc.orig.__class__.__name__)


def migrate(app_role_arn: str | None = None, reader_role_arn: str | None = None) -> None:
    from app.core.migrations import alembic_config

    command.upgrade(alembic_config(), "head")
    engine = _admin_engine()
    try:
        if settings.is_dsql:
            from app.core.dsql_ddl import wait_for_indexes

            # Also catches an index a past release left unbuilt.
            with engine.connect() as conn:
                wait_for_indexes(conn)
            ensure_app_role(engine, settings.DSQL_USER, app_role_arn)
            if reader_role_arn:
                ensure_reader_role(engine, os.getenv("DSQL_READER_USER", "folio_reader"), reader_role_arn)
        seed(engine)
    finally:
        engine.dispose()
    logger.info("Database ready")


_PASSKEY_POOL_COPY_KEYS = (
    "DeletionProtection",
    "LambdaConfig",
    "AutoVerifiedAttributes",
    "VerificationMessageTemplate",
    "SmsAuthenticationMessage",
    "UserAttributeUpdateSettings",
    "MfaConfiguration",
    "DeviceConfiguration",
    "EmailConfiguration",
    "SmsConfiguration",
    # Omit UserPoolTags: Cognito preserves existing tags when omitted and
    # rejects modifying/dropping CloudFormation's aws:cloudformation:* tags.
    "AdminCreateUserConfig",
    "UserPoolAddOns",
    "AccountRecoverySetting",
    "UserPoolTier",
    "KeyConfiguration",
    "IssuerConfiguration",
    "AcrConfiguration",
)
_PASSKEY_LEGACY_VERIFICATION_KEYS = (
    "EmailVerificationMessage",
    "EmailVerificationSubject",
    "SmsVerificationMessage",
)


def _update_pool_policies(idp: Any, user_pool_id: str, pool: dict, policies: dict) -> None:
    """UpdateUserPool with new Policies, keeping every other pool setting."""
    # UpdateUserPool resets omitted attributes to defaults, so copy existing
    # pool settings from DescribeUserPool while normalizing read-only/mutual-exclusions.
    kwargs: dict[str, Any] = {"Policies": policies}
    for key in _PASSKEY_POOL_COPY_KEYS:
        val = pool.get(key)
        if val is not None:
            kwargs[key] = deepcopy(val)

    if "VerificationMessageTemplate" not in kwargs:
        for key in _PASSKEY_LEGACY_VERIFICATION_KEYS:
            val = pool.get(key)
            if val is not None:
                kwargs[key] = deepcopy(val)

    admin_cfg = kwargs.get("AdminCreateUserConfig")
    if (
        isinstance(admin_cfg, dict)
        and (policies.get("PasswordPolicy") or {}).get("TemporaryPasswordValidityDays") is not None
    ):
        admin_cfg.pop("UnusedAccountValidityDays", None)

    addons = kwargs.get("UserPoolAddOns")
    if isinstance(addons, dict):
        cleaned_addons = {k: v for k, v in addons.items() if v != {} and v is not None}
        if cleaned_addons:
            kwargs["UserPoolAddOns"] = cleaned_addons
        else:
            kwargs.pop("UserPoolAddOns", None)

    ua_settings = kwargs.get("UserAttributeUpdateSettings")
    if isinstance(ua_settings, dict) and not ua_settings.get("AttributesRequireVerificationBeforeUpdate"):
        kwargs.pop("UserAttributeUpdateSettings", None)

    if kwargs.get("LambdaConfig") == {}:
        kwargs.pop("LambdaConfig", None)

    idp.update_user_pool(UserPoolId=user_pool_id, **kwargs)


def _cfn_yaml(text: str) -> Any:
    """Parse a CloudFormation YAML template, turning short tags into long form."""
    import yaml

    class Loader(yaml.SafeLoader):
        pass

    def tag(loader: Any, suffix: str, node: Any) -> dict:
        if isinstance(node, yaml.ScalarNode):
            value: Any = loader.construct_scalar(node)
        elif isinstance(node, yaml.SequenceNode):
            value = loader.construct_sequence(node, deep=True)
        else:
            value = loader.construct_mapping(node, deep=True)
        if suffix == "Ref":
            return {"Ref": value}
        if suffix == "GetAtt" and isinstance(value, str):
            value = value.split(".", 1)
        return {f"Fn::{suffix}": value}

    Loader.add_multi_constructor("!", tag)
    return yaml.load(text, Loader=Loader)  # noqa: S506 - SafeLoader subclass


def user_pool_changed(template_path: str, stack_name: str, region: str, client: Any = None) -> bool:
    """Whether deploying template_path would change the stack's FolioUserPool resource.

    Compares the resource as written in the local template with the one in the
    deployed (original, pre-transform) template; formatting and comments do not count.
    """
    import boto3
    from pathlib import Path

    cfn = client or boto3.client("cloudformation", region_name=region)
    body = cfn.get_template(StackName=stack_name, TemplateStage="Original")["TemplateBody"]
    deployed = body if isinstance(body, dict) else _cfn_yaml(body)
    local = _cfn_yaml(Path(template_path).read_text(encoding="utf-8"))

    def pool(template: dict) -> dict:
        # SAM stamps Metadata (SamResourceId) on deployed resources; it is not part of the pool.
        resource = dict((template.get("Resources") or {}).get("FolioUserPool") or {})
        resource.pop("Metadata", None)
        return resource

    return pool(deployed) != pool(local)


def suspend_passkey_sign_in(user_pool_id: str, region: str, client: Any = None) -> str | None:
    """Drop WEB_AUTHN from the first sign-in factors before a stack update.

    CloudFormation cannot express WebAuthn's MULTI_FACTOR_WITH_USER_VERIFICATION,
    so any update or rollback of the pool tries to reset it to SINGLE_FACTOR,
    which Cognito refuses while MFA is required and WEB_AUTHN is a first factor.
    configure_passkeys restores both after the deploy. Returns the pool's
    current WebAuthn relying party id (None if passkeys were never set up).
    """
    import boto3

    idp = client or boto3.client("cognito-idp", region_name=region)
    webauthn = idp.get_user_pool_mfa_config(UserPoolId=user_pool_id).get("WebAuthnConfiguration") or {}
    pool = idp.describe_user_pool(UserPoolId=user_pool_id)["UserPool"]
    policies = deepcopy(pool.get("Policies") or {})
    sign_in = dict(policies.get("SignInPolicy") or {})
    factors = list(sign_in.get("AllowedFirstAuthFactors") or ["PASSWORD"])
    if "WEB_AUTHN" in factors:
        remaining = [f for f in factors if f != "WEB_AUTHN"] or ["PASSWORD"]
        policies["SignInPolicy"] = {**sign_in, "AllowedFirstAuthFactors": remaining}
        _update_pool_policies(idp, user_pool_id, pool, policies)
        logger.info("Passkey sign-in paused on %s for the stack update", user_pool_id)
    return webauthn.get("RelyingPartyId")


def configure_passkeys(
    user_pool_id: str,
    relying_party_id: str,
    region: str,
    client: Any = None,
) -> None:
    """Configure Cognito WebAuthn MFA first, then enable WEB_AUTHN in SignInPolicy."""
    import boto3

    idp = client or boto3.client("cognito-idp", region_name=region)

    # 1. Set WebAuthn MFA config before allowing WEB_AUTHN in SignInPolicy:
    # Cognito rejects WEB_AUTHN as a first auth factor when MfaConfiguration is
    # ON unless FactorConfiguration is already MULTI_FACTOR_WITH_USER_VERIFICATION.
    idp.set_user_pool_mfa_config(
        UserPoolId=user_pool_id,
        MfaConfiguration="ON",
        SoftwareTokenMfaConfiguration={"Enabled": True},
        WebAuthnConfiguration={
            "RelyingPartyId": relying_party_id,
            "UserVerification": "required",
            "FactorConfiguration": "MULTI_FACTOR_WITH_USER_VERIFICATION",
        },
    )

    pool = idp.describe_user_pool(UserPoolId=user_pool_id)["UserPool"]
    policies = deepcopy(pool.get("Policies") or {})
    sign_in = dict(policies.get("SignInPolicy") or {})
    existing_factors = list(sign_in.get("AllowedFirstAuthFactors") or ["PASSWORD"])

    if "WEB_AUTHN" in existing_factors and "PASSWORD" in existing_factors:
        logger.info("Cognito passkeys already enabled on %s (RP ID: %s)", user_pool_id, relying_party_id)
        return

    factors = list(dict.fromkeys([*existing_factors, "PASSWORD", "WEB_AUTHN"]))
    policies["SignInPolicy"] = {**sign_in, "AllowedFirstAuthFactors": factors}

    _update_pool_policies(idp, user_pool_id, pool, policies)
    logger.info("Configured Cognito passkeys on %s (RP ID: %s)", user_pool_id, relying_party_id)


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    parser = argparse.ArgumentParser(prog="python -m app.cli")
    sub = parser.add_subparsers(dest="command", required=True)
    m = sub.add_parser("migrate", help="migrate, grant the app role and seed defaults")
    m.add_argument("--app-role-arn", help="IAM role the app runs as (serverless database only)")
    m.add_argument("--reader-role-arn", help="IAM role for read-only live database validation (serverless database only)")
    p = sub.add_parser("configure-passkeys", help="enable WebAuthn passkeys on a Cognito User Pool")
    p.add_argument("--user-pool-id", required=True)
    p.add_argument("--relying-party-id", required=True)
    p.add_argument("--region", required=True)
    sp = sub.add_parser(
        "suspend-passkey-sign-in",
        help="pause passkeys as a first sign-in factor before a stack update (prints the RP ID)",
    )
    sp.add_argument("--user-pool-id", required=True)
    sp.add_argument("--region", required=True)
    uc = sub.add_parser(
        "user-pool-changed",
        help="exit 10 if deploying the template would change the stack's user pool, 0 if not",
    )
    uc.add_argument("--template", required=True)
    uc.add_argument("--stack-name", required=True)
    uc.add_argument("--region", required=True)
    e = sub.add_parser("export", help="back up every table and receipt to a .zip file")
    e.add_argument("path", help="a .zip, or a .db.zst for the database alone")
    which = e.add_mutually_exclusive_group()
    which.add_argument("--receipts", metavar="FOLDER", help="also copy the receipt files into this folder")
    which.add_argument("--no-receipts", action="store_true", help="leave the receipt files out of the .zip")
    i = sub.add_parser("import", help="load a .zip or .db.zst backup into an empty database")
    i.add_argument("path")
    i.add_argument("--receipts", metavar="FOLDER", help="also put back the receipt files from this folder")
    args = parser.parse_args(argv)
    if args.command == "migrate":
        migrate(args.app_role_arn, args.reader_role_arn)
    elif args.command == "configure-passkeys":
        configure_passkeys(args.user_pool_id, args.relying_party_id, args.region)
    elif args.command == "user-pool-changed":
        if user_pool_changed(args.template, args.stack_name, args.region):
            logger.info("This deploy changes the user pool.")
            return 10
        return 0
    elif args.command == "suspend-passkey-sign-in":
        print(suspend_passkey_sign_in(args.user_pool_id, args.region) or "")
    elif args.command in ("export", "import"):
        from pathlib import Path

        from app.services.archive import backup_zip
        from app.services.archive.export import export_database, import_database
        from app.services.archive.receipt_files import copy_out, put_back

        path = Path(args.path)
        if args.command == "export":
            bare = path.name.lower().endswith(".db.zst")
            zipped_receipts = not bare and not args.no_receipts
        else:
            bare = not backup_zip.is_zip(path)
            if bare and path.suffix.lower() == ".zip":
                parser.error("this isn't a backup .zip")
            zipped_receipts = not bare and backup_zip.has_receipts(path)
        if (args.receipts or zipped_receipts) and settings.is_dsql and not settings.S3_BUCKET_NAME:
            parser.error("set S3_BUCKET_NAME to the stack's bucket to copy receipts")
        engine = _admin_engine()
        try:
            with Session(engine) as db:
                if args.command == "export":
                    if bare:
                        with backup_zip.replacing(path) as part:
                            counts = export_database(db, part)
                        if not args.receipts:
                            logger.info("Receipt files aren't included. Use a .zip path, or add --receipts FOLDER.")
                    else:
                        counts = backup_zip.write_backup(db, path, receipts=not args.no_receipts)
                    if args.receipts:
                        copy_out(db, Path(args.receipts))
                else:
                    if bare:
                        _clear_seeded_defaults(db)
                        counts = import_database(db, path)
                    else:
                        # Checks the database part before the seeded rows are cleared.
                        with backup_zip.open_backup(path) as backup:
                            _clear_seeded_defaults(db)
                            counts = import_database(db, backup.database)
                            backup.restore_receipts(db)
                    if args.receipts:
                        put_back(db, Path(args.receipts))
        finally:
            engine.dispose()
        total = sum(counts.values())
        logger.info("%s %d rows (%s)", "Exported" if args.command == "export" else "Imported", total,
                    ", ".join(f"{k} {v}" for k, v in counts.items() if v))
    return 0


def _clear_seeded_defaults(db: Session) -> None:
    """A fresh install seeds categories and rules; the export brings its own."""
    from app.models.category import Category
    from app.models.household_unit import Household
    from app.models.rule import CategorizationRule
    from app.models.transaction import Transaction

    if db.query(Transaction.id).first() is not None:
        raise RuntimeError("This database already has transactions; import only into a fresh install.")
    db.query(CategorizationRule).delete(synchronize_session=False)
    db.commit()
    db.query(Category).delete(synchronize_session=False)
    db.commit()
    db.query(Household).delete(synchronize_session=False)
    db.commit()


if __name__ == "__main__":
    sys.exit(main())
