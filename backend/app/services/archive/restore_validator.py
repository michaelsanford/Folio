"""Weekly Aurora DSQL restore validator invoked by Step Functions via LWA.

Runs inside the existing Folio ARM64 container image using AWS Lambda Web
Adapter's pass-through endpoint (``POST /events``) and readiness check
(``GET /health``). Every Step Functions action is a small JSON payload:

- ``start``: find the newest COMPLETED DSQL recovery point in ``FOLIO_BACKUP_VAULT``
  and start an AWS Backup restore job into a temporary cluster.
- ``status``: poll ``describe_restore_job``, tag the new cluster with
  ``purpose=restore-test``, and verify it reaches ``ACTIVE``.
- ``validate``: connect to the restored cluster as ``admin``, check schema and
  row invariants, compare counts against the live cluster using the read-only
  ``folio_reader`` role, spot-check S3 receipts via ``HeadObject``, and publish
  CloudWatch metrics.
- ``cleanup``: unconditionally delete the temporary cluster (refusing unless
  tagged ``purpose=restore-test`` and distinct from ``LIVE_CLUSTER_ID``).
- ``fail``: emit ``RestoreTestFailed=1`` to CloudWatch.

Logs contain only counts, schema revision, timing, and error summaries — never
payees, amounts, notes, or filenames.
"""
from __future__ import annotations

import json
import logging
import os
from collections.abc import Callable
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from sqlalchemy import text

from app.core.log_safety import safe

logger = logging.getLogger("folio.restore_validator")

CORE_TABLES = (
    "households",
    "accounts",
    "categories",
    "transactions",
    "transaction_splits",
    "categorization_rules",
    "receipts",
)

LIVE_COMPARE_TABLES = ("accounts", "categories", "transactions")

ALLOWED_DSQL_RESTORE_METADATA_KEYS = frozenset(
    {
        "aws:backup:request-id",
        "witnessregion",
        "usemultiregionorchestration",
        "regionalconfig",
    }
)


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _cluster_id_from_arn(arn: str | None) -> str | None:
    if not arn or "cluster/" not in arn:
        return None
    return arn.rsplit("cluster/", 1)[-1].split("/", 1)[0] or None


def _env(name: str, default: str = "") -> str:
    return os.getenv(name, default).strip()


def _is_not_found(exc: Exception) -> bool:
    response = getattr(exc, "response", None)
    if isinstance(response, dict):
        code = str((response.get("Error") or {}).get("Code", ""))
        return code in ("ResourceNotFoundException", "NotFound", "404")
    return False


def _default_dsql_engine(host: str, user: str, region: str):
    import certifi
    from aurora_dsql_sqlalchemy import create_dsql_engine

    return create_dsql_engine(
        host=host,
        user=user,
        application_name="folio-restore-validator",
        sslrootcert=certifi.where(),
        connect_args={"region": region},
        pool_size=1,
        max_overflow=0,
        hide_parameters=True,
    )


def _put_metrics(
    cw_client: Any,
    namespace: str,
    metrics: list[tuple[str, float, str]],
) -> None:
    if not namespace or not metrics:
        return
    cw_client.put_metric_data(
        Namespace=namespace,
        MetricData=[
            {"MetricName": name, "Value": float(value), "Unit": unit}
            for name, value, unit in metrics
        ],
    )


def _list_dsql_recovery_points(backup_client: Any, vault_name: str) -> list[dict[str, Any]]:
    points: list[dict[str, Any]] = []
    kwargs: dict[str, Any] = {"BackupVaultName": vault_name}
    while True:
        resp = backup_client.list_recovery_points_by_backup_vault(**kwargs)
        for rp in resp.get("RecoveryPoints") or []:
            if rp.get("ResourceType") == "DSQL" and rp.get("Status") == "COMPLETED":
                points.append(rp)
        next_token = resp.get("NextToken")
        if not next_token:
            break
        kwargs["NextToken"] = next_token
    return points


