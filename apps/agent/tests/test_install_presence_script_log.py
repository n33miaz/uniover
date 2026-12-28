"""O log do passo elevado e a pasta protegida onde ele fica, no Windows PowerShell."""

import os
import sys
from pathlib import Path

import pytest

from tests.test_install_presence_script import Layout, junction, run_harness

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell só no Windows")

# O log do passo elevado: a pasta de dados vai para dentro do teste e a ACL protegida (que pede
# administrador para pôr o dono) só é anotada. `$LogFile` é o caminho que o usuário escolheria.
LOG_HARNESS = r"""
$ErrorActionPreference = 'Stop'
$root = $env:UNIOVER_TEST_ROOT
. $env:UNIOVER_TEST_SCRIPT -Action install
$DataParent = Join-Path (Join-Path $root 'pd') 'UniOver'
if (-not $DataParent.StartsWith($root + '\')) { throw "fora da pasta do teste: $DataParent" }
$TrustedOwners += [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$LogFile = $env:UNIOVER_TEST_LOG
$Calls = New-Object System.Collections.Generic.List[string]
function Set-ProtectedAcl([string]$Path, [object[]]$Rules) {
    $granted = $Rules | ForEach-Object { $_.IdentityReference.Value + '=' + $_.FileSystemRights }
    $Calls.Add('acl:' + $Path + '|' + ($granted -join ';'))
}
function New-ProtectedFolder([string]$Path, [object[]]$Rules) {
    $granted = $Rules | ForEach-Object { $_.IdentityReference.Value + '=' + $_.FileSystemRights }
    $Calls.Add('new:' + $Path + '|' + ($granted -join ';'))
    New-Item -ItemType Directory -Path $Path | Out-Null
}
if (Get-Command Initialize-InstallLog -ErrorAction SilentlyContinue) { Initialize-InstallLog }
Write-Log 'linha de teste'
foreach ($call in $Calls) { Write-Output "CALL $call" }
Write-Output 'RESULT ok'
"""


def test_the_elevated_log_never_goes_to_a_folder_the_user_controls(tmp_path: Path) -> None:
    # Conferir links e depois gravar deixa uma janela para trocar a pasta por uma junção: o passo
    # elevado não grava em pasta do usuário nenhuma.
    lay = Layout(tmp_path)
    assert run_harness(lay, LOG_HARNESS).result == "ok"
    assert not lay.log.parent.exists()


def test_the_elevated_log_lives_in_the_protected_data_parent(tmp_path: Path) -> None:
    lay = Layout(tmp_path)
    run = run_harness(lay, LOG_HARNESS)
    log = tmp_path / "pd" / "UniOver" / "presence-install.log"
    assert "linha de teste" in log.read_text(encoding="utf-8")
    [acl] = [call for call in run.calls if call.startswith("acl:")]
    folder, granted = acl[len("acl:") :].split("|")
    assert folder == str(log.parent)
    rules = dict(rule.split("=", 1) for rule in granted.split(";"))
    assert rules["S-1-5-32-544"] == "FullControl"  # administradores
    assert rules["S-1-5-18"] == "FullControl"  # SYSTEM
    assert rules["S-1-5-32-545"].startswith("ReadAndExecute")  # usuários só leem
    assert set(rules) == {"S-1-5-32-544", "S-1-5-18", "S-1-5-32-545"}
    # Em %ProgramData% qualquer usuário cria dentro: a pasta já nasce com a mesma ACL protegida.
    assert run.calls.index(f"new:{folder}|{granted}") < run.calls.index(acl)


PROTECTED_FOLDER_HARNESS = r"""
$ErrorActionPreference = 'Stop'
. $env:UNIOVER_TEST_SCRIPT -Action install
$root = $env:UNIOVER_TEST_ROOT
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$folder = Join-Path $root 'nova'
New-ProtectedFolder $folder @((New-Rule $me 'FullControl'), (New-Rule $AdminsSid 'FullControl'))
$acl = Get-Acl -LiteralPath $folder
Write-Output ('CALL protected:' + $acl.AreAccessRulesProtected)
$Sid = [System.Security.Principal.SecurityIdentifier]
foreach ($rule in $acl.GetAccessRules($true, $true, $Sid)) {
    Write-Output ('CALL rule:' + $rule.IdentityReference.Value + '=' + $rule.IsInherited)
}
try {
    Set-ProtectedAcl (Join-Path $root 'link') @((New-Rule $AdminsSid 'FullControl'))
    $result = 'ok'
} catch {
    $result = 'failed: ' + $_.Exception.Message
}
Write-Output "RESULT $result"
"""


def test_data_folders_are_born_protected_and_acls_never_go_through_a_link(tmp_path: Path) -> None:
    target = tmp_path / "alvo"
    target.mkdir()
    junction(tmp_path / "link", target)
    run = run_harness(Layout(tmp_path), PROTECTED_FOLDER_HARNESS)
    rules = sorted(call for call in run.calls if call.startswith("rule:"))
    assert run.calls[0] == "protected:True"
    assert len(rules) == 2
    assert "rule:S-1-5-32-544=False" in rules
    assert all(rule.endswith("=False") for rule in rules)
    assert run.result == f"failed: '{tmp_path / 'link'}' e um link"


def test_the_elevated_log_is_never_written_through_a_link(tmp_path: Path) -> None:
    lay = Layout(tmp_path)
    victim = tmp_path / "protegida"
    victim.mkdir()
    (tmp_path / "pd").mkdir()
    junction(tmp_path / "pd" / "UniOver", victim)
    run = run_harness(lay, LOG_HARNESS)
    assert run.result == "ok"
    assert list(victim.iterdir()) == []
    assert not [call for call in run.calls if call.startswith("acl:")]


def test_an_entry_planted_where_the_log_goes_is_replaced_not_followed(tmp_path: Path) -> None:
    victim = tmp_path / "alvo.txt"
    victim.write_text("original", encoding="ascii")
    folder = tmp_path / "pd" / "UniOver"
    folder.mkdir(parents=True)
    os.link(victim, folder / "presence-install.log")
    assert run_harness(Layout(tmp_path), LOG_HARNESS).result == "ok"
    assert victim.read_text(encoding="ascii") == "original"
    assert "linha de teste" in (folder / "presence-install.log").read_text(encoding="utf-8")
