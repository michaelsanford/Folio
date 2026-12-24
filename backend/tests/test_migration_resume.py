"""Revisions can be rerun after stopping half way, as they must on the serverless database.

The real serverless dialect runs against local Postgres here, so every
statement commits on its own through the same code as a deploy. Postgres stands
in for what it lacks: ASYNC is removed from CREATE INDEX, and a transaction
that changed rows refuses a schema change.
"""
from contextlib import contextmanager

import pytest
from alembic import command
from alembic.script import ScriptDirectory
from psycopg.errors import SerializationFailure
from sqlalchemy import create_engine, event, text
from sqlalchemy.engine import Engine

from app.core import dsql_alembic, dsql_ddl, migrations
from tests.conftest import TEST_DATABASE_URL, new_scratch_database

REVISIONS = [
    s.revision for s in reversed(list(ScriptDirectory.from_config(migrations.alembic_config()).walk_revisions()))
]
DOWN = dict(zip(REVISIONS, [None, *REVISIONS], strict=False))

# Rows that every data step has something to do with, at revision 0001.
SEED = """
INSERT INTO household_members (id, name, color, avatar_icon, created_at, updated_at) VALUES
  ('m1', 'Sam', '#000', 'user', '2026-01-01', '2026-01-01'),
  ('m2', 'Ari', '#000', 'user', '2026-01-01', '2026-01-01');
INSERT INTO accounts (id, name, type, currency, current_balance_cents, compounding, is_active, owner_member_id,
                      created_at, updated_at) VALUES
  ('own', 'Mine', 'CHECKING', 'CAD', 5000, 'MONTHLY', true, 'm1', '2026-01-01', '2026-01-01'),
  ('joint', 'Joint', 'SAVINGS', 'CAD', 700, 'MONTHLY', true, NULL, '2026-01-01', '2026-01-01'),
  ('card', 'Card', 'CREDIT_CARD', 'CAD', 900, 'MONTHLY', true, 'm2', '2026-01-01', '2026-01-01'),
  ('loan', 'Car', 'VEHICLE_LOAN', 'CAD', 111, 'MONTHLY', true, 'm1', '2026-01-01', '2026-01-01');
INSERT INTO categories (id, parent_id, name, slug, icon, color, type, is_budgeted, is_rollover, sort_order,
                        created_at, updated_at) VALUES
  ('food', NULL, 'Food', 'food', 'utensils', '#F97316', 'EXPENSE', true, false, 0, '2026-01-01', '2026-01-01'),
  ('shop', 'food', 'Groceries', 'groceries', 'bag', '#FB923C', 'EXPENSE', true, false, 0, '2026-01-01', '2026-01-01');
INSERT INTO categorization_rules (id, category_id, priority, pattern_type, pattern, is_active, created_at, updated_at)
VALUES
  ('r1', 'food', 5, 'CONTAINS', 'EXAMPLE SHOP', true, '2026-01-01', '2026-01-01'),
  ('r2', 'shop', 1, 'CONTAINS', 'EXAMPLE SHOP', true, '2026-01-02', '2026-01-02'),
  ('r3', 'shop', 0, 'CONTAINS', 'EXAMPLE SHOP', false, '2026-01-03', '2026-01-03');
INSERT INTO transactions (id, account_id, transaction_date, raw_payee, amount_cents, currency, status,
                          created_at, updated_at) VALUES
  ('t1', 'own', '2026-01-05', 'EXAMPLE SHOP', -100, 'CAD', 'CLEARED', '2026-01-05', '2026-01-05'),
  ('t2', 'loan', '2026-02-05', 'PAYMENT', 2500, 'CAD', 'CLEARED', '2026-02-05', '2026-02-05');
INSERT INTO securities (id, symbol, currency, asset_class, created_at) VALUES
  ('s1', 'ZZCO.TO', 'CAD', 'EQUITY', '2026-01-01');
INSERT INTO price_quotes (id, security_id, as_of_date, price_cents, source, previous_close_cents, created_at) VALUES
  ('q1', 's1', '2026-01-05', 1234, 'YAHOO', 1200, '2026-01-05'),
  ('q2', 's1', '2026-01-06', 5, 'MANUAL', NULL, '2026-01-06');
"""
# loan_terms exists from 0005 on; 0007 reads it.
SEED_0005 = """
INSERT INTO loan_terms (id, account_id, start_date, balance_as_of_date, balance_as_of_cents, interest_rate,
                        term_months, created_at, updated_at)
VALUES ('lt', 'loan', '2026-01-01', '2026-01-31', 100000, 5, 60, '2026-01-01', '2026-01-01');
"""