def _handle_start(
    *,
    backup_client: Any,
    vault_name: str,
    backup_role_arn: str,
    max_age_hours: int,
    now: datetime,
) -> dict[str, Any]:
    points = _list_dsql_recovery_points(backup_client, vault_name)
    if not points:
        return {"ok": False, "error": f"No COMPLETED DSQL recovery points found in {vault_name}"}

    def _created(rp: dict[str, Any]) -> datetime:
        dt = rp["CreationDate"]
        if isinstance(dt, str):
            dt = datetime.fromisoformat(dt.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt

    latest = max(points, key=_created)
    created_at = _created(latest)
    age_hours = (now - created_at).total_seconds() / 3600.0
    if age_hours > max_age_hours:
        return {
            "ok": False,
            "error": f"Latest recovery point is {age_hours:.1f}h old (max {max_age_hours}h)",
        }

    rp_arn = latest["RecoveryPointArn"]
    meta_resp = backup_client.get_recovery_point_restore_metadata(
        BackupVaultName=vault_name,
        RecoveryPointArn=rp_arn,
    )
    raw_metadata = dict(meta_resp.get("RestoreMetadata") or {})
    metadata = {
        k: v for k, v in raw_metadata.items() if k.lower() in ALLOWED_DSQL_RESTORE_METADATA_KEYS
    }
    job = backup_client.start_restore_job(
        RecoveryPointArn=rp_arn,
        IamRoleArn=backup_role_arn,
        ResourceType="DSQL",
        Metadata=metadata,
    )
    return {
        "ok": True,
        "restore_job_id": job["RestoreJobId"],
        "recovery_point_arn": rp_arn,
        "backup_created_at": created_at.isoformat(),
        "started_at": now.isoformat(),
        "backup_size_bytes": int(latest.get("BackupSizeInBytes") or 0),
        "tagged": False,
    }


def _handle_status(
    event: dict[str, Any],
    *,
    backup_client: Any,
    dsql_client: Any,
    live_cluster_id: str,
    env_name: str,
    region: str,
) -> dict[str, Any]:
    job_id = event["restore_job_id"]
    resp = backup_client.describe_restore_job(RestoreJobId=job_id)
    job_status = str(resp.get("Status") or "")
    created_arn = resp.get("CreatedResourceArn")
    cluster_id = _cluster_id_from_arn(created_arn) or event.get("cluster_id")
    tagged = bool(event.get("tagged"))

    if cluster_id and cluster_id == live_cluster_id:
        raise RuntimeError(f"Refusing to operate on live cluster {live_cluster_id}")

    if created_arn and cluster_id and not tagged:
        dsql_client.tag_resource(
            resourceArn=created_arn,
            tags={
                "app": "folio",
                "env": env_name,
                "purpose": "restore-test",
                "Name": f"folio-{env_name}-restore-test",
            },
        )
        tagged = True

    if job_status in ("FAILED", "ABORTED"):
        return {
            "ok": False,
            "state": "FAILED",
            "cluster_id": cluster_id,
            "cluster_arn": created_arn,
            "tagged": tagged,
            "error": resp.get("StatusMessage") or f"Restore job ended with {job_status}",
        }

    if job_status == "COMPLETED" and cluster_id:
        cluster = dsql_client.get_cluster(identifier=cluster_id)
        if cluster.get("status") == "ACTIVE":
            endpoint = cluster.get("endpoint") or f"{cluster_id}.dsql.{region}.on.aws"
            return {
                "ok": True,
                "state": "READY",
                "cluster_id": cluster_id,
                "cluster_arn": created_arn or cluster.get("arn"),
                "restored_endpoint": endpoint,
                "tagged": tagged,
            }

    return {
        "ok": True,
        "state": "PENDING",
        "cluster_id": cluster_id,
        "cluster_arn": created_arn,
        "tagged": tagged,
        "job_status": job_status,
    }


def _collect_counts(engine: Any, tables: tuple[str, ...]) -> dict[str, int]:
    counts: dict[str, int] = {}
    with engine.connect() as conn:
        for table in tables:
            val = conn.execute(text(f'SELECT COUNT(*) FROM "{table}"')).scalar()  # noqa: S608
            counts[table] = int(val or 0)
    return counts


def _handle_validate(
    event: dict[str, Any],
    *,
    s3_client: Any,
    cw_client: Any,
    engine_factory: Callable[[str, str, str], Any],
    region: str,
    env_name: str,
    live_endpoint: str,
    reader_user: str,
    bucket_name: str,
    spotcheck_count: int,
    max_drift_ratio: float,
    now: datetime,
) -> dict[str, Any]:
    restored_endpoint = event["restored_endpoint"]
    cluster_id = event.get("cluster_id")
    namespace = f"Folio/{env_name}" if env_name else ""

    restored_engine = engine_factory(restored_endpoint, "admin", region)
    try:
        with restored_engine.connect() as conn:
            alembic_version = conn.execute(text("SELECT version_num FROM alembic_version")).scalar()
            if not alembic_version:
                return {"ok": False, "cluster_id": cluster_id, "error": "alembic_version is empty"}

            orphan_splits = int(
                conn.execute(
                    text(
                        "SELECT COUNT(*) FROM transaction_splits s "
                        "LEFT JOIN transactions t ON t.id = s.transaction_id "
                        "WHERE t.id IS NULL"
                    )
                ).scalar()
                or 0
            )
            if orphan_splits > 0:
                return {
                    "ok": False,
                    "cluster_id": cluster_id,
                    "error": f"Found {orphan_splits} orphaned transaction_splits rows",
                }

        restored_counts = _collect_counts(restored_engine, CORE_TABLES)
        if restored_counts.get("categories", 0) <= 0:
            return {"ok": False, "cluster_id": cluster_id, "error": "categories table is empty"}

        receipts_checked = 0
        if bucket_name and spotcheck_count > 0 and restored_counts.get("receipts", 0) > 0:
            with restored_engine.connect() as conn:
                rows = conn.execute(
                    text(
                        "SELECT id, storage_key, size_bytes FROM receipts "
                        "ORDER BY id DESC LIMIT :limit"
                    ),
                    {"limit": spotcheck_count},
                ).all()
            for row in rows:
                storage_key = row[1]
                expected_size = row[2]
                head = s3_client.head_object(Bucket=bucket_name, Key=storage_key)
                actual_size = head.get("ContentLength")
                if expected_size is not None and actual_size is not None and int(actual_size) != int(expected_size):
                    return {
                        "ok": False,
                        "cluster_id": cluster_id,
                        "error": f"Receipt object size mismatch ({actual_size} != {expected_size})",
                    }
                receipts_checked += 1
    finally:
        restored_engine.dispose()

    live_counts: dict[str, int] | None = None
    if live_endpoint:
        live_engine = engine_factory(live_endpoint, reader_user, region)
        try:
            live_counts = _collect_counts(live_engine, LIVE_COMPARE_TABLES)
        finally:
            live_engine.dispose()

        if live_counts.get("accounts", 0) > 0 and restored_counts.get("accounts", 0) <= 0:
            return {
                "ok": False,
                "cluster_id": cluster_id,
                "error": "Live database has accounts, but restored database has 0",
            }
        live_txns = live_counts.get("transactions", 0)
        restored_txns = restored_counts.get("transactions", 0)
        if live_txns >= 10:
            min_expected = int(live_txns * (1.0 - max_drift_ratio))
            if restored_txns < min_expected:
                return {
                    "ok": False,
                    "cluster_id": cluster_id,
                    "error": (
                        f"Restored transactions count ({restored_txns}) is below minimum "
                        f"expected ({min_expected}) vs live ({live_txns})"
                    ),
                }

    started_raw = event.get("started_at")
    duration_seconds = 0.0
    if started_raw:
        started_at = datetime.fromisoformat(str(started_raw).replace("Z", "+00:00"))
        if started_at.tzinfo is None:
            started_at = started_at.replace(tzinfo=timezone.utc)
        duration_seconds = max(0.0, (now - started_at).total_seconds())

    _put_metrics(
        cw_client,
        namespace,
        [
            ("RestoreTestSuccess", 1.0, "Count"),
            ("RestoreTestDurationSeconds", duration_seconds, "Seconds"),
            ("RestoreTestRowCount", float(restored_counts.get("transactions", 0)), "Count"),
            ("RestoreTestReceiptsChecked", float(receipts_checked), "Count"),
        ],
    )

    summary = {
        "event": "restore_test_passed",
        "cluster_id": safe(cluster_id, limit=64),
        "alembic_version": safe(alembic_version, limit=64),
        "restored_counts": restored_counts,
        "live_counts": live_counts,
        "receipts_checked": receipts_checked,
        "duration_seconds": round(duration_seconds, 1),
    }
    logger.info("%s", safe(json.dumps(summary), limit=2000))
    return {"ok": True, **summary}


def _handle_cleanup(
    event: dict[str, Any],
    *,
    dsql_client: Any,
    live_cluster_id: str,
    region: str,
) -> dict[str, Any]:
    cluster_id = event.get("cluster_id") or _cluster_id_from_arn(event.get("cluster_arn"))
    if not cluster_id:
        return {"ok": True, "deleted": False, "reason": "no_cluster_id"}

    if cluster_id == live_cluster_id:
        raise RuntimeError(f"Refusing to delete live cluster {live_cluster_id}")

    cluster_arn = event.get("cluster_arn")
    if not cluster_arn:
        try:
            cluster_arn = dsql_client.get_cluster(identifier=cluster_id).get("arn")
        except Exception as exc:
            if _is_not_found(exc):
                return {"ok": True, "deleted": False, "reason": "not_found", "cluster_id": cluster_id}
            raise

    tags = (dsql_client.list_tags_for_resource(resourceArn=cluster_arn) or {}).get("tags") or {}
    if tags.get("purpose") != "restore-test":
        raise RuntimeError(
            f"Refusing to delete cluster {cluster_id}: missing tag purpose=restore-test"
        )

    try:
        dsql_client.update_cluster(identifier=cluster_id, deletionProtectionEnabled=False)
    except Exception as exc:
        if not _is_not_found(exc):
            raise
    try:
        dsql_client.delete_cluster(identifier=cluster_id)
    except Exception as exc:
        if not _is_not_found(exc):
            raise

    logger.info(
        "%s",
        safe(
            json.dumps(
                {
                    "event": "restore_test_cleanup",
                    "cluster_id": safe(cluster_id, limit=64),
                    "deleted": True,
                }
            ),
            limit=500,
        ),
    )
    return {"ok": True, "deleted": True, "cluster_id": cluster_id}


def _handle_fail(event: dict[str, Any], *, cw_client: Any, env_name: str) -> dict[str, Any]:
    error = str(event.get("error") or "unknown")
    namespace = f"Folio/{env_name}" if env_name else ""
    _put_metrics(cw_client, namespace, [("RestoreTestFailed", 1.0, "Count")])
    logger.error(
        "%s",
        safe(
            json.dumps({"event": "restore_test_failed", "error": safe(error, limit=500)}),
            limit=1000,
        ),
    )
    return {"ok": False, "recorded_failure": True, "error": error}


def handle_event(
    event: dict[str, Any],
    *,
    backup_client: Any = None,
    dsql_client: Any = None,
    s3_client: Any = None,
    cw_client: Any = None,
    engine_factory: Callable[[str, str, str], Any] = _default_dsql_engine,
    now_fn: Callable[[], datetime] = _utcnow,
) -> dict[str, Any]:
    """Dispatch a single Step Functions action payload."""
    action = str(event.get("action") or "").strip().lower()
    region = _env("AWS_REGION", "ca-central-1")
    env_name = _env("FOLIO_ENV", "qa")
    vault_name = _env("FOLIO_BACKUP_VAULT")
    backup_role_arn = _env("FOLIO_BACKUP_ROLE_ARN")
    live_cluster_id = _env("LIVE_CLUSTER_ID")
    live_endpoint = _env("LIVE_DSQL_ENDPOINT")
    reader_user = _env("DSQL_READER_USER", "folio_reader")
    bucket_name = _env("S3_BUCKET_NAME")
    max_age_hours = int(_env("MAX_BACKUP_AGE_HOURS", "36"))
    spotcheck_count = int(_env("RECEIPT_SPOTCHECK_COUNT", "5"))
    max_drift_ratio = float(_env("MAX_COUNT_DRIFT_RATIO", "0.50"))
    now = now_fn()

    def _boto(service: str):
        import boto3

        return boto3.client(service, region_name=region)

    if action == "start":
        return _handle_start(
            backup_client=backup_client or _boto("backup"),
            vault_name=vault_name,
            backup_role_arn=backup_role_arn,
            max_age_hours=max_age_hours,
            now=now,
        )
    if action == "status":
        return _handle_status(
            event,
            backup_client=backup_client or _boto("backup"),
            dsql_client=dsql_client or _boto("dsql"),
            live_cluster_id=live_cluster_id,
            env_name=env_name,
            region=region,
        )
    if action == "validate":
        return _handle_validate(
            event,
            s3_client=s3_client or _boto("s3"),
            cw_client=cw_client or _boto("cloudwatch"),
            engine_factory=engine_factory,
            region=region,
            env_name=env_name,
            live_endpoint=live_endpoint,
            reader_user=reader_user,
            bucket_name=bucket_name,
            spotcheck_count=spotcheck_count,
            max_drift_ratio=max_drift_ratio,
            now=now,
        )
    if action == "cleanup":
        return _handle_cleanup(
            event,
            dsql_client=dsql_client or _boto("dsql"),
            live_cluster_id=live_cluster_id,
            region=region,
        )
    if action == "fail":
        return _handle_fail(event, cw_client=cw_client or _boto("cloudwatch"), env_name=env_name)
    raise ValueError(f"Unsupported action: {action!r}")


class _Handler(BaseHTTPRequestHandler):
    """Minimal HTTP server for AWS Lambda Web Adapter pass-through events."""

    def _send_json(self, status: int, body: dict[str, Any]) -> None:
        raw = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/health":
            self._send_json(200, {"ok": True})
            return
        self._send_json(404, {"error": "not_found"})

    def do_POST(self) -> None:  # noqa: N802
        if self.path != "/events":
            self._send_json(404, {"error": "not_found"})
            return
        length = int(self.headers.get("Content-Length") or "0")
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            payload = json.loads(raw.decode("utf-8"))
            result = handle_event(payload)
        except Exception as exc:
            logger.exception("Restore validator unhandled error")
            self._send_json(200, {"ok": False, "error": str(exc)})
            return
        self._send_json(200, result)

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    port = int(os.getenv("AWS_LWA_PORT", os.getenv("PORT", "8000")))
    server = ThreadingHTTPServer(("127.0.0.1", port), _Handler)
    logger.info("Restore validator listening on 127.0.0.1:%d", port)
    server.serve_forever()


if __name__ == "__main__":
    main()
