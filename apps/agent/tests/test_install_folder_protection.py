# ruff: noqa: E501 - scripts de PowerShell em texto
"""Install folder: who may open it, and what is refused before it is closed."""

import os
from pathlib import Path

import pytest

from .support_install_script import (
    ACL_REPORT,
    ATTEMPT,
    FOREIGN_OWNER,
    OPEN_FOLDER,
    OTHER_ACCOUNT,
    linked,
    protected_only_for_the_owner,
    pytestmark,
    refused,
    result,
    run,
    short,
)

__all__ = ["pytestmark", "short"]


def test_a_chosen_folder_is_protected_for_this_account_admins_and_system_only(
    short: Path,
) -> None:
    anchor = short / "fixa" / "UniOver"
    anchor.parent.mkdir()
    body = "Initialize-InstallFolder; Out-Result $base"
    done, out = run(short, body, anchor=anchor, install_dir=str(short / "Escolhida"))
    assert done.returncode == 0, done.stderr
    final = short / "Escolhida" / "UniOver"
    assert result(out) == str(final)
    protected_only_for_the_owner(short, final)


def test_a_reinstall_in_a_chosen_folder_protects_it_too(short: Path) -> None:
    existing = short / "Antiga" / "UniOver"
    # O script que uma versao antiga deixou ali, com a ACL aberta herdada de cima.
    script = existing / "app" / "tools" / "install-presence.ps1"
    script.parent.mkdir(parents=True)
    script.write_text("exit 0", encoding="ascii")
    body = "Set-Layout $existingBase; Initialize-InstallFolder; Out-Result $base"
    done, out = run(short, body, anchor=short / "UniOver", existing=existing)
    assert done.returncode == 0, done.stderr
    assert result(out) == str(existing)
    done, out = run(short, ACL_REPORT, path=str(script))
    assert done.returncode == 0, done.stderr
    _, sids, user = result(out).split("|")
    assert set(sids.split(",")) == {user, "S-1-5-32-544", "S-1-5-18"}
    protected_only_for_the_owner(short, existing)


RECORD_BIRTH = """
$real = ${function:Protect-InstallFolder}
function Protect-InstallFolder([string]$Path) {
    # As the folder is before anything closes it.
    $script:born = [string](Get-Acl -LiteralPath $Path).AreAccessRulesProtected
    & $real $Path
}
Initialize-InstallFolder
$parent = [string](Get-Acl -LiteralPath (Split-Path -Parent $base)).AreAccessRulesProtected
Out-Result ($script:born + '|' + $parent)
"""


def test_a_new_folder_and_the_missing_ones_above_it_are_born_closed(short: Path) -> None:
    done, out = run(short, RECORD_BIRTH, install_dir=str(short / "Nova"))
    assert done.returncode == 0, done.stderr
    assert result(out) == "True|True"
    protected_only_for_the_owner(short, short / "Nova" / "UniOver")


def test_a_folder_with_files_is_refused_and_stays_as_it_was(short: Path) -> None:
    final = short / "Escolhida" / "UniOver"
    final.mkdir(parents=True)
    (final / "foto.txt").write_text("minha", encoding="ascii")
    assert "ja tem arquivos" in refused(short, ATTEMPT, final.parent)
    assert [item.name for item in final.iterdir()] == ["foto.txt"]
    done, out = run(short, ACL_REPORT, path=str(final))
    assert done.returncode == 0, done.stderr
    assert result(out).startswith("False|")


def test_what_appears_in_the_folder_before_it_is_closed_refuses_it(short: Path) -> None:
    body = """
$real = ${function:Protect-InstallFolder}
function Protect-InstallFolder([string]$Path) {
    New-Item -ItemType Directory -Path (Join-Path $Path 'app') | Out-Null
    & $real $Path
}
"""
    assert "ja tem arquivos" in refused(short, body + ATTEMPT, short / "Escolhida")


def test_an_empty_folder_of_this_account_is_accepted_and_closed(short: Path) -> None:
    final = short / "Escolhida" / "UniOver"
    final.mkdir(parents=True)
    done, out = run(short, ATTEMPT, install_dir=str(final.parent))
    assert done.returncode == 0, done.stderr
    assert result(out) == "seguiu"
    protected_only_for_the_owner(short, final)


