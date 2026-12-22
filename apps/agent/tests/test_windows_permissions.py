"""The Windows grants of the installer come from `tools/windows-permissions.json`.

The consent steps of `Invoke-AutomaticInstall` and the elevated script run for real in Windows
PowerShell 5.1, but every command that would reach the system (firewall, power, network adapter,
registry, download, elevation) is a stand-in that only records the call.
"""

import copy
import html
import json
import os
import re
import subprocess
import sys
import zipfile
from pathlib import Path
from typing import Any

import pytest

AGENT = Path(__file__).resolve().parents[1]
INSTALLER = AGENT / "tools" / "install-windows.ps1"
MANIFEST = AGENT / "tools" / "windows-permissions.json"
POWERSHELL = str(
    Path(os.environ.get("SystemRoot", r"C:\Windows"))
    / "System32/WindowsPowerShell/v1.0/powershell.exe"
)
SHIPPED: dict[str, Any] = json.loads(MANIFEST.read_text(encoding="utf-8"))
IDS = [grant["id"] for grant in SHIPPED["grants"]]
TEXTS = {grant["id"]: grant["text"] for grant in SHIPPED["grants"]}
# What each grant does to the (recorded) system.
CALLS = {
    "power-ac": ["power standby-timeout-ac 0", "power hibernate-timeout-ac 0"],
    "network-card-power": ["network card"],
    "tv-discovery-firewall": ["rule UniOver-SSDP-In"],
    "direct-channel-firewall": ["rule UniOver-Direct"],
}
needs_windows = pytest.mark.skipif(sys.platform != "win32", reason="needs Windows PowerShell")

