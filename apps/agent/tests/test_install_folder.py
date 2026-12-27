# ruff: noqa: E501 - scripts de PowerShell em texto
"""Instalador: a pasta escolhida, o ponteiro, o comentário do zip e os textos que a pessoa lê.

As funções vêm do próprio `install-windows.ps1` (pela árvore sintática) e rodam no Windows PowerShell 5.1.
A pasta fixa é uma pasta temporária do teste: nada toca a instalação real nem a tarefa agendada, e a janela
de escolha de pasta (`Select-InstallFolder`) nunca abre aqui (um substituto só conta as chamadas).
"""

import os
import re
import shutil
import subprocess
import tempfile
import zipfile
from collections.abc import Iterator
from contextlib import nullcontext
from pathlib import Path

import pytest

from .support_install_folders import FOLDER_CASES, cloud_folder

INSTALLER = Path(__file__).parents[1] / "tools" / "install-windows.ps1"
SYSTEM32 = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32"
POWERSHELL = SYSTEM32 / "WindowsPowerShell" / "v1.0" / "powershell.exe"
pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")

SHA = "c" * 40
FUNCTIONS = (
    "Set-Layout",
    "Read-WindowsStartupNames",
    "Set-StartupNames",
    "Set-InstalledNames",
    "Get-ExistingBase",
    "Write-InstallLog",
    "Test-InstallFolder",
    "Resolve-InstallFolder",
    "Test-BroadAccess",
    "Test-OpenToOthers",
    "Get-InputAncestors",
    "Test-FolderLink",
    "Assert-ClosedPath",
    "Assert-FreeFolder",
    "New-InstallAcl",
    "Get-FolderAccounts",
    "Get-OwnerSid",
    "Test-OwnFolder",
    "Protect-InstallFolder",
    "Initialize-InstallFolder",
    "Get-ZipComment",
)

PRELUDE = r"""
$ErrorActionPreference = 'Stop'
$tokens = $null; $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:UNIOVER_TEST_INSTALLER, [ref]$tokens, [ref]$errors)
foreach ($name in $env:UNIOVER_TEST_FUNCTIONS.Split(',')) {
    $found = $ast.Find({ param($node) ($node -is [System.Management.Automation.Language.FunctionDefinitionAst]) -and ($node.Name -eq $name) }, $true)
    if ($found) { Invoke-Expression $found.Extent.Text }
}
$anchor = $env:UNIOVER_TEST_ANCHOR
$pointerFile = Join-Path $anchor 'location.txt'
Set-Layout $anchor
$InstallDir = $env:UNIOVER_TEST_INSTALLDIR
$automatic = ($env:UNIOVER_TEST_AUTOMATIC -eq '1')
$existingBase = $env:UNIOVER_TEST_EXISTING
if (-not $existingBase) { $existingBase = $null }
$script:dialogs = 0
# A janela de escolha de pasta saiu do instalador: este substituto prova que ninguem a chama.
function Select-InstallFolder { $script:dialogs++; return $null }
function Out-Result([string]$Text) {
    [System.IO.File]::WriteAllText($env:UNIOVER_TEST_OUT, $Text, [System.Text.UTF8Encoding]::new($false))
}
"""


@pytest.fixture
def short(tmp_path: Path) -> Iterator[Path]:
    """Pasta curta (o limite do instalador para o caminho é de 80 caracteres; a do pytest passa disso)."""
    # `resolve` troca o nome curto 8.3 (NOME~1) do usuario pelo longo, que e o que o PowerShell devolve.
    root = Path(tempfile.mkdtemp(prefix="uo")).resolve()
    try:
        yield root
    finally:
        shutil.rmtree(root, ignore_errors=True)