def test_an_empty_folder_of_another_account_is_refused(short: Path) -> None:
    final = short / "Escolhida" / "UniOver"
    final.mkdir(parents=True)
    body = f"$env:UNIOVER_TEST_EXISTING = '{final}'\n" + FOREIGN_OWNER + ATTEMPT
    assert refused(short, body, final.parent) == OTHER_ACCOUNT


@pytest.mark.parametrize("kind", ["open", "junction", "symbolic"])
def test_a_folder_below_one_that_others_can_exchange_is_refused(short: Path, kind: str) -> None:
    above = short / "pai" / "Programas"
    if kind == "open":
        above.mkdir(parents=True)
        prepare = OPEN_FOLDER.replace("$env:UNIOVER_TEST_PATH", f"'{above}'")
    else:
        prepare = linked(above, short / "alvo", kind)
    said = refused(short, prepare + ATTEMPT, above / "Nova")
    assert "dentro do seu usuario ou direto na raiz de outro disco" in said
    assert list(above.iterdir()) == []


# What Windows gives to the root of a second disk, and what each folder made in it inherits.
SECOND_DISK = "O:BAG:SYD:(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;;0x1301bf;;;AU)(A;OICIIO;SDGXGWGR;;;AU)(A;OICI;0x1200a9;;;BU)"


@pytest.mark.parametrize(
    ("sddl", "path", "accepted"),
    [
        (SECOND_DISK, "{root}UniOver", True),
        (SECOND_DISK, "{root}Windows\\UniOver", False),
        (SECOND_DISK + "(A;;0x40;;;AU)", "{root}UniOver", False),
        (SECOND_DISK + "(A;;WD;;;AU)", "{root}UniOver", False),
        (SECOND_DISK + "(A;;WO;;;AU)", "{root}UniOver", False),
        (SECOND_DISK.replace("O:BA", "O:S-1-5-21-1-2-3-1001"), "{root}UniOver", False),
    ],
    ids=["root", "below", "delete-children", "permissions", "owner-right", "owner"],
)
def test_the_root_of_a_disk_only_counts_what_replaces_a_folder_in_it(
    short: Path, sddl: str, path: str, accepted: bool
) -> None:
    body = f"""
function Get-Acl {{
    param($LiteralPath)
    $acl = New-Object System.Security.AccessControl.DirectorySecurity
    $acl.SetSecurityDescriptorSddlForm('{sddl}')
    return $acl
}}
try {{ Assert-ClosedPath $env:UNIOVER_TEST_PATH; Out-Result 'True' }} catch {{ Out-Result 'False' }}
"""
    root = Path(os.environ["SystemRoot"]).anchor
    done, out = run(short, body, path=path.format(root=root))
    assert done.returncode == 0, done.stderr
    assert result(out) == str(accepted)


def test_a_reinstall_below_an_open_folder_goes_on_and_says_so_in_the_log(short: Path) -> None:
    existing = short / "Antiga" / "UniOver"
    existing.mkdir(parents=True)
    prepare = OPEN_FOLDER.replace("$env:UNIOVER_TEST_PATH", f"'{existing.parent}'")
    body = prepare + "Set-Layout $existingBase\n" + ATTEMPT
    done, out = run(short, body, existing=existing)
    assert done.returncode == 0, done.stderr
    assert result(out) == "seguiu"
    log = (existing / "logs" / "instalacao.log").read_text(encoding="utf-8")
    assert log.count("aberta a outras contas") == 1


def test_any_failure_to_protect_the_existing_folder_stops_the_reinstall(short: Path) -> None:
    anchor, existing = short / "UniOver", short / "Antiga" / "UniOver"
    existing.mkdir(parents=True)
    body = """
function Protect-InstallFolder { throw (New-Object System.IO.IOException 'disco com defeito') }
Set-Layout $existingBase
try { Initialize-InstallFolder; Out-Result 'seguiu' } catch { Out-Result $_.Exception.Message }
"""
    done, out = run(short, body, anchor=anchor, existing=existing)
    assert done.returncode == 0, done.stderr
    assert result(out) == OTHER_ACCOUNT
    log = (anchor / "logs" / "instalacao.log").read_text(encoding="utf-8")
    assert "disco com defeito" in log