HARNESS = r"""
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$cases = [IO.File]::ReadAllText($env:UNIOVER_TEST_CASE, [Text.Encoding]::UTF8) | ConvertFrom-Json
$parser = [System.Management.Automation.Language.Parser]
$ast = $parser::ParseFile($env:UNIOVER_TEST_INSTALLER, [ref]$null, [ref]$null)
$kind = [System.Management.Automation.Language.FunctionDefinitionAst]
$wanted = @('Set-SystemSettings', 'Get-GrantManifest', 'Read-WindowsGrants', 'Get-ConsentText')
foreach ($fn in $ast.FindAll({ param($n) $n -is $kind -and $wanted -contains $n.Name }, $true)) {
    . ([scriptblock]::Create($fn.Extent.Text))
}
$list = @($ast.EndBlock.Statements | Where-Object { $_.Extent.Text -like '$windowsGrants =*' })
. ([scriptblock]::Create($list[0].Extent.Text))
# The consent part of the automatic install, as written there: from the list to the elevated step.
$name = 'Invoke-AutomaticInstall'
$install = $ast.Find({ param($n) $n -is $kind -and $n.Name -eq $name }, $true)
$lines = @($install.Body.EndBlock.Statements | ForEach-Object { $_.Extent.Text })
$first = $last = -1
for ($i = 0; $i -lt $lines.Count; $i++) {
    if ($lines[$i] -like '$grants =*') { $first = $i }
    if ($lines[$i] -like '$system =*') { $last = $i }
}
if ($first -lt 0 -or $last -lt $first) { throw 'consent steps not found' }
$consentSteps = [scriptblock]::Create(($lines[$first..$last] -join "`n") + "`n" + '$system')

function Write-InstallLog([string]$Message) { $script:log += $Message }
function Show-Step($Step, $Message) { $script:pages += $Message }
function Invoke-NetworkStep($What, $Failure, $Attempt) { & $Attempt $true }
function Invoke-WebRequest {
    param([switch]$UseBasicParsing, $TimeoutSec, $Uri)
    $script:asked += [string]$Uri
    if ($null -eq $case.manifest) { throw 'not found' }
    $bytes = [Text.Encoding]::UTF8.GetBytes($case.manifest)
    [pscustomobject]@{ RawContentStream = New-Object IO.MemoryStream(, $bytes) }
}
function New-Item { }
function Find-Uv { 'uv' }
function Find-AgentPython { $script:calls += 'python'; 'C:\agent\python.exe' }
function Test-PowerCfg {
    $script:calls += "power $($args[1]) $($args[2])"
    $global:LASTEXITCODE = 0
}
function Get-NetAdapter {
    param([switch]$Physical, $ErrorAction)
    $script:calls += 'network card'
}
function Set-ItemProperty { throw 'the registry must not be reached' }
function Get-NetFirewallRule {
    param($Name, $Direction, $Action, $ErrorAction)
    $script:rules | Where-Object { $Name -and $_ -eq $Name } |
        ForEach-Object { [pscustomobject]@{ Name = $_ } }
}
function Remove-NetFirewallRule {
    param([Parameter(ValueFromPipeline)]$Rule)
    process { $script:rules = @($script:rules | Where-Object { $_ -ne $Rule.Name }) }
}
function New-NetFirewallRule {
    param($Name, $DisplayName, $Direction, $Protocol, $LocalPort, $Program, $Action, $Profile,
        $RemoteAddress, $ErrorAction)
    $script:rules += $Name
    $script:calls += 'rule ' + ($Name -replace '-UDP-In-.*$', '')
}
function Start-Process {
    param($FilePath, $Verb, $WindowStyle, [switch]$Wait, [switch]$PassThru, $ArgumentList)
    $script:prompts++
    $text = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($ArgumentList[-1]))
    $script:elevated += $text
    $safe = $text -replace '(?m)^\$powercfg = .*$', '$$powercfg = "Test-PowerCfg"'
    $safe = $safe -replace 'exit \$failed', '$failed'
    if ($safe -eq $text -or $safe -match "powercfg\.exe'") { throw 'stand-ins not applied' }
    [pscustomobject]@{ ExitCode = [int](& ([scriptblock]::Create($safe)) | Select-Object -Last 1) }
}

$results = @{}
foreach ($case in $cases) {
    $script:log = @(); $script:pages = @(); $script:calls = @(); $script:rules = @()
    $script:asked = @(); $script:elevated = @(); $script:prompts = 0
    $base = 'unused'; $Ref = 'develop'; $Package = $case.package
    $said = @()
    for ($round = 0; $round -lt $case.rounds; $round++) {
        if ($case.direct) { $said += Set-SystemSettings 'C:\agent\python.exe' @($case.direct) }
        else { $said += . $consentSteps }
    }
    $results[$case.name] = @{ log = $script:log; pages = $script:pages; calls = $script:calls
        rules = $script:rules; asked = $script:asked; elevated = $script:elevated
        prompts = $script:prompts; said = $said }
}
$results | ConvertTo-Json -Depth 4 -Compress
"""


def _manifest(**changes: dict[str, Any]) -> dict[str, Any]:
    """The shipped manifest with fields of some grants changed (`power_ac={"enabled": False}`)."""
    changed = copy.deepcopy(SHIPPED)
    for grant in changed["grants"]:
        grant.update(changes.get(grant["id"].replace("-", "_"), {}))
    return changed


def _with(*extra: Any) -> dict[str, Any]:
    return {"grants": [*SHIPPED["grants"], *extra]}


EVIL = "x'; $script:calls += 'injected'; '"
BROKEN: dict[str, Any] = {
    "not-json": "{",
    "blank": "",
    "no-list": {},
    "empty-list": {"grants": []},
    "entry-without-id": _with({"text": "x"}),
    "repeated": _with(SHIPPED["grants"][0]),
    "blank-text": _manifest(power_ac={"text": " "}),
    "enabled-as-text": _manifest(power_ac={"enabled": "false"}),
    "not-administrator": _manifest(power_ac={"administrator": False}),
}
MANIFESTS: dict[str, Any] = {
    "shipped": SHIPPED,
    "twice": SHIPPED,
    "missing": None,
    "unknown": _with({"id": EVIL, "text": "calc", "administrator": True, "enabled": True}),
    "wrong-case": _with({"id": "Power-AC", "text": "x", "administrator": True}),
    "removed": {"grants": SHIPPED["grants"][1:]},
    "default-on": {
        "grants": [{k: v for k, v in g.items() if k != "enabled"} for g in SHIPPED["grants"]]
    },
    "markup": _manifest(power_ac={"text": "<script>"}),
    "all-off": _manifest(**{i.replace("-", "_"): {"enabled": False} for i in IDS}),
    **{f"off-{i}": _manifest(**{i.replace("-", "_"): {"enabled": False}}) for i in IDS},
    **{f"broken-{name}": value for name, value in BROKEN.items()},
}


