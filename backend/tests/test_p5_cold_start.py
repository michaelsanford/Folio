"""Cold-start guards: the recorded head revision and lazy heavy imports."""
import subprocess
import sys

from alembic.script import ScriptDirectory

from app.core import migrations


def test_head_revision_constant_matches_alembic_head():
    head = ScriptDirectory.from_config(migrations.alembic_config()).get_current_head()
    assert migrations.HEAD_REVISION == head, (
        "A migration was added without bumping HEAD_REVISION in app/core/migrations.py"
    )


def test_run_migrations_at_head_does_not_import_alembic_scripts(scratch_db, monkeypatch):
    url, engine = scratch_db
    migrations.run_migrations(engine, url)

    def boom(*a, **k):
        raise AssertionError("alembic_config must not be built when already at head")

    monkeypatch.setattr(migrations, "alembic_config", boom)
    assert migrations.run_migrations(engine, url) is False


def test_importing_the_app_does_not_import_boto3_or_alembic():
    code = (
        "import os,sys; os.environ['FOLIO_SKIP_STARTUP_TASKS']='1';"
        "import app.main;"
        "print('boto3' in sys.modules, 'alembic' in sys.modules)"
    )
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True)
    assert out.stdout.split()[-1] == "False"
    assert out.stdout.split()[-2] == "False"
