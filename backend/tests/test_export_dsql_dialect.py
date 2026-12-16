"""Export must work against the serverless database (dialect "auroradsql")."""
import importlib

from alembic.ddl import impl


def test_export_registers_the_serverless_dialect_for_alembic():
    importlib.import_module("app.services.archive.export")

    assert impl.DefaultImpl.get_by_dialect(type("D", (), {"name": "auroradsql"})()) is not None
