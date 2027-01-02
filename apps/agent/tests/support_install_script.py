# ruff: noqa: E501 - scripts de PowerShell em texto
"""Shared setup of the install folder tests.

The functions come from `install-windows.ps1` itself (through its syntax tree) and run in Windows PowerShell 5.1.
The fixed folder is a temporary folder of the test: nothing touches the real install or the scheduled task, and
the folder dialog (`Select-InstallFolder`) never opens here (a substitute only counts the calls).
"""

import os
import shutil
import subprocess
import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest

INSTALLER = Path(__file__).parents[1] / "tools" / "install-windows.ps1"
SYSTEM32 = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32"
POWERSHELL = SYSTEM32 / "WindowsPowerShell" / "v1.0" / "powershell.exe"
pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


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
    "Get-FullPath",
    "Test-InsideRoot",
    "Get-TrayShortcutFile",
    "Test-SyncedFolder",
    "Remove-FolderShortcuts",
    "Write-SyncedFolder",
    "Exit-SyncedFolder",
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


OPEN_FOLDER = """
$folder = Get-Item -LiteralPath $env:UNIOVER_TEST_PATH
$acl = $folder.GetAccessControl('Access')
$everyone = New-Object System.Security.Principal.SecurityIdentifier 'S-1-5-11'
$acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($everyone, 'Modify', 'ContainerInherit, ObjectInherit', 'None', 'Allow')))
$folder.SetAccessControl($acl)
"""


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


OTHER_ACCOUNT = "Essa pasta pertence a outra conta deste computador. Escolha outra."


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
