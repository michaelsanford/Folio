"""Tests for deploy-time database CLI helpers."""
from __future__ import annotations

from contextlib import contextmanager
from unittest.mock import MagicMock

import pytest

from app.cli import ensure_app_role, ensure_reader_role


def _mock_engine(
    *,
    role_exists: bool = False,
    tables: list[str] | None = None,
    iam_mapped: bool = False,
) -> tuple[MagicMock, list[tuple[str, dict | None]]]:
    executed: list[tuple[str, dict | None]] = []

    class _Scalars:
        def __init__(self, values: list[str]):
            self._values = values

        def all(self) -> list[str]:
            return self._values

    class _Result:
        def __init__(self, first_val=None, scalar_list=None):
            self._first = first_val
            self._scalars = scalar_list or []

        def first(self):
            return self._first

        def scalars(self) -> _Scalars:
            return _Scalars(self._scalars)

    def _execute(stmt, params=None):
        sql = str(stmt)
        executed.append((sql, params))
        if "FROM pg_roles" in sql:
            return _Result(first_val=(1,) if role_exists else None)
        if "FROM pg_tables" in sql:
            return _Result(scalar_list=tables if tables is not None else ["accounts", "bad;table"])
        if "FROM sys.iam_pg_role_mappings" in sql:
            return _Result(first_val=(1,) if iam_mapped else None)
        return _Result()

    conn = MagicMock()
    conn.execution_options.return_value = conn
    conn.execute.side_effect = _execute

    @contextmanager
    def _connect():
        yield conn

    engine = MagicMock()
    engine.connect.side_effect = _connect
    return engine, executed


def test_ensure_app_role_creates_grants_and_maps_iam() -> None:
    engine, executed = _mock_engine(role_exists=False, tables=["accounts", "bad;table"], iam_mapped=False)
    arn = "arn:aws:iam::123456789012:role/folio-lambda-role"

    ensure_app_role(engine, "folio_app", arn)

    sqls = [sql for sql, _ in executed]
    assert "CREATE ROLE folio_app WITH LOGIN" in sqls
    assert 'GRANT SELECT, INSERT, UPDATE, DELETE ON public."accounts" TO folio_app' in sqls
    assert not any("bad;table" in sql for sql in sqls)
    assert f"AWS IAM GRANT folio_app TO '{arn}'" in sqls


def test_ensure_app_role_is_idempotent_when_already_configured() -> None:
    engine, executed = _mock_engine(role_exists=True, tables=["accounts"], iam_mapped=True)
    arn = "arn:aws:iam::123456789012:role/folio-lambda-role"

    ensure_app_role(engine, "folio_app", arn)

    sqls = [sql for sql, _ in executed]
    assert not any(sql.startswith("CREATE ROLE") for sql in sqls)
    assert not any(sql.startswith("AWS IAM GRANT") for sql in sqls)
    assert 'GRANT SELECT, INSERT, UPDATE, DELETE ON public."accounts" TO folio_app' in sqls


@pytest.mark.parametrize(
    "bad_role",
    [
        "",
        "FolioApp",
        "folio_app\n",
        "folio; DROP TABLE users",
        "1starts_with_digit",
        "a" * 64,
    ],
)
def test_ensure_app_role_rejects_invalid_role_names(bad_role: str) -> None:
    engine, _ = _mock_engine()

    with pytest.raises(ValueError, match="Invalid database role name"):
        ensure_app_role(engine, bad_role, None)

    engine.connect.assert_not_called()


@pytest.mark.parametrize(
    "bad_arn",
    [
        "not-an-arn",
        "arn:aws:iam::123456789012:role/x' OR '1'='1",
        "arn:aws:iam::123456789012:role/foo\n",
        "arn:aws:iam::١٢٣٤٥٦٧٨٩٠١٢:role/foo",
        "arn:aws:iam::123456789012:role/café",
        "arn:aws:iam::123456789012:user/not-a-role",
    ],
)
def test_ensure_app_role_rejects_invalid_iam_arns(bad_arn: str) -> None:
    engine, _ = _mock_engine()

    with pytest.raises(ValueError, match="Invalid IAM role ARN"):
        ensure_app_role(engine, "folio_app", bad_arn)

    engine.connect.assert_not_called()


def test_ensure_reader_role_grants_select_only_and_maps_iam() -> None:
    engine, executed = _mock_engine(role_exists=False, tables=["accounts", "transactions"], iam_mapped=False)
    arn = "arn:aws:iam::123456789012:role/folio-restore-validator-role"

    ensure_reader_role(engine, "folio_reader", arn)

    sqls = [sql for sql, _ in executed]
    assert "CREATE ROLE folio_reader WITH LOGIN" in sqls
    assert 'GRANT SELECT ON public."accounts" TO folio_reader' in sqls
    assert 'GRANT SELECT ON public."transactions" TO folio_reader' in sqls
    assert not any("INSERT" in sql or "UPDATE" in sql or "DELETE" in sql for sql in sqls)
    assert f"AWS IAM GRANT folio_reader TO '{arn}'" in sqls


def test_ensure_app_role_rejects_invalid_privileges() -> None:
    engine, _ = _mock_engine()

    with pytest.raises(ValueError, match="Invalid privileges"):
        ensure_app_role(engine, "folio_reader", None, privileges="ALL PRIVILEGES")

    engine.connect.assert_not_called()
