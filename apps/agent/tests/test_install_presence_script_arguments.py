"""A conferência dos argumentos: API, arquivos de entrada e as pastas acima deles."""

import sys
from pathlib import Path

import pytest

from tests.support_presence_script import Layout, handed_over, junction, run_harness, write

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell só no Windows")

# A conferência dos argumentos de verdade, com a fonte, o `uv` e a passagem numa pasta do teste.
# `UNIOVER_TEST_PROTECT` troca a ACL de um caminho por uma só do usuário, administradores e SYSTEM
# (sem a herança e sem o OWNER RIGHTS que o Python põe nas pastas temporárias do pytest);
# `UNIOVER_TEST_OPEN` abre outro a "Usuários autenticados: modificar", como uma pasta escolhida na
# raiz de um disco herda; `UNIOVER_TEST_READ` deixa "Usuários autenticados" lerem outro.
# `UNIOVER_TEST_HANDOFF` é a passagem que o agente entrega.
ARGS_HARNESS = r"""
$ErrorActionPreference = 'Stop'
$root = $env:UNIOVER_TEST_ROOT
$arguments = @{
    Action = 'install'; Source = (Join-Path $root 'source'); Uv = (Join-Path $root 'uv\uv.exe')
    Handoff = $env:UNIOVER_TEST_HANDOFF; AgentId = 'sala-pc'; ApiUrl = $env:UNIOVER_TEST_API
    AllowInsecure = $true
}
. $env:UNIOVER_TEST_SCRIPT @arguments
$Rule = 'System.Security.AccessControl.FileSystemAccessRule'
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
if ($env:UNIOVER_TEST_PROTECT) {
    $acl = New-Object System.Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($sid in @($me, $AdminsSid, $SystemSid)) {
        $acl.AddAccessRule((New-Rule $sid 'FullControl'))
    }
    (Get-Item -LiteralPath $env:UNIOVER_TEST_PROTECT -Force).SetAccessControl($acl)
}
if ($env:UNIOVER_TEST_OPEN) {
    $acl = Get-Acl -LiteralPath $env:UNIOVER_TEST_OPEN
    $everyone = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-11')
    $acl.AddAccessRule((New-Object $Rule($everyone, 'Modify', 'Allow')))
    (Get-Item -LiteralPath $env:UNIOVER_TEST_OPEN -Force).SetAccessControl($acl)
}
if ($env:UNIOVER_TEST_CREATE) {
    $acl = Get-Acl -LiteralPath $env:UNIOVER_TEST_CREATE
    $someone = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-11')
    $acl.AddAccessRule((New-Object $Rule($someone, 'CreateFiles', 'Allow')))
    (Get-Item -LiteralPath $env:UNIOVER_TEST_CREATE -Force).SetAccessControl($acl)
}
if ($env:UNIOVER_TEST_READ) {
    $acl = Get-Acl -LiteralPath $env:UNIOVER_TEST_READ
    $everyone = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-11')
    $acl.AddAccessRule((New-Object $Rule($everyone, 'ReadData', 'Allow')))
    (Get-Item -LiteralPath $env:UNIOVER_TEST_READ -Force).SetAccessControl($acl)
}
# As pastas acima da do teste herdam da raiz do disco e nao sao do teste: a subida para nela.
function Get-InputAncestors([string]$Path) {
    $parent = Split-Path -Parent $Path
    while ($parent -and ($parent -eq $root -or $parent.StartsWith($root + '\'))) {
        $parent
        $parent = Split-Path -Parent $parent
    }
}
try {
    Assert-InstallArguments
    $result = 'ok'
} catch {
    $result = 'failed: ' + $_.Exception.Message
}
Write-Output "RESULT $result"
"""


@pytest.fixture
def inputs(tmp_path: Path) -> Layout:
    """Fonte do agente e `uv`, como o processo do usuário os entrega ao passo elevado."""
    write(tmp_path / "source" / "src" / "uniover_agent" / "main.py", "# agente\n")
    write(tmp_path / "source" / "pyproject.toml", "")
    write(tmp_path / "source" / "uv.lock", "")
    write(tmp_path / "uv" / "uv.exe", "")
    return Layout(tmp_path)