@pytest.fixture(scope="module")
def results(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Any]:
    """Every case in one PowerShell: starting it costs more than all the cases together."""
    folder = tmp_path_factory.mktemp("permissions")
    package = folder / "agent.zip"
    with zipfile.ZipFile(package, "w") as bundle:
        off = json.dumps(_manifest(power_ac={"enabled": False}), ensure_ascii=False)
        bundle.writestr("uniover-abc/apps/agent/tools/windows-permissions.json", off)
    old_package = folder / "old.zip"
    with zipfile.ZipFile(old_package, "w") as bundle:
        bundle.writestr("uniover-abc/apps/agent/pyproject.toml", "")
    cases: list[dict[str, Any]] = [
        {
            "name": name,
            "manifest": value if isinstance(value, str | None) else json.dumps(value),
            "rounds": 2 if name == "twice" else 1,
        }
        for name, value in MANIFESTS.items()
    ]
    cases += [
        {"name": "package", "package": str(package), "rounds": 1},
        {"name": "old-package", "package": str(old_package), "rounds": 1},
        {"name": "direct-unknown", "direct": ["tv-discovery-firewall", EVIL], "rounds": 1},
    ]
    spec = folder / "cases.json"
    spec.write_text(json.dumps(cases), encoding="utf-8")
    script = folder / "harness.ps1"
    script.write_text(HARNESS, encoding="ascii")
    done = subprocess.run(  # noqa: S603 - system PowerShell with stand-ins
        [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
        env={
            **os.environ,
            "UNIOVER_TEST_CASE": str(spec),
            "UNIOVER_TEST_INSTALLER": str(INSTALLER),
        },
        capture_output=True,
        encoding="utf-8",
        timeout=60,
        stdin=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        check=False,
    )
    assert done.returncode == 0, done.stderr
    found: dict[str, Any] = json.loads(done.stdout)
    return found


def _check(result: dict[str, Any], ids: list[str]) -> None:
    """The page lists exactly `ids` and the elevated step applied exactly the same ones."""
    page = html.unescape(result["pages"][-1])
    assert [i for i in IDS if TEXTS[i] in page] == ids
    calls = [call for call in result["calls"] if call != "python"]
    assert calls == [call for i in ids for call in CALLS[i]]
    assert result["prompts"] == 1


def test_the_manifest_and_every_closed_list_have_the_same_grants() -> None:
    script = INSTALLER.read_text(encoding="ascii")
    quoted = r"'([^']*)'"
    default = re.search(r"\[string\[\]\]\$Grants = @\((.*?)\)", script)
    known = re.search(r"(?m)^\$known = @\((.*?)\)", script)
    texts = re.search(r"(?ms)^\$windowsGrants = \[ordered\]@\{\n(.*?)^\}", script)
    assert default
    assert known
    assert texts
    assert re.findall(quoted, default[1]) == IDS
    assert re.findall(quoted, known[1]) == IDS
    fallback = dict(re.findall(quoted + " = " + quoted, texts[1]))
    assert {key: html.unescape(value) for key, value in fallback.items()} == TEXTS
    elevated = script[script.index("$elevated = @'") : script.index("\nexit $failed")]
    assert re.findall(r"\$grants -ccontains " + quoted, elevated) == IDS


def test_every_grant_of_the_manifest_is_complete_and_on() -> None:
    assert len(set(IDS)) == len(IDS)
    for grant in SHIPPED["grants"]:
        assert set(grant) == {"id", "text", "administrator", "enabled"}
        assert re.fullmatch(r"[a-z]+(-[a-z]+)*", grant["id"])
        assert grant["text"] == grant["text"].strip() != ""
        assert grant["administrator"] is True
        assert grant["enabled"] is True


@needs_windows
def test_the_shipped_manifest_is_listed_and_applied_whole(results: dict[str, Any]) -> None:
    _check(results["shipped"], IDS)
    assert results["shipped"]["log"] == []
    assert results["shipped"]["said"] == ["Energia, rede e firewall ajustados para o agente."]
    path = MANIFEST.relative_to(AGENT.parents[1]).as_posix()
    address = f"https://raw.githubusercontent.com/n33miaz/uniover/develop/{path}"
    assert results["shipped"]["asked"] == [address]
    _check(results["default-on"], IDS)


@needs_windows
@pytest.mark.parametrize("grant", IDS)
def test_a_disabled_grant_is_neither_listed_nor_applied(
    results: dict[str, Any], grant: str
) -> None:
    result = results[f"off-{grant}"]
    _check(result, [i for i in IDS if i != grant])
    assert ("python" in result["calls"]) is (grant != "direct-channel-firewall")
    assert result["log"] == []


@needs_windows
def test_without_any_grant_windows_asks_nothing(results: dict[str, Any]) -> None:
    result = results["all-off"]
    assert result["prompts"] == 0
    assert result["calls"] == []
    assert not any("sua permiss" in page or "Aceite" in page for page in result["pages"])


@needs_windows
def test_an_unknown_grant_is_refused_and_logged(results: dict[str, Any]) -> None:
    for name in ("unknown", "wrong-case"):
        _check(results[name], IDS)
        assert len(results[name]["log"]) == 1
        assert "Permissao desconhecida recusada" in results[name]["log"][0]
    assert "calc" not in "".join(results["unknown"]["pages"] + results["unknown"]["elevated"])


@needs_windows
def test_the_elevated_step_refuses_an_unknown_grant_by_itself(results: dict[str, Any]) -> None:
    result = results["direct-unknown"]
    assert result["calls"] == CALLS["tv-discovery-firewall"]
    assert "codigo 16" in result["log"][0]


@needs_windows
def test_a_grant_out_of_the_manifest_is_not_applied_unseen(results: dict[str, Any]) -> None:
    _check(results["removed"], IDS[1:])


@needs_windows
@pytest.mark.parametrize("name", ["missing", "old-package", *(f"broken-{key}" for key in BROKEN)])
def test_without_a_good_manifest_everything_applies_and_the_log_says_so(
    results: dict[str, Any], name: str
) -> None:
    _check(results[name], IDS)
    assert len(results[name]["log"]) == 1
    assert "usando a lista padrao" in results[name]["log"][0]


@needs_windows
def test_the_package_of_the_installer_brings_the_manifest(results: dict[str, Any]) -> None:
    _check(results["package"], IDS[1:])
    assert results["package"]["asked"] == []
    assert results["package"]["log"] == []


@needs_windows
def test_running_twice_leaves_one_rule_of_each(results: dict[str, Any]) -> None:
    result = results["twice"]
    assert result["prompts"] == 2
    assert len(result["rules"]) == len(set(result["rules"])) == 2
    assert result["log"] == []


@needs_windows
def test_only_fixed_ids_reach_the_elevated_step(results: dict[str, Any]) -> None:
    (elevated,) = results["shipped"]["elevated"]
    assert f"'{','.join(IDS)}' -split ','" in elevated
    assert not any(text in elevated for text in TEXTS.values())
    page = results["markup"]["pages"][-1]
    assert "&lt;script&gt;" in page
    assert "<script>" not in page
    # Windows refuses a command line over 32767 characters; the script goes as UTF-16 in base64.
    assert len(elevated) * 2 * 4 / 3 < 30000