def run(  # noqa: PLR0913 - cada argumento é um ingrediente do cenário
    work: Path,
    body: str,
    *,
    anchor: Path | None = None,
    install_dir: str | None = None,
    existing: Path | None = None,
    automatic: bool = True,
    path: str = "",
) -> tuple[subprocess.CompletedProcess[str], Path]:
    out = work / "saida.txt"
    script = work / "ensaio.ps1"
    script.write_text(PRELUDE + body, encoding="ascii")
    # Sem o `PSModulePath` de quem chamou: um PowerShell 7 poe os modulos dele ali e o Windows PowerShell
    # nao os carrega (o `Get-Acl` some).
    inherited = {key: value for key, value in os.environ.items() if key.upper() != "PSMODULEPATH"}
    environment = inherited | {
        "UNIOVER_TEST_INSTALLER": str(INSTALLER),
        "UNIOVER_TEST_FUNCTIONS": ",".join(FUNCTIONS),
        "UNIOVER_TEST_ANCHOR": str(anchor or work / "fixa"),
        "UNIOVER_TEST_INSTALLDIR": install_dir or "",
        "UNIOVER_TEST_EXISTING": str(existing) if existing else "",
        "UNIOVER_TEST_AUTOMATIC": "1" if automatic else "0",
        "UNIOVER_TEST_PATH": path,
        "UNIOVER_TEST_OUT": str(out),
    }
    done = subprocess.run(  # noqa: S603 - Windows PowerShell do sistema e script do próprio teste
        [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
        check=False,
        capture_output=True,
        text=True,
        env=environment,
        timeout=120,
    )
    return done, out


def result(out: Path) -> str:
    return out.read_text(encoding="utf-8") if out.exists() else ""


CHECK = """
try { Test-InstallFolder $env:UNIOVER_TEST_PATH; Out-Result 'OK' } catch { Out-Result $_.Exception.Message }
"""


def test_a_short_local_folder_is_accepted_and_created(short: Path) -> None:
    target = short / "UniOver"
    done, out = run(short, CHECK, path=str(target))
    assert done.returncode == 0, done.stderr
    assert result(out) == "OK"
    assert target.is_dir()
    assert not (target / ".escrita").exists()


def test_the_installer_accepts_only_the_listed_folders(short: Path) -> None:
    paths = [
        case.path(profile=short / "p", local=short / "l", other=short / "d")
        for case in FOLDER_CASES
    ]
    body = """
$answers = foreach ($path in $env:UNIOVER_TEST_PATH.Split('|')) {
    try { [void](Resolve-InstallFolder $path); 'True' } catch { 'False' }
}
Out-Result ($answers -join '|')
"""
    done, out = run(short, body, anchor=short / "l" / "UniOver", path="|".join(paths))
    assert done.returncode == 0, done.stderr
    answers = dict(zip([c.name for c in FOLDER_CASES], result(out).split("|"), strict=True))
    assert answers == {case.name: str(case.installs) for case in FOLDER_CASES}


def test_a_network_folder_is_refused_with_a_plain_sentence(short: Path) -> None:
    done, out = run(short, CHECK, path=r"\\servidor\pasta\UniOver")
    assert done.returncode == 0, done.stderr
    assert "disco do proprio computador" in result(out)


def test_a_folder_inside_program_files_is_refused(short: Path) -> None:
    done, out = run(short, CHECK, path=os.path.join(os.environ["ProgramFiles"], "UniOver"))
    assert done.returncode == 0, done.stderr
    assert "protege" in result(out)


def test_a_path_longer_than_eighty_characters_is_refused(short: Path) -> None:
    long_path = short / ("x" * 70) / "UniOver"
    assert len(str(long_path)) > 80
    done, out = run(short, CHECK, path=str(long_path))
    assert done.returncode == 0, done.stderr
    assert "longo demais" in result(out)
    assert not long_path.exists()


def test_a_folder_that_cannot_be_written_is_refused(short: Path) -> None:
    blocker = short / "UniOver"
    blocker.write_text("sou um arquivo, nao uma pasta", encoding="utf-8")
    done, out = run(short, CHECK, path=str(blocker))
    assert done.returncode == 0, done.stderr
    assert "gravar" in result(out)


def test_the_chosen_folder_always_gets_its_own_uniover_subfolder(short: Path) -> None:
    body = """
$one = Resolve-InstallFolder $env:UNIOVER_TEST_PATH
$two = Resolve-InstallFolder ($env:UNIOVER_TEST_PATH + '\\UniOver')
$three = Resolve-InstallFolder ('"' + $env:UNIOVER_TEST_PATH + '"')
Out-Result ($one + '|' + $two + '|' + $three)
"""
    chosen = short / "Programas"
    done, out = run(short, body, path=str(chosen))
    assert done.returncode == 0, done.stderr
    expected = str(chosen / "UniOver")
    assert result(out) == f"{expected}|{expected}|{expected}"


def test_choosing_the_fixed_folder_itself_is_the_default_and_needs_no_checks(short: Path) -> None:
    anchor = short / "UniOver"
    body = "Out-Result (Resolve-InstallFolder $anchor)"
    done, out = run(short, body, anchor=anchor)
    assert done.returncode == 0, done.stderr
    assert result(out) == str(anchor)


def test_a_first_install_with_a_folder_writes_the_utf8_pointer_and_moves_everything_there(
    short: Path,
) -> None:
    anchor = short / "fixa" / "UniOver"
    anchor.parent.mkdir()
    chosen = short / "Pasta Ação"
    body = "Initialize-InstallFolder; Out-Result ($base + '|' + $script:dialogs)"
    done, out = run(short, body, anchor=anchor, install_dir=str(chosen))
    assert done.returncode == 0, done.stderr
    final = chosen / "UniOver"
    assert result(out) == f"{final}|0"  # com a pasta dada, a janela nem abre
    raw = (anchor / "location.txt").read_bytes()
    assert raw == str(final).encode("utf-8")  # UTF-8 sem BOM, o caminho com acento intacto
    assert final.is_dir()


ACL_REPORT = """
$acl = Get-Acl -LiteralPath $env:UNIOVER_TEST_PATH
$sids = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | ForEach-Object { $_.IdentityReference.Value }) | Sort-Object -Unique
Out-Result ([string]$acl.AreAccessRulesProtected + '|' + ($sids -join ',') + '|' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value)
"""


def protected_only_for_the_owner(short: Path, folder: Path) -> None:
    done, out = run(short, ACL_REPORT, path=str(folder))
    assert done.returncode == 0, done.stderr
    protected, sids, user = result(out).split("|")
    # Nada herdado da pasta de cima (em C:\, Usuarios autenticados podem modificar).
    assert protected == "True"
    assert set(sids.split(",")) == {user, "S-1-5-32-544", "S-1-5-18"}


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


ATTEMPT = """
try { Initialize-InstallFolder; Out-Result 'seguiu' } catch { Out-Result $_.Exception.Message }
"""


def refused(short: Path, body: str, chosen: Path) -> str:
    """What the person reads; a refusal never leaves a pointer or a file behind."""
    done, out = run(short, body, install_dir=str(chosen))
    assert done.returncode == 0, done.stderr
    assert not (short / "fixa" / "location.txt").exists()
    assert not (chosen / "UniOver" / ".escrita").exists()
    return result(out)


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


OPEN_FOLDER = """
$folder = Get-Item -LiteralPath $env:UNIOVER_TEST_PATH
$acl = $folder.GetAccessControl('Access')
$everyone = New-Object System.Security.Principal.SecurityIdentifier 'S-1-5-11'
$acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($everyone, 'Modify', 'ContainerInherit, ObjectInherit', 'None', 'Allow')))
$folder.SetAccessControl($acl)
"""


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


# A pasta do ponteiro com outro dono: mudar o dono de verdade pede administrador.
FOREIGN_OWNER = r"""
function Get-Item {
    param([string]$LiteralPath, [switch]$Force)
    $item = Microsoft.PowerShell.Management\Get-Item @PSBoundParameters
    if ($LiteralPath -ne $env:UNIOVER_TEST_EXISTING) { return $item }
    return $item | Add-Member -Force -PassThru -MemberType ScriptMethod -Name GetAccessControl -Value {
        $acl = New-Object System.Security.AccessControl.DirectorySecurity
        $acl.SetOwner((New-Object System.Security.Principal.SecurityIdentifier 'S-1-5-21-1-2-3-1001'))
        return $acl
    }
}
"""

# O instalador inteiro, com substitutos para o que e do Windows ou da internet: cada chamada fica anotada.
WHOLE = r"""
$log = $env:UNIOVER_TEST_CALLS
foreach ($name in 'Get-ScheduledTask', 'Start-ScheduledTask', 'Stop-ScheduledTask', 'Register-ScheduledTask',
    'Unregister-ScheduledTask', 'Get-CimInstance', 'Start-Process', 'Invoke-WebRequest', 'Invoke-RestMethod', 'uv', 'winget') {
    Set-Item -Path "function:$name" -Value ([scriptblock]::Create("Add-Content -LiteralPath '$log' -Value '$name'; throw 'ensaio'"))
}
@OWNER@
$splat = @{ NoBrowser = $true; InstallDir = 'C:\asked'; Package = $env:UNIOVER_TEST_PACKAGE; Commit = ('c' * 40); NetworkAttempts = 1 }
if ($env:UNIOVER_TEST_MODE -eq 'manual') { $splat['TvHost'] = '192.0.2.1' }
try { & $env:UNIOVER_TEST_INSTALLER @splat } catch { Write-Host ('Falha: ' + $_.Exception.Message); exit 1 }
exit $LASTEXITCODE
""".replace("@OWNER@", FOREIGN_OWNER)
OTHER_ACCOUNT = "Essa pasta pertence a outra conta deste computador. Escolha outra."


@pytest.mark.parametrize("mode", ["automatic", "manual"])
def test_a_reinstall_stops_when_the_folder_belongs_to_another_account(
    short: Path, mode: str
) -> None:
    local = short / "l"
    anchor = local / "UniOver"
    existing = short / "Antiga" / "UniOver"
    script = existing / "app" / "tools" / "run-agent.ps1"
    script.parent.mkdir(parents=True)
    script.write_text("exit 0", encoding="ascii")
    # An older copy in the fixed folder: its task opens the folder of the pointer.
    old = anchor / "app" / "tools" / "run-agent.ps1"
    old.parent.mkdir(parents=True)
    old.write_text("exit 0", encoding="ascii")
    (anchor / "location.txt").write_text(str(existing), encoding="utf-8")
    wrapper, calls = short / "inteiro.ps1", short / "chamadas.txt"
    wrapper.write_text(WHOLE, encoding="ascii")
    inherited = {key: value for key, value in os.environ.items() if key.upper() != "PSMODULEPATH"}
    done = subprocess.run(  # noqa: S603 - Windows PowerShell do sistema e script do próprio teste
        [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(wrapper)],
        check=False,
        capture_output=True,
        text=True,
        env=inherited
        | {
            "LOCALAPPDATA": str(local),
            "USERPROFILE": str(short / "p"),
            "UNIOVER_TEST_INSTALLER": str(INSTALLER),
            "UNIOVER_TEST_EXISTING": str(existing),
            "UNIOVER_TEST_PACKAGE": str(short / "pacote.zip"),
            "UNIOVER_TEST_CALLS": str(calls),
            "UNIOVER_TEST_MODE": mode,
        },
        stdin=subprocess.DEVNULL,
        timeout=120,
    )
    assert done.returncode == 1, done.stdout + done.stderr
    assert not calls.exists(), calls.read_text(encoding="utf-8") + done.stdout
    assert OTHER_ACCOUNT in done.stdout
    assert OTHER_ACCOUNT in (anchor / "logs" / "instalacao.log").read_text(encoding="utf-8")
    left = {item.relative_to(existing).as_posix() for item in existing.rglob("*") if item.is_file()}
    assert left == {"app/tools/run-agent.ps1"}
    if mode == "automatic":
        assert OTHER_ACCOUNT in (anchor / "web" / "conectar.html").read_text(encoding="utf-8")


REMOVAL = r"""
$log = $env:UNIOVER_TEST_CALLS
foreach ($name in 'Get-ScheduledTask', 'Stop-ScheduledTask', 'Unregister-ScheduledTask') {
    Set-Item -Path "function:$name" -Value ([scriptblock]::Create("param(`$TaskName) Add-Content -LiteralPath '$log' -Value `$TaskName"))
}
foreach ($name in 'Get-CimInstance', 'Get-Service', 'Get-NetFirewallRule') { Set-Item -Path "function:$name" -Value { } }
@OWNER@
& $env:UNIOVER_TEST_INSTALLER -Uninstall
exit $LASTEXITCODE
"""


@pytest.mark.parametrize("owned", [True, False])
def test_the_removal_reads_and_changes_only_a_folder_of_this_account(
    short: Path, owned: bool
) -> None:
    anchor, existing = short / "l" / "UniOver", short / "Antiga" / "UniOver"
    (existing / "app" / "tools").mkdir(parents=True)
    (existing / "app" / "tools" / "windows-startup.json").write_text(
        '{"scheduled_task_name": "Backup"}', encoding="ascii"
    )
    (existing / "runtime").mkdir()
    (existing / "runtime" / "launcher-task").write_text("wscript|Notes", encoding="ascii")
    fallback = existing / "run-agent.fallback.ps1"
    fallback.write_text("exit 0", encoding="ascii")
    anchor.mkdir(parents=True)
    (anchor / "location.txt").write_text(str(existing), encoding="utf-8")
    wrapper, calls = short / "remocao.ps1", short / "chamadas.txt"
    wrapper.write_text(REMOVAL.replace("@OWNER@", "" if owned else FOREIGN_OWNER), encoding="ascii")
    inherited = {key: value for key, value in os.environ.items() if key.upper() != "PSMODULEPATH"}
    done = subprocess.run(  # noqa: S603 - Windows PowerShell do sistema e script do próprio teste
        [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(wrapper)],
        check=False,
        capture_output=True,
        text=True,
        env=inherited
        | {
            "LOCALAPPDATA": str(short / "l"),
            "APPDATA": str(short / "r"),
            "UNIOVER_TEST_INSTALLER": str(INSTALLER),
            "UNIOVER_TEST_EXISTING": str(existing),
            "UNIOVER_TEST_CALLS": str(calls),
        },
        stdin=subprocess.DEVNULL,
        timeout=120,
    )
    assert done.returncode == 0, done.stdout + done.stderr
    asked = set(calls.read_text(encoding="utf-8").splitlines())
    assert "uniover" in {name.lower() for name in asked}
    assert ({"Backup", "Notes"} <= asked) is owned
    assert (not asked & {"Backup", "Notes"}) is not owned
    assert fallback.exists() is not owned
    assert f"ficaram em {existing}" in done.stdout


def linked(link: Path, target: Path, kind: str = "junction") -> str:
    """The text that makes `link` a link to `target`, a folder of this account."""
    link.parent.mkdir(parents=True)
    target.mkdir()
    if kind == "symbolic":
        link.symlink_to(target, target_is_directory=True)
        return ""
    return f"New-Item -ItemType Junction -Path '{link}' -Target '{target}' | Out-Null\n"


def keeps_its_access_list(short: Path, folder: Path) -> None:
    done, out = run(short, ACL_REPORT, path=str(folder))
    assert done.returncode == 0, done.stderr
    assert result(out).startswith("False|")


@pytest.mark.parametrize(
    ("kind", "attribute", "link"),
    [
        ("plain", False, False),
        ("cloud", True, False),
        ("junction", True, True),
        ("symbolic", True, True),
        ("missing", None, True),
    ],
)
def test_only_what_puts_another_folder_in_its_place_is_a_link(
    short: Path, kind: str, attribute: bool | None, link: bool
) -> None:
    folder = short / "pai" / "pasta"
    body = """
$attribute = 'None'
try { $attribute = [bool]([IO.File]::GetAttributes($env:UNIOVER_TEST_PATH) -band [IO.FileAttributes]::ReparsePoint) } catch { }
Out-Result ([string]$attribute + '|' + (Test-FolderLink $env:UNIOVER_TEST_PATH))
"""
    if kind in ("junction", "symbolic"):
        body = linked(folder, short / "alvo", kind) + body
    elif kind == "plain":
        folder.mkdir(parents=True)
    with cloud_folder(folder) if kind == "cloud" else nullcontext():
        done, out = run(short, body, path=str(folder))
    assert done.returncode == 0, done.stderr
    assert result(out) == f"{attribute}|{link}"


@pytest.mark.parametrize("reinstall", [False, True], ids=["first", "reinstall"])
@pytest.mark.parametrize("cloud", ["Nuvem", "Nuvem/UniOver"], ids=["above", "itself"])
def test_a_cloud_folder_is_accepted_and_closed(short: Path, cloud: str, reinstall: bool) -> None:
    final = short / "Nuvem" / "UniOver"
    with cloud_folder(short / cloud):
        if reinstall:
            final.mkdir(exist_ok=True)
            done, out = run(short, "Set-Layout $existingBase\n" + ATTEMPT, existing=final)
        else:
            done, out = run(short, ATTEMPT, install_dir=str(final.parent))
        assert done.returncode == 0, done.stderr
        assert result(out) == "seguiu"
        protected_only_for_the_owner(short, final)
    assert not (final / "logs" / "instalacao.log").exists()


@pytest.mark.parametrize("kind", ["junction", "symbolic"])
def test_a_reinstall_in_a_folder_that_is_a_link_stops_and_changes_nothing(
    short: Path, kind: str
) -> None:
    existing, target = short / "Antiga" / "UniOver", short / "alvo"
    body = linked(existing, target, kind) + "Set-Layout $existingBase\n" + ATTEMPT
    done, out = run(short, body, existing=existing)
    assert done.returncode == 0, done.stderr
    assert result(out) == OTHER_ACCOUNT
    log = (short / "fixa" / "logs" / "instalacao.log").read_text(encoding="utf-8")
    assert "Essa pasta e um link" in log
    keeps_its_access_list(short, target)


@pytest.mark.parametrize("kind", ["junction", "symbolic"])
def test_a_first_install_in_a_folder_that_is_a_link_changes_nothing(short: Path, kind: str) -> None:
    chosen, target = short / "Escolhida", short / "alvo"
    said = refused(short, linked(chosen / "UniOver", target, kind) + ATTEMPT, chosen)
    assert "Essa pasta e um link" in said
    keeps_its_access_list(short, target)


@pytest.mark.parametrize("kind", ["junction", "symbolic"])
def test_a_reinstall_below_a_link_stops_and_changes_nothing(short: Path, kind: str) -> None:
    above, target = short / "links" / "Antiga", short / "alvo"
    body = linked(above, target, kind) + "Set-Layout $existingBase\n" + ATTEMPT
    (target / "UniOver").mkdir()
    done, out = run(short, body, existing=above / "UniOver")
    assert done.returncode == 0, done.stderr
    assert result(out) == OTHER_ACCOUNT
    log = (short / "fixa" / "logs" / "instalacao.log").read_text(encoding="utf-8")
    assert "Essa pasta e um link" in log
    assert list((target / "UniOver").iterdir()) == []
    keeps_its_access_list(short, target / "UniOver")


def test_a_link_that_appears_above_a_new_folder_is_refused_before_it_is_closed(
    short: Path,
) -> None:
    chosen, target = short / "links" / "Escolhida", short / "alvo"
    body = linked(chosen, target)
    (target / "UniOver").mkdir()
    # The first look at the folders above saw no link yet.
    body += "function Assert-ClosedPath { }\n" + ATTEMPT
    assert "Essa pasta e um link" in refused(short, body, chosen)
    keeps_its_access_list(short, target / "UniOver")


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


def test_the_default_folder_is_not_protected_again(short: Path) -> None:
    anchor = short / "UniOver"
    anchor.mkdir()
    body = """
function Protect-InstallFolder { throw 'chamada' }
Initialize-InstallFolder; Out-Result $base
"""
    done, out = run(short, body, anchor=anchor, existing=anchor)
    assert done.returncode == 0, done.stderr
    assert result(out) == str(anchor)


def test_choosing_the_same_path_as_the_fixed_folder_writes_no_pointer(short: Path) -> None:
    anchor = short / "UniOver"
    body = "Initialize-InstallFolder; Out-Result $base"
    done, out = run(short, body, anchor=anchor, install_dir=str(anchor))
    assert done.returncode == 0, done.stderr
    assert result(out) == str(anchor)
    assert not (anchor / "location.txt").exists()


def test_a_reinstall_keeps_the_existing_folder_and_writes_no_pointer(short: Path) -> None:
    anchor = short / "UniOver"
    existing = short / "Antiga" / "UniOver"
    existing.mkdir(parents=True)
    body = "Set-Layout $existingBase; Initialize-InstallFolder; Out-Result ($base + '|' + $script:dialogs)"
    done, out = run(short, body, anchor=anchor, install_dir=str(short / "Nova"), existing=existing)
    assert done.returncode == 0, done.stderr
    assert result(out) == f"{existing}|0"
    assert not (anchor / "location.txt").exists()
    assert not (short / "Nova").exists()
    log = (existing / "logs" / "instalacao.log").read_text(encoding="utf-8")
    assert "foi mantida" in log


def test_without_a_folder_the_automatic_install_uses_the_default_without_asking(
    short: Path,
) -> None:
    anchor = short / "UniOver"
    body = "Initialize-InstallFolder; Out-Result ($base + '|' + $script:dialogs)"
    done, out = run(short, body, anchor=anchor, automatic=True)
    assert done.returncode == 0, done.stderr
    assert result(out) == f"{anchor}|0"
    assert not (anchor / "location.txt").exists()


def test_the_manual_install_never_asks_and_uses_the_default_without_a_folder(short: Path) -> None:
    anchor = short / "UniOver"
    body = "Initialize-InstallFolder; Out-Result ($base + '|' + $script:dialogs)"
    done, out = run(short, body, anchor=anchor, automatic=False)
    assert done.returncode == 0, done.stderr
    assert result(out) == f"{anchor}|0"


def test_a_refused_folder_stops_the_install_before_any_pointer_is_written(short: Path) -> None:
    anchor = short / "UniOver"
    body = """
try { Initialize-InstallFolder; Out-Result 'seguiu' } catch { Out-Result $_.Exception.Message }
"""
    done, out = run(short, body, anchor=anchor, install_dir=os.environ["ProgramFiles"])
    assert done.returncode == 0, done.stderr
    assert "protege" in result(out)
    assert not (anchor / "location.txt").exists()


def test_an_existing_install_is_found_by_the_pointer_or_by_the_old_layouts(short: Path) -> None:
    anchor = short / "UniOver"
    anchor.mkdir()
    chosen = short / "Escolhida"
    chosen.mkdir()
    body = "Out-Result ([string](Get-ExistingBase))"

    # Primeira instalação: nada na pasta fixa.
    done, out = run(short, body, anchor=anchor)
    assert done.returncode == 0, done.stderr
    assert result(out) == ""

    # Ponteiro para uma pasta que existe.
    (anchor / "location.txt").write_text(str(chosen), encoding="utf-8")
    done, out = run(short, body, anchor=anchor)
    assert result(out) == str(chosen)

    # Ponteiro que aponta para o nada vale como ausente.
    (anchor / "location.txt").write_text(str(short / "sumiu"), encoding="utf-8")
    done, out = run(short, body, anchor=anchor)
    assert result(out) == ""

    # Instalação já feita na pasta fixa (com ou sem o layout antigo `agent-src`).
    (anchor / "app").mkdir()
    done, out = run(short, body, anchor=anchor)
    assert result(out) == str(anchor)
    (anchor / "app").rmdir()
    (anchor / "agent-src").mkdir()
    done, out = run(short, body, anchor=anchor)
    assert result(out) == str(anchor)


def _zip(path: Path, comment: bytes | None) -> None:
    with zipfile.ZipFile(path, "w") as bundle:
        if comment is not None:
            bundle.comment = comment
        bundle.writestr("uniover/a.txt", "x" * 100)


READ_COMMENT = """
$bytes = [byte[]]@()
if (Test-Path -LiteralPath $env:UNIOVER_TEST_PATH) {
    $bytes = [System.IO.File]::ReadAllBytes($env:UNIOVER_TEST_PATH)
}
$value = Get-ZipComment $bytes
if ($null -eq $value) { Out-Result 'NULO' } else { Out-Result ('[' + $value + ']') }
"""


def test_the_zip_comment_is_read_from_the_end_of_the_file(short: Path) -> None:
    package = short / "pacote.zip"
    _zip(package, SHA.encode("ascii"))
    done, out = run(short, READ_COMMENT, path=str(package))
    assert done.returncode == 0, done.stderr
    assert result(out) == f"[{SHA}]"


def test_a_zip_without_a_comment_gives_an_empty_one(short: Path) -> None:
    package = short / "pacote.zip"
    _zip(package, None)
    done, out = run(short, READ_COMMENT, path=str(package))
    assert done.returncode == 0, done.stderr
    assert result(out) == "[]"


def test_a_truncated_or_non_zip_file_has_no_comment_at_all(short: Path) -> None:
    package = short / "pacote.zip"
    _zip(package, SHA.encode("ascii"))
    cut = short / "cortado.zip"
    cut.write_bytes(package.read_bytes()[:-30])
    done, out = run(short, READ_COMMENT, path=str(cut))
    assert done.returncode == 0, done.stderr
    assert result(out) == "NULO"
    other = short / "texto.zip"
    other.write_text("isto nao e um zip", encoding="utf-8")
    done, out = run(short, READ_COMMENT, path=str(other))
    assert result(out) == "NULO"
    done, out = run(short, READ_COMMENT, path=str(short / "nao-existe.zip"))
    assert result(out) == "NULO"


# --- O que a pessoa lê ---------------------------------------------------------------------------------------------

JARGON = re.compile(
    r"\b(uv|winget|python|venv|agente|qr|sha|commit)\b|tarefa agendada", re.IGNORECASE
)
LITERAL = re.compile(r"'((?:[^']|'')*)'|\"([^\"]*)\"")


def _visible_strings() -> list[str]:
    """Os textos de tela e de erro do instalador (a parte comum e o modo automático), não os do terminal manual."""
    text = INSTALLER.read_text(encoding="utf-8").replace("\r\n", "\n")
    text = text[: text.index("# --- Modo manual")]
    found: list[str] = []
    lines = text.splitlines()
    inside_summary = False
    for line in lines:
        stripped = line.strip()
        if stripped.startswith("#"):
            continue
        if "$summary = @(" in stripped:
            inside_summary = True
        elif inside_summary and stripped == ")":
            inside_summary = False
        speaks = (
            stripped.startswith(("Write-Page", "Write-Host", "throw ")) or "{ throw" in stripped
        )
        speaks = speaks or "Write-Page (" in stripped
        if speaks or inside_summary:
            found.extend(first or second for first, second in LITERAL.findall(line))
    return found


def test_the_texts_the_person_reads_have_no_jargon() -> None:
    strings = _visible_strings()
    assert len(strings) > 15, "o filtro deixou de achar os textos do instalador"
    offenders = [text for text in strings if JARGON.search(text)]
    assert offenders == []


def test_the_zip_comment_is_checked_before_anything_is_extracted() -> None:
    text = INSTALLER.read_text(encoding="utf-8")
    fetch = text[text.index("function Get-AgentSource") :]
    assert fetch.index("Get-ZipComment $zip") < fetch.index("ExtractToFile")


def test_the_install_uses_locked_dependencies_and_checks_the_version_before_going_on() -> None:
    text = INSTALLER.read_text(encoding="utf-8")
    assert "sync --frozen --project $source" in text
    # Bytecode compilado no preparo: a primeira partida não compila as dependências.
    assert "$env:UV_COMPILE_BYTECODE = '1'" in text
    assert "uniover_agent.selfcheck" in text
    automatic = text[
        text.index("function Invoke-AutomaticInstall") : text.index("# --- Modo manual")
    ]
    assert automatic.index("Invoke-Prepare $uv") < automatic.index("Invoke-SelfCheck $uv")
    assert automatic.index("Initialize-InstallFolder") < automatic.index("Open-Page")