class Stopped(Exception):
    """The machine running the migration went away."""


def serverless_url(engine: Engine) -> str:
    return engine.url.set(drivername="auroradsql+psycopg").render_as_string(hide_password=False)


@pytest.fixture(autouse=True)
def serverless_rules():
    """What the serverless database does differently from Postgres."""

    def before(conn, cursor, statement, parameters, context, executemany):
        if conn.dialect.name != "auroradsql":
            return statement, parameters
        if context is not None and context.isddl:
            cursor.execute("SELECT pg_current_xact_id_if_assigned()")
            assert cursor.fetchone()[0] is None, f"schema change in a transaction that changed data: {statement}"
        if statement.startswith("CREATE") and "INDEX" in statement:
            assert "INDEX ASYNC IF NOT EXISTS" in statement
            statement = statement.replace("INDEX ASYNC", "INDEX")
        return statement, parameters

    event.listen(Engine, "before_cursor_execute", before, retval=True)
    yield
    event.remove(Engine, "before_cursor_execute", before)


@pytest.fixture(autouse=True)
def no_waiting(monkeypatch):
    monkeypatch.setattr(dsql_ddl.time, "sleep", lambda seconds: None)


@contextmanager
def stop_after(steps: int):
    """Stop the migration once ``steps`` statements have been committed."""
    real = dsql_alembic.run_alone
    done = 0

    def counted(connection, execute):
        nonlocal done
        if done == steps:
            raise Stopped
        result = real(connection, execute)
        done += 1
        return result

    dsql_alembic.run_alone = counted
    try:
        yield lambda: done
    finally:
        dsql_alembic.run_alone = real


def snapshot(engine: Engine) -> dict:
    """The whole schema and every row."""
    with engine.connect() as conn:
        def rows(sql):
            return [tuple(r) for r in conn.execute(text(sql))]

        tables = [t for (t,) in rows("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")]
        return {
            "columns": rows(
                "SELECT table_name, column_name, data_type, character_maximum_length, numeric_precision, "
                "numeric_scale, is_nullable, column_default FROM information_schema.columns "
                "WHERE table_schema = 'public' ORDER BY 1, 2"
            ),
            "indexes": rows("SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1"),
            "constraints": rows(
                "SELECT conrelid::regclass::text, conname, pg_get_constraintdef(oid) FROM pg_constraint "
                "WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2"
            ),
            "rows": {t: sorted(rows(f'SELECT CAST(t.* AS text) FROM "{t}" t'))  # noqa: S608
                     for t in tables},
        }


def upgrade_with_data(url: str, engine: Engine, target: str | None) -> None:
    """Migrate to ``target``, adding the seed rows on the way."""
    if target is None:
        return
    cfg = migrations.alembic_config(url)
    for revision, seed in (("0001", SEED), ("0005", SEED_0005)):
        if target >= revision:
            command.upgrade(cfg, revision)
            with engine.begin() as conn:
                conn.execute(text(seed))
    command.upgrade(cfg, target)


@contextmanager
def copy_of(template: Engine):
    """A scratch database holding what ``template`` does."""
    name = f"{template.url.database}_copy"
    admin = create_engine(TEST_DATABASE_URL, isolation_level="AUTOCOMMIT")
    template.dispose()
    copy = create_engine(template.url.set(database=name))
    try:
        with admin.connect() as conn:
            conn.execute(text(f'CREATE DATABASE "{name}" TEMPLATE "{template.url.database}"'))
        yield copy
    finally:
        copy.dispose()
        with admin.connect() as conn:
            conn.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))
        admin.dispose()


