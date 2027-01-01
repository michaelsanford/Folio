"""Tests for the weekly Aurora DSQL restore validator."""
from __future__ import annotations

import json
import threading
import urllib.request
from datetime import datetime, timedelta, timezone
from http.server import ThreadingHTTPServer
from unittest.mock import MagicMock

import pytest
from sqlalchemy import create_engine, text

from app.services.archive import restore_validator as rv


def _make_sqlite_db(
    *,
    alembic_version: str | None = "0016",
    accounts: int = 2,
    categories: int = 5,
    transactions: int = 20,
    orphan_split: bool = False,
    receipts: list[tuple[str, str, int]] | None = None,
):
    engine = create_engine("sqlite:///:memory:")
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE alembic_version (version_num TEXT)"))
        if alembic_version:
            conn.execute(text("INSERT INTO alembic_version VALUES (:v)"), {"v": alembic_version})
        for table in ("households", "accounts", "categories", "transactions", "transaction_splits", "categorization_rules", "receipts"):
            if table == "transaction_splits":
                conn.execute(text("CREATE TABLE transaction_splits (id TEXT PRIMARY KEY, transaction_id TEXT)"))
            elif table == "receipts":
                conn.execute(text("CREATE TABLE receipts (id TEXT PRIMARY KEY, storage_key TEXT, size_bytes INTEGER)"))
            else:
                conn.execute(text(f'CREATE TABLE "{table}" (id TEXT PRIMARY KEY)'))
        conn.execute(text("INSERT INTO households VALUES ('h1')"))
        for i in range(accounts):
            conn.execute(text("INSERT INTO accounts VALUES (:id)"), {"id": f"a{i}"})
        for i in range(categories):
            conn.execute(text("INSERT INTO categories VALUES (:id)"), {"id": f"c{i}"})
        for i in range(transactions):
            conn.execute(text("INSERT INTO transactions VALUES (:id)"), {"id": f"t{i}"})
            conn.execute(
                text("INSERT INTO transaction_splits VALUES (:id, :tid)"),
                {"id": f"s{i}", "tid": f"t{i}"},
            )
        if orphan_split:
            conn.execute(text("INSERT INTO transaction_splits VALUES ('s_orphan', 'missing_txn')"))
        for rid, key, size in receipts or []:
            conn.execute(
                text("INSERT INTO receipts VALUES (:id, :k, :s)"),
                {"id": rid, "k": key, "s": size},
            )
    return engine


@pytest.fixture(autouse=True)
def _validator_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AWS_REGION", "ca-central-1")
    monkeypatch.setenv("FOLIO_ENV", "qa")
    monkeypatch.setenv("FOLIO_BACKUP_VAULT", "folio-qa-ca-central-1")
    monkeypatch.setenv("FOLIO_BACKUP_ROLE_ARN", "arn:aws:iam::123456789012:role/backup-role")
    monkeypatch.setenv("LIVE_CLUSTER_ID", "livecluster123")
    monkeypatch.setenv("LIVE_DSQL_ENDPOINT", "livecluster123.dsql.ca-central-1.on.aws")
    monkeypatch.setenv("DSQL_READER_USER", "folio_reader")
    monkeypatch.setenv("S3_BUCKET_NAME", "folio-vault-qa")
    monkeypatch.setenv("MAX_BACKUP_AGE_HOURS", "36")
    monkeypatch.setenv("RECEIPT_SPOTCHECK_COUNT", "5")
    monkeypatch.setenv("MAX_COUNT_DRIFT_RATIO", "0.50")


def test_start_selects_newest_completed_dsql_recovery_point() -> None:
    now = datetime(2026, 12, 31, 13, 0, tzinfo=timezone.utc)
    backup = MagicMock()
    backup.list_recovery_points_by_backup_vault.side_effect = [
        {
            "RecoveryPoints": [
                {
                    "RecoveryPointArn": "arn:rp:old",
                    "ResourceType": "DSQL",
                    "Status": "COMPLETED",
                    "CreationDate": now - timedelta(hours=30),
                    "BackupSizeInBytes": 100,
                },
                {
                    "RecoveryPointArn": "arn:rp:s3",
                    "ResourceType": "S3",
                    "Status": "COMPLETED",
                    "CreationDate": now - timedelta(hours=1),
                },
            ],
            "NextToken": "p2",
        },
        {
            "RecoveryPoints": [
                {
                    "RecoveryPointArn": "arn:rp:newest",
                    "ResourceType": "DSQL",
                    "Status": "COMPLETED",
                    "CreationDate": now - timedelta(hours=5),
                    "BackupSizeInBytes": 12345,
                },
                {
                    "RecoveryPointArn": "arn:rp:failed",
                    "ResourceType": "DSQL",
                    "Status": "FAILED",
                    "CreationDate": now - timedelta(minutes=10),
                },
            ],
        },
    ]
    backup.get_recovery_point_restore_metadata.return_value = {
        "RestoreMetadata": {
            "aws:backup:request-id": "req-1",
            "backup_size_bytes": "12345",
            "cluster_id": "livecluster123",
        }
    }
    backup.start_restore_job.return_value = {"RestoreJobId": "job-1"}

    res = rv.handle_event({"action": "start"}, backup_client=backup, now_fn=lambda: now)

    assert res["ok"] is True
    assert res["restore_job_id"] == "job-1"
    assert res["recovery_point_arn"] == "arn:rp:newest"
    assert res["backup_size_bytes"] == 12345
    assert backup.start_restore_job.call_args.kwargs["Metadata"] == {
        "aws:backup:request-id": "req-1"
    }