def check_arguments(lay: Layout, api: str = "https://api.exemplo.com", **extra: str) -> str:
    env = {"UNIOVER_TEST_API": api, "UNIOVER_TEST_PROTECT": str(lay.root), **extra}
    with handed_over(b"sealed") as pipe:
        return run_harness(
            lay, ARGS_HARNESS, extra={"UNIOVER_TEST_HANDOFF": str(pipe), **env}
        ).result


def test_inputs_only_the_user_and_administrators_can_change_are_accepted(inputs: Layout) -> None:
    assert check_arguments(inputs) == "ok"


@pytest.mark.parametrize(
    "api", ["http://localhost:5000", "http://127.0.0.2:5000", "http://[::1]:5000"]
)
def test_insecure_http_reaches_loopback_hosts(inputs: Layout, api: str) -> None:
    assert check_arguments(inputs, api) == "ok"


@pytest.mark.parametrize(
    "api", ["http://192.168.0.10:5000", "http://api.exemplo.com", "http://localhost.evil.test"]
)
def test_insecure_http_is_refused_for_a_host_outside_this_pc(inputs: Layout, api: str) -> None:
    assert check_arguments(inputs, api) == "failed: ApiUrl com http so vale para a API local"


@pytest.mark.parametrize(
    "opened",
    ["source/src/uniover_agent/main.py", "source/src/uniover_agent", "uv/uv.exe"],
)
def test_the_elevated_step_refuses_inputs_other_users_can_change(
    inputs: Layout, opened: str
) -> None:
    path = inputs.root / opened
    result = check_arguments(inputs, UNIOVER_TEST_OPEN=str(path))
    assert result == f"failed: '{path}' pode ser alterada por outros usuarios deste PC"


@pytest.mark.parametrize("opened", ["source", "source/src", "uv", "."])
def test_a_protected_input_inside_a_folder_others_can_swap_is_refused(
    inputs: Layout, opened: str
) -> None:
    path = inputs.root if opened == "." else inputs.root / opened
    result = check_arguments(inputs, UNIOVER_TEST_OPEN=str(path))
    assert result == f"failed: '{path}' pode ser trocada por outros usuarios deste PC"


def test_the_folder_holding_uv_refuses_others_creating_files_in_it(inputs: Layout) -> None:
    # Criar um arquivo ao lado do uv (uma DLL que ele carrega) basta para executar codigo elevado.
    path = inputs.root / "uv"
    result = check_arguments(inputs, UNIOVER_TEST_CREATE=str(path))
    assert result == f"failed: '{path}' pode ser alterada por outros usuarios deste PC"


def test_agent_code_other_users_can_read_is_still_accepted(inputs: Layout) -> None:
    path = inputs.root / "source" / "src" / "uniover_agent" / "main.py"
    assert check_arguments(inputs, UNIOVER_TEST_READ=str(path)) == "ok"


def test_a_link_inside_the_agent_code_is_refused(inputs: Layout) -> None:
    outside = inputs.root / "fora"
    outside.mkdir()
    link = inputs.root / "source" / "src" / "uniover_agent" / "extra"
    junction(link, outside)
    assert check_arguments(inputs) == f"failed: '{link}' e um link"


ANCESTORS_HARNESS = r"""
$ErrorActionPreference = 'Stop'
. $env:UNIOVER_TEST_SCRIPT -Action install
foreach ($folder in @(Get-InputAncestors 'C:\a\b\uv.exe')) { Write-Output "CALL $folder" }
Write-Output 'RESULT ok'
"""


def test_the_folders_above_an_input_go_up_to_the_drive_root(tmp_path: Path) -> None:
    calls = run_harness(Layout(tmp_path), ANCESTORS_HARNESS).calls
    assert calls == ["C:\\a\\b", "C:\\a", "C:\\"]