@pytest.mark.parametrize("revision", REVISIONS)
def test_a_revision_stopped_after_any_step_can_be_run_again(revision):
    before, drop_before = new_scratch_database()
    postgres, drop_postgres = new_scratch_database()
    try:
        # The reference: plain Postgres, where a revision is one transaction.
        upgrade_with_data(postgres.url.render_as_string(hide_password=False), postgres, DOWN[revision])
        command.upgrade(
            migrations.alembic_config(postgres.url.render_as_string(hide_password=False)), revision
        )
        expected = snapshot(postgres)

        upgrade_with_data(serverless_url(before), before, DOWN[revision])
        # The baseline is some fifty near-identical statements: sample it.
        stride = 7 if revision == "0001" else 1
        steps = 0
        finished = False
        while not finished:
            with copy_of(before) as engine:
                cfg = migrations.alembic_config(serverless_url(engine))
                try:
                    with stop_after(steps):
                        command.upgrade(cfg, revision)
                    finished = True
                except Stopped:
                    assert migrations.current_revision(engine) == DOWN[revision]
                    command.upgrade(cfg, revision)
                assert migrations.current_revision(engine) == revision
                assert snapshot(engine) == expected, f"stopped after {steps} steps"
            steps += stride
        assert steps > stride
    finally:
        drop_before()
        drop_postgres()


def test_every_statement_survives_a_schema_conflict(scratch_db):
    """OC001 on every step: another catalog change committed just before."""
    _, engine = scratch_db
    conflicted = set()

    def conflict_once(conn, cursor, statement, parameters, context, executemany):
        if conn.dialect.name != "auroradsql" or context is None or (statement, str(parameters)) in conflicted:
            return
        if context.isddl and "alembic_version" not in statement or context.isinsert or context.isupdate:
            conflicted.add((statement, str(parameters)))
            raise SerializationFailure("schema has been updated by another transaction (OC001)")

    event.listen(Engine, "before_cursor_execute", conflict_once)
    try:
        command.upgrade(migrations.alembic_config(serverless_url(engine)), "head")
    finally:
        event.remove(Engine, "before_cursor_execute", conflict_once)
    assert len(conflicted) > 60
    assert migrations.current_revision(engine) == REVISIONS[-1]


def test_a_conflict_that_never_clears_is_reported(scratch_db):
    _, engine = scratch_db
    calls = 0

    def execute():
        nonlocal calls
        calls += 1
        raise SerializationFailure("change conflicts with another transaction (OC000)")

    with engine.connect() as conn, pytest.raises(SerializationFailure):
        dsql_ddl.run_alone(conn, execute)
    assert calls == dsql_ddl.MAX_ATTEMPTS


# ---------------------------------------------------------------------------
# Index builds
# ---------------------------------------------------------------------------

INDEX = "uq_categorization_rules_pattern"


def fail_index(engine: Engine, name: str, status: str | None, details: str | None = None) -> None:
    """Make ``name`` look like an asynchronous build in the given state."""
    with engine.begin() as conn:
        conn.execute(text("CREATE SCHEMA IF NOT EXISTS sys"))
        conn.execute(text(
            "CREATE TABLE IF NOT EXISTS sys.jobs (job_id text, status text, details text, job_type text, "
            "object_id oid, start_time timestamptz DEFAULT now())"
        ))
        conn.execute(text("UPDATE pg_index SET indisvalid = false WHERE indexrelid = CAST(:n AS regclass)"), {"n": name})
        if status:
            conn.execute(
                text(
                    "INSERT INTO sys.jobs (job_id, status, details, job_type, object_id) "
                    "VALUES ('j', :s, :d, 'INDEX_BUILD', CAST(CAST(:n AS regclass) AS oid))"
                ),
                {"s": status, "d": details, "n": name},
            )


def is_valid(engine: Engine, name: str) -> bool | None:
    with engine.connect() as conn:
        return conn.execute(
            text("SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass(:n)"), {"n": name}
        ).scalar()


