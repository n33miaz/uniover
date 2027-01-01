"""Quais regras de acesso contam como pasta aberta a outros, e o registro do serviço."""

import sys
from pathlib import Path

import pytest

from tests.support_presence_script import Layout, run_harness

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell só no Windows")

# O registro de verdade, com o Gerenciador de Serviços e o `sc.exe` trocados por falsos que anotam.
REGISTER_HARNESS = r"""
$ErrorActionPreference = 'Stop'
. $env:UNIOVER_TEST_SCRIPT -Action install
$Calls = New-Object System.Collections.Generic.List[string]
function Get-CimInstance { return $null }
function Invoke-CimMethod { $Calls.Add('cim'); return [pscustomobject]@{ ReturnValue = 0 } }
function Invoke-Checked([string]$What, [string]$Exe, [string[]]$Arguments) {
    $Calls.Add('sc ' + ($Arguments -join ' '))
    return ''
}
Register-PresenceService 'C:\pf\python.exe'
foreach ($call in $Calls) { Write-Output "CALL $call" }
Write-Output 'RESULT ok'
"""


TRUST_HARNESS = r"""
$ErrorActionPreference = 'Stop'
. $env:UNIOVER_TEST_SCRIPT -Action install
$path = $env:UNIOVER_TEST_ROOT
$acl = Get-Acl -LiteralPath $path
$acl.SetAccessRuleProtection($true, $false)
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$Rule = 'System.Security.AccessControl.FileSystemAccessRule'
foreach ($sid in @($me, $AdminsSid, $SystemSid)) {
    $acl.AddAccessRule((New-Rule $sid 'FullControl'))
}
(Get-Item -LiteralPath $path -Force).SetAccessControl($acl)
$owners = @($TrustedOwners) + $me.Value
Write-Output ("CALL protected:" + (Test-BroadAccess $path $WriteRights $owners))
$users = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-11')
$inherit = 'ContainerInherit, ObjectInherit'
$inheritOnly = New-Object $Rule($users, 'Modify', $inherit, 'InheritOnly', 'Allow')
$acl.AddAccessRule($inheritOnly)
(Get-Item -LiteralPath $path -Force).SetAccessControl($acl)
Write-Output ("CALL inherit-only:" + (Test-BroadAccess $path $WriteRights $owners))
$create = New-Object $Rule($users, 'CreateDirectories', 'Allow')
$acl.AddAccessRule($create)
(Get-Item -LiteralPath $path -Force).SetAccessControl($acl)
Write-Output ("CALL create-write:" + (Test-BroadAccess $path $WriteRights $owners))
Write-Output ("CALL create-swap:" + (Test-BroadAccess $path $SwapRights $owners))
$acl.AddAccessRule((New-Object $Rule($users, 'Modify', 'Allow')))
(Get-Item -LiteralPath $path -Force).SetAccessControl($acl)
Write-Output ("CALL open:" + (Test-BroadAccess $path $SwapRights $owners))
Write-Output 'RESULT ok'
"""


def test_only_effective_rules_of_broad_groups_count_as_open(tmp_path: Path) -> None:
    folder = tmp_path / "alvo"
    folder.mkdir()
    run = run_harness(Layout(folder), TRUST_HARNESS)
    # Criar uma pasta nova (o que a raiz do disco dá a todos) muda o conteúdo, mas não troca o que
    # já existe: conta dentro do código copiado, não numa pasta acima.
    assert run.calls == [
        "protected:False",
        "inherit-only:False",
        "create-write:True",
        "create-swap:False",
        "open:True",
    ]


# Pasta só do usuário, administradores e SYSTEM, mais "modificar" para `UNIOVER_TEST_SID`.
ALLOWLIST_HARNESS = r"""
$ErrorActionPreference = 'Stop'
. $env:UNIOVER_TEST_SCRIPT -Action install
$path = $env:UNIOVER_TEST_ROOT
$acl = Get-Acl -LiteralPath $path
$acl.SetAccessRuleProtection($true, $false)
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
foreach ($sid in @($me, $AdminsSid, $SystemSid)) {
    $acl.AddAccessRule((New-Rule $sid 'FullControl'))
}
$other = New-Object System.Security.Principal.SecurityIdentifier($env:UNIOVER_TEST_SID)
$Rule = 'System.Security.AccessControl.FileSystemAccessRule'
$acl.AddAccessRule((New-Object $Rule($other, 'Modify', 'Allow')))
(Get-Item -LiteralPath $path -Force).SetAccessControl($acl)
$owners = @($TrustedOwners) + $me.Value
Write-Output ("CALL open:" + (Test-BroadAccess $path $SwapRights $owners))
Write-Output ("CALL counted:" + (Test-BroadAccess $path $SwapRights $owners -Capabilities))
Write-Output 'RESULT ok'
"""


@pytest.mark.parametrize(
    "sid",
    [
        "S-1-5-32-547",  # Power Users
        "S-1-5-21-1000000001-1000000002-1000000003-1001",  # usuário local criado no PC
        "S-1-5-15-1-2-3",  # lembra S-1-15, mas é outra autoridade
    ],
)
def test_any_principal_outside_the_owners_counts_as_open(tmp_path: Path, sid: str) -> None:
    folder = tmp_path / "alvo"
    folder.mkdir()
    run = run_harness(Layout(folder), ALLOWLIST_HARNESS, extra={"UNIOVER_TEST_SID": sid})
    assert run.calls == ["open:True", "counted:True"]