def test_start_rejects_stale_or_missing_recovery_points() -> None:
    now = datetime(2026, 12, 31, 13, 0, tzinfo=timezone.utc)
    backup = MagicMock()
    backup.list_recovery_points_by_backup_vault.return_value = {"RecoveryPoints": []}

    assert rv.handle_event({"action": "start"}, backup_client=backup, now_fn=lambda: now)["ok"] is False

    backup.list_recovery_points_by_backup_vault.return_value = {
        "RecoveryPoints": [
            {
                "RecoveryPointArn": "arn:rp:stale",
                "ResourceType": "DSQL",
                "Status": "COMPLETED",
                "CreationDate": now - timedelta(hours=40),
            }
        ]
    }
    res = rv.handle_event({"action": "start"}, backup_client=backup, now_fn=lambda: now)
    assert res["ok"] is False
    assert "40.0h" in res["error"]


def test_status_tags_temp_cluster_and_waits_until_active() -> None:
    temp_arn = "arn:aws:dsql:ca-central-1:123456789012:cluster/temp999"
    backup = MagicMock()
    dsql = MagicMock()

    backup.describe_restore_job.return_value = {
        "Status": "RUNNING",
        "CreatedResourceArn": temp_arn,
    }
    res = rv.handle_event(
        {"action": "status", "restore_job_id": "job-1", "tagged": False},
        backup_client=backup,
        dsql_client=dsql,
    )
    assert res["state"] == "PENDING"
    assert res["tagged"] is True
    dsql.tag_resource.assert_called_once()
    assert dsql.tag_resource.call_args.kwargs["resourceArn"] == temp_arn
    assert dsql.tag_resource.call_args.kwargs["tags"]["purpose"] == "restore-test"

    backup.describe_restore_job.return_value = {
        "Status": "COMPLETED",
        "CreatedResourceArn": temp_arn,
    }
    dsql.get_cluster.return_value = {"status": "CREATING"}
    res2 = rv.handle_event(
        {"action": "status", "restore_job_id": "job-1", "tagged": True},
        backup_client=backup,
        dsql_client=dsql,
    )
    assert res2["state"] == "PENDING"

    dsql.get_cluster.return_value = {"status": "ACTIVE", "endpoint": "temp999.dsql.ca-central-1.on.aws", "arn": temp_arn}
    res3 = rv.handle_event(
        {"action": "status", "restore_job_id": "job-1", "tagged": True},
        backup_client=backup,
        dsql_client=dsql,
    )
    assert res3["state"] == "READY"
    assert res3["restored_endpoint"] == "temp999.dsql.ca-central-1.on.aws"

    backup.describe_restore_job.return_value = {
        "Status": "FAILED",
        "StatusMessage": "boom",
        "CreatedResourceArn": temp_arn,
    }
    res4 = rv.handle_event(
        {"action": "status", "restore_job_id": "job-1", "tagged": True},
        backup_client=backup,
        dsql_client=dsql,
    )
    assert res4["ok"] is False
    assert res4["state"] == "FAILED"


def test_validate_passes_with_live_comparison_and_s3_spotcheck() -> None:
    restored = _make_sqlite_db(receipts=[("r1", "receipts/h1/2026/r1.jpg", 420)])
    live = _make_sqlite_db(transactions=22)
    s3 = MagicMock()
    s3.head_object.return_value = {"ContentLength": 420}
    cw = MagicMock()

    def _factory(host: str, user: str, region: str):
        if host.startswith("temp999"):
            assert user == "admin"
            return restored
        assert user == "folio_reader"
        return live

    now = datetime(2026, 12, 31, 8, 12, tzinfo=timezone.utc)
    res = rv.handle_event(
        {
            "action": "validate",
            "cluster_id": "temp999",
            "restored_endpoint": "temp999.dsql.ca-central-1.on.aws",
            "started_at": (now - timedelta(minutes=10)).isoformat(),
        },
        s3_client=s3,
        cw_client=cw,
        engine_factory=_factory,
        now_fn=lambda: now,
    )
    assert res["ok"] is True
    assert res["alembic_version"] == "0016"
    assert res["receipts_checked"] == 1
    assert res["duration_seconds"] == 600.0
    s3.head_object.assert_called_once_with(Bucket="folio-vault-qa", Key="receipts/h1/2026/r1.jpg")
    cw.put_metric_data.assert_called_once()
    names = {m["MetricName"] for m in cw.put_metric_data.call_args.kwargs["MetricData"]}
    assert {"RestoreTestSuccess", "RestoreTestDurationSeconds", "RestoreTestRowCount", "RestoreTestReceiptsChecked"} == names