def test_a_failed_index_stops_the_revision_and_a_rerun_rebuilds_it(scratch_db, monkeypatch):
    _, engine = scratch_db
    cfg = migrations.alembic_config(serverless_url(engine))
    command.upgrade(cfg, "0005")

    real = dsql_alembic.wait_for_indexes

    def build_fails(connection):
        fail_index(engine, INDEX, "failed", "Found duplicate key while validating index for UCVs")
        real(connection)

    monkeypatch.setattr(dsql_alembic, "wait_for_indexes", build_fails)
    with pytest.raises(dsql_ddl.IndexBuildError) as error:
        command.upgrade(cfg, "0006")
    message = str(error.value)
    assert "Found duplicate key" in message
    assert f"DROP INDEX public.{INDEX};" in message
    assert (
        f"CREATE UNIQUE INDEX ASYNC {INDEX} ON public.categorization_rules (pattern, pattern_type);" in message
    )
    assert migrations.current_revision(engine) == "0005"

    monkeypatch.setattr(dsql_alembic, "wait_for_indexes", real)
    command.upgrade(cfg, "0006")
    assert migrations.current_revision(engine) == "0006"
    assert is_valid(engine, INDEX) is True


def test_a_build_in_progress_is_waited_for(scratch_db, monkeypatch):
    _, engine = scratch_db
    command.upgrade(migrations.alembic_config(serverless_url(engine)), "head")
    fail_index(engine, INDEX, "processing")
    naps = []

    def finish_on_second_nap(seconds):
        naps.append(seconds)
        if len(naps) == 2:
            with engine.begin() as conn:
                conn.execute(text("UPDATE pg_index SET indisvalid = true"))

    monkeypatch.setattr(dsql_ddl.time, "sleep", finish_on_second_nap)
    with engine.connect() as conn:
        dsql_ddl.drop_failed_index(conn, INDEX)  # leaves a running build alone
        assert is_valid(engine, INDEX) is False
        dsql_ddl.wait_for_indexes(conn)
    assert len(naps) == 2


def test_a_build_that_takes_too_long_is_reported(scratch_db):
    _, engine = scratch_db
    command.upgrade(migrations.alembic_config(serverless_url(engine)), "head")
    fail_index(engine, INDEX, "processing")
    with engine.connect() as conn, pytest.raises(dsql_ddl.IndexBuildError, match=f"Still building.*{INDEX}"):
        dsql_ddl.wait_for_indexes(conn, timeout=0)


def test_an_invalid_index_without_a_job_counts_as_failed(scratch_db, monkeypatch):
    """Finished jobs drop off the list after a while."""
    _, engine = scratch_db
    command.upgrade(migrations.alembic_config(serverless_url(engine)), "head")
    fail_index(engine, INDEX, None)
    monkeypatch.setattr(dsql_ddl, "MISSING_JOB_GRACE_SECONDS", 0)
    with engine.connect() as conn, pytest.raises(dsql_ddl.IndexBuildError, match="no reason recorded"):
        dsql_ddl.wait_for_indexes(conn)


def test_batches_cover_every_row(scratch_db):
    """0006 deletes more duplicates than fit in one batch."""
    _, engine = scratch_db
    cfg = migrations.alembic_config(serverless_url(engine))
    command.upgrade(cfg, "0005")
    with engine.begin() as conn:
        conn.execute(text(
            "INSERT INTO categories (id, name, slug, type, is_budgeted, is_rollover, sort_order, created_at, "
            "updated_at) VALUES ('food', 'Food', 'food', 'EXPENSE', true, false, 0, now(), now())"
        ))
        conn.execute(text(
            "INSERT INTO categorization_rules (id, category_id, priority, pattern_type, pattern, is_active, "
            "created_at, updated_at) SELECT 'r' || n, 'food', n, 'CONTAINS', 'EXAMPLE', true, now(), now() "
            "FROM generate_series(1, 2500) n"
        ))
    command.upgrade(cfg, "0006")
    with engine.connect() as conn:
        assert conn.execute(text("SELECT id FROM categorization_rules")).scalars().all() == ["r1"]