@pytest.mark.parametrize("sid", ["S-1-15-3-1024-1-2-3", "S-1-15-2-1"])
def test_a_capability_sid_only_counts_as_open_when_asked(tmp_path: Path, sid: str) -> None:
    folder = tmp_path / "alvo"
    folder.mkdir()
    run = run_harness(Layout(folder), ALLOWLIST_HARNESS, extra={"UNIOVER_TEST_SID": sid})
    assert run.calls == ["open:False", "counted:True"]


# Um módulo de outro PowerShell que se diz dono do `Get-Acl` e quebra ao carregar, como os do
# PowerShell 7 no Windows PowerShell 5.1.
FOREIGN_MODULE = """@{
    ModuleVersion = '7.0.0.0'
    RootModule = 'Microsoft.PowerShell.Security.psm1'
    FunctionsToExport = @('Get-Acl', 'Set-Acl')
}
"""

MODULES_HARNESS = r"""
$ErrorActionPreference = 'Stop'
. $env:UNIOVER_TEST_SCRIPT -Action install
try {
    Get-Acl -LiteralPath $env:UNIOVER_TEST_ROOT | Out-Null
    $result = 'ok'
} catch {
    $result = 'failed: ' + $_.Exception.Message
}
Write-Output ('CALL ' + $env:PSModulePath)
Write-Output "RESULT $result"
"""


def test_the_module_path_of_a_calling_powershell_7_is_ignored(tmp_path: Path) -> None:
    modules = tmp_path / "pwsh-modules"
    security = modules / "Microsoft.PowerShell.Security"
    security.mkdir(parents=True)
    (security / "Microsoft.PowerShell.Security.psd1").write_text(FOREIGN_MODULE, encoding="ascii")
    (security / "Microsoft.PowerShell.Security.psm1").write_text(
        "throw 'modulo de outro PowerShell'\n", encoding="ascii"
    )
    run = run_harness(Layout(tmp_path), MODULES_HARNESS, extra={"PSModulePath": str(modules)})
    assert run.result == "ok"
    assert str(modules) not in run.calls[0]


def test_a_service_that_stops_with_an_error_is_restarted(tmp_path: Path) -> None:
    # Um erro pego pelo serviço termina em SERVICE_STOPPED com código de saída: sem o
    # `failureflag`, o Windows só reinicia quando o processo cai.
    run = run_harness(Layout(tmp_path), REGISTER_HARNESS)
    assert run.result == "ok"
    assert "sc failureflag UniOverPresence 1" in run.calls
    actions = "restart/60000/restart/60000/restart/300000"
    failure = run.calls.index(f"sc failure UniOverPresence reset= 86400 actions= {actions}")
    assert run.calls.index("sc failureflag UniOverPresence 1") > failure


# Pasta com DACL nula (sem lista de acesso: todos podem tudo), gravada pela API do Windows.
NULL_DACL_HARNESS = r"""
$ErrorActionPreference = 'Stop'
. $env:UNIOVER_TEST_SCRIPT -Action install
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class NullDacl {
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    public static extern uint SetNamedSecurityInfo(string name, int type, uint info,
        IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl);
}
'@
$path = $env:UNIOVER_TEST_ROOT
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$owners = @($TrustedOwners) + $me.Value
# 4 = DACL_SECURITY_INFORMATION; 1 = SE_FILE_OBJECT; ponteiro nulo = DACL nula.
$z = [IntPtr]::Zero
$code = [NullDacl]::SetNamedSecurityInfo($path, 1, 4, $z, $z, $z, $z)
if ($code -ne 0) { throw "SetNamedSecurityInfo: $code" }
$acl = Get-Acl -LiteralPath $path
$form = $acl.GetSecurityDescriptorBinaryForm()
$raw = New-Object System.Security.AccessControl.RawSecurityDescriptor($form, 0)
Write-Output ("CALL null-dacl:" + ($null -eq $raw.DiscretionaryAcl))
Write-Output ("CALL open:" + (Test-BroadAccess $path $SwapRights $owners))
Write-Output 'RESULT ok'
"""


def test_a_null_dacl_counts_as_open_to_everyone(tmp_path: Path) -> None:
    folder = tmp_path / "alvo"
    folder.mkdir()
    run = run_harness(Layout(folder), NULL_DACL_HARNESS)
    assert run.calls == ["null-dacl:True", "open:True"]


# Um `Get-Acl` que não inventa a regra "Todos" para a DACL nula (o .NET do Windows PowerShell
# 5.1 inventa): sem regras para iterar, só a leitura do descritor mostra a pasta aberta.
NULL_DACL_NO_RULES_HARNESS = r"""
$ErrorActionPreference = 'Stop'
. $env:UNIOVER_TEST_SCRIPT -Action install
$sd = New-Object System.Security.AccessControl.RawSecurityDescriptor('O:BAG:BAD:NO_ACCESS_CONTROL')
$bytes = New-Object byte[] $sd.BinaryLength
$sd.GetBinaryForm($bytes, 0)
function Get-Acl {
    param([string]$LiteralPath)
    $fake = [pscustomobject]@{}
    $fake | Add-Member -MemberType ScriptMethod -Name GetAccessRules -Value { @() }
    $form = { , $bytes }.GetNewClosure()
    $fake | Add-Member -MemberType ScriptMethod -Name GetSecurityDescriptorBinaryForm -Value $form
    return $fake
}
Write-Output ("CALL open:" + (Test-BroadAccess 'C:\ignorado' $SwapRights @($TrustedOwners)))
Write-Output 'RESULT ok'
"""


def test_a_null_dacl_is_refused_even_without_rules_to_iterate(tmp_path: Path) -> None:
    run = run_harness(Layout(tmp_path), NULL_DACL_NO_RULES_HARNESS)
    assert run.calls == ["open:True"]