def test_validate_catches_bad_schema_orphans_drift_and_receipt_mismatch() -> None:
    cw = MagicMock()
    s3 = MagicMock()
    s3.head_object.return_value = {"ContentLength": 999}

    for kwargs, expected_error in [
        ({"alembic_version": None}, "alembic_version"),
        ({"orphan_split": True}, "orphaned"),
        ({"transactions": 5}, "below minimum"),
        ({"receipts": [("r1", "receipts/h1/2026/r1.jpg", 420)]}, "size mismatch"),
    ]:
        restored = _make_sqlite_db(**kwargs)
        live = _make_sqlite_db(transactions=20)
        res = rv.handle_event(
            {
                "action": "validate",
                "cluster_id": "temp999",
                "restored_endpoint": "temp999.dsql.ca-central-1.on.aws",
            },
            s3_client=s3,
            cw_client=cw,
            engine_factory=lambda host, user, region, r=restored, lv=live: r if host.startswith("temp999") else lv,
        )
        assert res["ok"] is False
        assert expected_error in res["error"]


def test_cleanup_refuses_live_cluster_and_untagged_cluster() -> None:
    dsql = MagicMock()
    with pytest.raises(RuntimeError, match="live cluster"):
        rv.handle_event({"action": "cleanup", "cluster_id": "livecluster123"}, dsql_client=dsql)

    dsql.list_tags_for_resource.return_value = {"tags": {"purpose": "something-else"}}
    with pytest.raises(RuntimeError, match="missing tag purpose=restore-test"):
        rv.handle_event(
            {
                "action": "cleanup",
                "cluster_id": "temp999",
                "cluster_arn": "arn:aws:dsql:ca-central-1:123456789012:cluster/temp999",
            },
            dsql_client=dsql,
        )
    dsql.delete_cluster.assert_not_called()


def test_cleanup_disables_protection_and_deletes_tagged_temp_cluster() -> None:
    dsql = MagicMock()
    dsql.list_tags_for_resource.return_value = {"tags": {"purpose": "restore-test"}}
    res = rv.handle_event(
        {
            "action": "cleanup",
            "cluster_id": "temp999",
            "cluster_arn": "arn:aws:dsql:ca-central-1:123456789012:cluster/temp999",
        },
        dsql_client=dsql,
    )
    assert res == {"ok": True, "deleted": True, "cluster_id": "temp999"}
    dsql.list_tags_for_resource.assert_called_once_with(
        resourceArn="arn:aws:dsql:ca-central-1:123456789012:cluster/temp999"
    )
    dsql.update_cluster.assert_called_once_with(identifier="temp999", deletionProtectionEnabled=False)
    dsql.delete_cluster.assert_called_once_with(identifier="temp999")


def test_fail_emits_failure_metric() -> None:
    cw = MagicMock()
    res = rv.handle_event({"action": "fail", "error": "timeout"}, cw_client=cw)
    assert res["ok"] is False
    cw.put_metric_data.assert_called_once()
    assert cw.put_metric_data.call_args.kwargs["MetricData"][0]["MetricName"] == "RestoreTestFailed"


def test_log_entries_neutralize_newlines(caplog: pytest.LogCaptureFixture) -> None:
    dsql = MagicMock()
    dsql.list_tags_for_resource.return_value = {"tags": {"purpose": "restore-test"}}
    cw = MagicMock()

    with caplog.at_level("INFO", logger="folio.restore_validator"):
        rv.handle_event(
            {
                "action": "cleanup",
                "cluster_id": "temp999\r\nFAKE",
                "cluster_arn": "arn:aws:dsql:ca-central-1:123456789012:cluster/temp999",
            },
            dsql_client=dsql,
        )
        rv.handle_event({"action": "fail", "error": "boom\r\nforged=true"}, cw_client=cw)

    messages = [record.getMessage() for record in caplog.records if record.name == "folio.restore_validator"]
    assert len(messages) == 2
    for message in messages:
        assert "\r" not in message
        assert "\n" not in message


def test_http_server_health_and_events_dispatch() -> None:
    server = ThreadingHTTPServer(("127.0.0.1", 0), rv._Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=2) as resp:  # noqa: S310
            assert resp.status == 200
            assert json.loads(resp.read()) == {"ok": True}

        req = urllib.request.Request(  # noqa: S310
            f"http://127.0.0.1:{port}/events",
            data=json.dumps({"action": "cleanup"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=2) as resp:  # noqa: S310
            assert resp.status == 200
            assert json.loads(resp.read()) == {"ok": True, "deleted": False, "reason": "no_cluster_id"}
    finally:
        server.shutdown()
        server.server_close()
