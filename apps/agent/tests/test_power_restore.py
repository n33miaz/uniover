"""A remoção devolve os ajustes de energia da instalação, se continuam como ela os deixou.

O `powercfg` é um script falso, a chave da placa de rede fica em HKCU e o pedido de administrador é
trocado por um PowerShell comum. Nada de energia do PC de quem roda os testes muda.
"""

import json
import subprocess
import sys
import uuid
from collections.abc import Iterator
from pathlib import Path

import pytest

from uniover_agent.adapters import installation, power_record

from .support_uninstall_windows import POWERSHELL, REMOVALS, TOOLS, Pc

if sys.platform == "win32":
    import winreg

needs_windows = pytest.mark.skipif(sys.platform != "win32", reason="precisa do Windows")

INSTALLER = TOOLS / "install-windows.ps1"
SCHEME = "381b4222-f694-41f0-9685-ff5bb260df2e"
ADAPTER = "{11111111-2222-3333-4444-555555555555}"

FAKE_POWERCFG = r"""
$values = Join-Path $PSScriptRoot 'values.json'
$now = Get-Content -LiteralPath $values -Raw | ConvertFrom-Json
if ($args[0] -eq '/qh' -and $args[3] -eq 'LIDACTION') {
    'Power Scheme GUID: __SCHEME__'
    '    Current AC Power Setting Index: 0x{0:x8}' -f [int]$now.ac
    '    Current DC Power Setting Index: 0x{0:x8}' -f [int]$now.dc
} elseif ($args[0] -eq '/qh') {
    'Power Scheme GUID: __SCHEME__'
    '    Current AC Power Setting Index: 0x{0:x8}' -f [int]$now.($args[3])
    '    Current DC Power Setting Index: 0x00000000'
} elseif ($args[0] -like '/set*valueindex' -and $args[3] -eq 'LIDACTION') {
    if ($now.broken) { exit 1 }
    $now.($args[0].Substring(4, 2)) = [int]$args[4]
    $now | ConvertTo-Json | Set-Content -LiteralPath $values
} elseif ($args[0] -eq '/setacvalueindex') {
    if ($now.broken) { exit 1 }
    $now.($args[3]) = [int]$args[4]
    $now | ConvertTo-Json | Set-Content -LiteralPath $values
}
exit 0
""".replace("__SCHEME__", SCHEME)

HARNESS = r"""
param($Script, $Anchor, $PowerFile, $Key, $Step)
$ErrorActionPreference = 'Stop'
$parser = [System.Management.Automation.Language.Parser]
$ast = $parser::ParseFile($Script, [ref]$null, [ref]$null)
$kind = [System.Management.Automation.Language.FunctionDefinitionAst]
foreach ($fn in $ast.FindAll({ param($n) $n -is $kind }, $true)) {
    . ([scriptblock]::Create($fn.Extent.Text))
}
$PowerCfg = $PowerFile
$NetworkClass = $Key
function Get-Service { }
function Get-NetFirewallRule { }
function Get-NetAdapter { [pscustomobject]@{ InterfaceGuid = '__ADAPTER__' } }
function Start-Process {
    param($FilePath, $Verb, $WindowStyle, [switch]$Wait, [switch]$PassThru, $ArgumentList)
    if ($Step -eq 'refused') { throw 'refused' }
    & $FilePath -NoProfile -EncodedCommand $ArgumentList[-1] | Out-Null
    [pscustomobject]@{ ExitCode = $LASTEXITCODE }
}
if ($Step -eq 'save') { Save-PowerRecord $Anchor @('power-ac', 'network-card-power'); exit 0 }
if ($Step -eq 'limit') { Limit-PowerRecord $Anchor; exit 0 }
if ($Step -eq 'restore') { Write-Output ('said:' + (Get-AdapterRestore $Anchor)); exit 0 }
$system = Remove-SystemParts -Adapters (Get-AdapterRestore $Anchor)
Write-Output ('said:' + (Restore-PowerSettings $Anchor $system.AdaptersLeft))
""".replace("__ADAPTER__", ADAPTER)


