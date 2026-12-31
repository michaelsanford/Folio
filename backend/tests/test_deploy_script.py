"""deploy.ps1: it parses, and it migrates before the new version goes live."""
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "deploy.ps1"
SOURCE = SCRIPT.read_text(encoding="utf-8")
DEPLOY = SOURCE[SOURCE.index("# 2. SAM Build"):]


def position(marker: str) -> int:
    assert DEPLOY.count(marker) == 1, f"{marker!r} found {DEPLOY.count(marker)} times"
    return DEPLOY.index(marker)


@pytest.mark.skipif(shutil.which("pwsh") is None, reason="PowerShell is not installed")
def test_script_has_no_syntax_errors():
    code = (
        "$errors = $null; "
        "[System.Management.Automation.Language.Parser]::ParseFile($env:FOLIO_SCRIPT, [ref]$null, [ref]$errors) "
        "| Out-Null; $errors | ForEach-Object { $_.ToString() }; exit $errors.Count"
    )
    result = subprocess.run(  # noqa: S603
        ["pwsh", "-NoProfile", "-NonInteractive", "-Command", code],  # noqa: S607
        capture_output=True, text=True, env={**os.environ, "FOLIO_SCRIPT": str(SCRIPT)},
    )
    assert result.returncode == 0, result.stdout + result.stderr


def test_an_existing_stack_is_migrated_before_the_deploy():
    build = position("sam build -t")
    preview = position("Show-ChangeSetPreview -Name")
    pool_check = position("app.cli user-pool-changed")
    migrate = position('Invoke-DatabaseMigration -Endpoint $CurrentOutputs["DatabaseEndpoint"]')
    pause = position("app.cli suspend-passkey-sign-in")
    deploy = position('throw "SAM deploy failed')
    # -Preview returns before the migration; the pool check stops before anything changed;
    # passkeys are paused only once the migration has succeeded.
    assert build < preview < pool_check < migrate < pause < deploy
    assert re.search(r"Show-ChangeSetPreview [^\n]+\n\s+return\n", DEPLOY)


def test_a_first_deploy_or_a_new_role_is_migrated_afterwards():
    after = position('Invoke-DatabaseMigration -Endpoint $OutputsMap["DatabaseEndpoint"]')
    condition = DEPLOY[position("if (-not $MigratedEndpoint"):after]
    assert position("$DeploySucceeded = $true") < after
    assert '$OutputsMap["DatabaseEndpoint"] -ne $MigratedEndpoint' in condition
    assert '$OutputsMap["FunctionRoleArn"] -ne $MigratedRoleArn' in condition


def test_a_failed_stack_lookup_is_not_taken_for_a_first_deploy():
    lookup = SOURCE[SOURCE.index("function Get-ExistingStackOutputMap"):SOURCE.index("function Get-EcrRepository")]
    assert re.search(r'-match "does not exist"\) \{ return \$null \}', lookup)
    assert "throw" in lookup.split("does not exist")[1]


def test_template_includes_backup_audit_and_restore_validation() -> None:
    template = (Path(__file__).resolve().parents[2] / "template.yaml").read_text(encoding="utf-8")
    assert "FolioBackupAuditFramework:" in template
    assert "FolioBackupReportPlan:" in template
    assert "FolioRestoreTestStateMachine:" in template
    assert "FolioRestoreValidatorFunction:" in template
    assert "ExpireBackupAuditReports" in template
    assert "ExpirationInDays: 30" in template
    assert "BACKUP_RECOVERY_POINT_MANUAL_DELETION_DISABLED" not in template
    assert "Sid: ProtectLiveDatabase" in template
    assert "Sid: ReadOnlyLiveDatabase" in template