def record(adapter: int | None = 0) -> str:
    return json.dumps(
        {
            "standby-timeout-ac": {"scheme": SCHEME, "seconds": 1800},
            "hibernate-timeout-ac": {"scheme": SCHEME, "seconds": 10800},
            "adapters": {ADAPTER: adapter},
        }
    )


class Power:
    """A stand-in for the power settings of a PC: the timeouts in a file, the adapter in HKCU."""

    def __init__(self, root: Path) -> None:
        self.anchor = root / "UniOver"
        self.anchor.mkdir()
        self.record = self.anchor / "power-previous.json"
        self.powercfg = root / "powercfg.ps1"
        self.powercfg.write_text(FAKE_POWERCFG, encoding="ascii")
        self.values = root / "values.json"
        self.harness = root / "harness.ps1"
        self.harness.write_text(HARNESS, encoding="ascii")
        self.scratch = rf"Software\UniOverPowerTest-{uuid.uuid4().hex}"

    def set(
        self, standby: int, hibernate: int, adapter: int | None, *, broken: bool = False
    ) -> None:
        values = {"STANDBYIDLE": standby, "HIBERNATEIDLE": hibernate, "broken": broken}
        self.values.write_text(json.dumps(values), encoding="ascii")
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, self.scratch + r"\0001") as key:
            winreg.SetValueEx(key, "NetCfgInstanceId", 0, winreg.REG_SZ, ADAPTER)
            if adapter is not None:
                winreg.SetValueEx(key, "PnPCapabilities", 0, winreg.REG_DWORD, adapter)

    def now(self) -> tuple[int, int, int | None]:
        now = json.loads(self.values.read_text(encoding="utf-8-sig"))
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, self.scratch + r"\0001") as key:
            try:
                adapter = int(winreg.QueryValueEx(key, "PnPCapabilities")[0])
            except FileNotFoundError:
                adapter = None
        return now["STANDBYIDLE"], now["HIBERNATEIDLE"], adapter

    def run(self, script: Path, step: str = "accepted") -> str:
        arguments = [script, self.anchor, self.powercfg, rf"HKCU:\{self.scratch}", step]
        start = [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File"]
        done = subprocess.run(  # noqa: S603 - programas do sistema, com argumentos do teste
            [*start, str(self.harness), *map(str, arguments)],
            capture_output=True,
            text=True,
            timeout=120,
            stdin=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW,
            check=False,
        )
        assert done.returncode == 0, done.stdout + done.stderr
        return done.stdout.partition("said:")[2].strip()


@pytest.fixture
def power(tmp_path: Path) -> Iterator[Power]:
    pc = Power(tmp_path)
    winreg.CreateKey(winreg.HKEY_CURRENT_USER, pc.scratch + r"\0001").Close()
    yield pc
    winreg.DeleteKey(winreg.HKEY_CURRENT_USER, pc.scratch + r"\0001")
    winreg.DeleteKey(winreg.HKEY_CURRENT_USER, pc.scratch)


@needs_windows
@REMOVALS
@pytest.mark.parametrize("original", [0, None], ids=["value", "absent"])
def test_removal_puts_back_what_the_install_changed(
    power: Power, script: Path, original: int | None
) -> None:
    power.record.write_text(record(original), encoding="ascii")
    power.set(0, 0, 24)

    assert power.run(script) == ""

    assert power.now() == (1800, 10800, original)
    assert not power.record.exists()


@needs_windows
@REMOVALS
def test_a_value_changed_after_the_install_is_left_alone(power: Power, script: Path) -> None:
    power.record.write_text(record(), encoding="ascii")
    power.set(600, 0, 16)

    assert power.run(script) == ""

    assert power.now() == (600, 10800, 16)


@needs_windows
@REMOVALS
def test_a_refused_permission_is_said_and_the_record_stays(power: Power, script: Path) -> None:
    power.record.write_text(record(), encoding="ascii")
    power.set(0, 0, 24)

    assert "placa de rede continua desligada" in power.run(script, "refused")

    assert power.now() == (1800, 10800, 24)
    assert power.record.exists()


@needs_windows
@REMOVALS
def test_a_timeout_that_does_not_come_back_is_said_and_the_adapter_still_does(
    power: Power, script: Path
) -> None:
    power.record.write_text(record(), encoding="ascii")
    power.set(0, 0, 24, broken=True)

    assert "ficou como o UniOver deixou" in power.run(script)

    assert power.now() == (0, 0, 0)
    assert power.record.exists()


@needs_windows
@REMOVALS
@pytest.mark.parametrize("saved", [None, "{", '{"adapters": []}'], ids=["none", "cut", "empty"])
def test_an_install_without_a_record_is_told_to_the_person(
    power: Power, script: Path, saved: str | None
) -> None:
    if saved is not None:
        power.record.write_text(saved, encoding="ascii")
    power.set(0, 0, 24)

    assert "nunca foi guardado" in power.run(script)

    assert power.now() == (0, 0, 24)


@needs_windows
@REMOVALS
def test_a_saved_adapter_value_in_a_list_is_left_out(power: Power, script: Path) -> None:
    saved = {"adapters": {ADAPTER: [{"x": "y"}]}}
    power.record.write_text(json.dumps(saved), encoding="ascii")
    power.set(0, 0, 24)

    # The text goes into the administrator step: nothing from a list may be in it.
    assert power.run(script, "restore") == ""


@needs_windows
@REMOVALS
def test_removal_puts_the_lid_back_unless_it_changed(power: Power, script: Path) -> None:
    saved = {f"{SCHEME}/{side}": {"before": 1, "set": 0} for side in ("ac", "dc")}
    power.record.write_text(json.dumps({"adapters": {}, "lid": saved}), encoding="ascii")
    power.set(1800, 10800, 0)
    values = json.loads(power.values.read_text(encoding="ascii"))
    # The battery side was changed in Windows after the app asked for "nothing".
    power.values.write_text(json.dumps(values | {"ac": 0, "dc": 2}), encoding="ascii")

    assert power.run(script) == ""

    now = json.loads(power.values.read_text(encoding="utf-8-sig"))
    assert (now["ac"], now["dc"]) == (1, 2)
    assert not power.record.exists()


@needs_windows
def test_a_second_install_keeps_the_saved_lid(power: Power) -> None:
    saved = {f"{SCHEME}/ac": {"before": 1, "set": 0}}
    power.record.write_text(json.dumps({"adapters": {}, "lid": saved}), encoding="ascii")
    power.set(1800, 10800, 0)

    power.run(INSTALLER, "save")
    power.run(INSTALLER, "limit")

    assert json.loads(power.record.read_text(encoding="utf-8"))["lid"] == saved


@needs_windows
@pytest.mark.parametrize("applied", [True, False], ids=["applied", "refused"])
def test_the_install_keeps_only_the_values_it_changed(power: Power, applied: bool) -> None:
    power.set(1800, 10800, 0)
    power.run(INSTALLER, "save")
    if applied:
        power.set(0, 0, 24)
    power.run(INSTALLER, "limit")
    # A second install over the first one finds its own values and keeps the older ones.
    power.run(INSTALLER, "save")
    power.run(INSTALLER, "limit")

    if applied:
        assert json.loads(power.record.read_text(encoding="utf-8")) == json.loads(record())
    else:
        assert not power.record.exists()


@needs_windows
@pytest.mark.parametrize("failure", ["exit 1", "throw 'blocked'"])
def test_a_failure_to_restore_does_not_stop_the_removal(tmp_path: Path, failure: str) -> None:
    pc = Pc(tmp_path)
    (pc.base / "power-previous.json").write_text(record(), encoding="ascii")
    pc.extra = {"UNIOVER_TEST_POWERCFG": failure}

    done = pc.run(force=True)

    assert done.returncode == 0, done.stdout + done.stderr
    assert {"unregister:uniover", "entry-left:False"} <= set(pc.calls())
    assert not pc.base.exists()
    assert "ficou como o UniOver deixou" in done.stdout.partition("AVISO:")[2]


@needs_windows
def test_an_older_install_is_removed_and_the_last_notice_says_what_stays(tmp_path: Path) -> None:
    pc = Pc(tmp_path)
    pc.extra = {"UNIOVER_TEST_POWERCFG": f"'{SCHEME} 0x00000000 0x00000000'; exit 0"}

    done = pc.run(force=True)

    assert done.returncode == 0, done.stdout + done.stderr
    assert not pc.base.exists()
    notice = done.stdout.partition("AVISO:")[2]
    assert "foi removido deste computador" in notice
    assert "nunca foi guardado" in notice


def test_the_installer_saves_before_it_asks_for_permission() -> None:
    text = INSTALLER.read_text(encoding="ascii")
    saved = text.index("Save-PowerRecord $anchor @(")
    asked = text.index("$system = Set-SystemSettings")
    assert saved < asked < text.index("Limit-PowerRecord $anchor }")


def test_the_agent_saves_the_timeouts_it_changes_in_the_fixed_folder(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    root, anchor = tmp_path / "chosen", tmp_path / "UniOver"
    (root / "runtime").mkdir(parents=True)
    anchor.mkdir()
    calls: list[list[str]] = []

    def powercfg(args: list[str], **_kwargs: object) -> subprocess.CompletedProcess[bytes]:
        calls.append(args)
        out = f"GUID: {SCHEME}\n AC: 0x00000708\n DC: 0x00000000\n".encode()
        return subprocess.CompletedProcess(args, 0, out, b"")

    monkeypatch.setattr(installation, "run_hidden", powercfg)
    monkeypatch.setattr(power_record, "run_hidden", powercfg)

    installation._apply_power_settings(root, anchor)

    saved = json.loads((anchor / "power-previous.json").read_text(encoding="utf-8"))
    assert saved["standby-timeout-ac"] == {"scheme": SCHEME, "seconds": 1800}
    assert saved["hibernate-timeout-ac"] == {"scheme": SCHEME, "seconds": 1800}
    assert calls[0][1] == "/qh", "o valor é lido antes da mudança"


@pytest.mark.parametrize(
    "reading",
    [
        OSError("blocked"),
        subprocess.TimeoutExpired("powercfg", 20),
        (1, f"GUID: {SCHEME}\n AC: 0x00000708\n DC: 0x00000000\n"),
        (0, " AC: 0x00000708\n DC: 0x00000000\n"),
        (0, f"GUID: {SCHEME}\n AC: 0x00000708\n"),
    ],
    ids=["cannot-start", "timeout", "exit-code", "no-plan", "one-value"],
)
def test_an_unreadable_timeout_is_changed_but_not_saved(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, reading: Exception | tuple[int, str]
) -> None:
    root, anchor = tmp_path / "chosen", tmp_path / "UniOver"
    (root / "runtime").mkdir(parents=True)
    anchor.mkdir()
    changed: list[str] = []

    def powercfg(args: list[str], **_kwargs: object) -> subprocess.CompletedProcess[bytes]:
        if args[1] == "/change":
            changed.append(args[2])
            return subprocess.CompletedProcess(args, 0, b"", b"")
        if isinstance(reading, Exception):
            raise reading
        return subprocess.CompletedProcess(args, reading[0], reading[1].encode(), b"")

    monkeypatch.setattr(installation, "run_hidden", powercfg)
    monkeypatch.setattr(power_record, "run_hidden", powercfg)

    installation._apply_power_settings(root, anchor)

    assert changed == ["standby-timeout-ac", "hibernate-timeout-ac"]
    assert not (anchor / "power-previous.json").exists()
