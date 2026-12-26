"""A remoção devolve os ajustes de energia da instalação, se continuam como ela os deixou.

O `powercfg` é um script falso, a chave do adaptador fica em HKCU e o pedido de administrador é
trocado por uma função. Nada de energia do PC de quem roda os testes muda.
"""

import json
import subprocess
import sys
import uuid
from collections.abc import Iterator
from pathlib import Path

import pytest

from uniover_agent.adapters import installation

from .test_uninstall_windows import POWERSHELL, TOOLS, UNINSTALL

if sys.platform == "win32":
    import winreg

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell só no Windows")

INSTALLER = TOOLS / "install-windows.ps1"
SCHEME = "381b4222-f694-41f0-9685-ff5bb260df2e"
ADAPTER = "{11111111-2222-3333-4444-555555555555}"

FAKE_POWERCFG = r"""
$values = Join-Path $PSScriptRoot 'values.json'
$now = Get-Content -LiteralPath $values -Raw | ConvertFrom-Json
if ($args[0] -eq '/qh') {
    'Power Scheme GUID: __SCHEME__'
    '    Current AC Power Setting Index: 0x{0:x8}' -f [int]$now.($args[3])
    '    Current DC Power Setting Index: 0x00000000'
} elseif ($args[0] -eq '/setacvalueindex') {
    $now.($args[3]) = [int]$args[4]
    $now | ConvertTo-Json | Set-Content -LiteralPath $values
}
exit 0
""".replace("__SCHEME__", SCHEME)

HARNESS = r"""
param($Script, $Base, $PowerFile, $Key, $Elevation)
$ErrorActionPreference = 'Stop'
$text = [System.IO.File]::ReadAllText($Script)
$start = $text.IndexOf('# --- power-record: start ---')
$end = $text.IndexOf('# --- power-record: end ---')
Invoke-Expression $text.Substring($start, $end - $start)
$PowerCfg = $PowerFile
$NetworkClass = $Key
function Start-Process {
    param($FilePath, $Verb, $WindowStyle, [switch]$Wait, [switch]$PassThru, $ArgumentList)
    if ($Elevation -eq 'refused') { throw 'refused' }
    $encoded = $ArgumentList[-1]
    & $FilePath -NoProfile -EncodedCommand $encoded | Out-Null
    [pscustomobject]@{ ExitCode = $LASTEXITCODE }
}
Write-Output ('said:' + [string](Restore-PowerSettings $Base))
"""


class Fake:
    def __init__(self, root: Path) -> None:
        self.base = root / "UniOver"
        (self.base / "runtime").mkdir(parents=True)
        self.record = self.base / "runtime" / "power-previous.json"
        self.powercfg = root / "powercfg.ps1"
        self.powercfg.write_text(FAKE_POWERCFG, encoding="ascii")
        self.values = root / "values.json"
        self.harness = root / "harness.ps1"
        self.harness.write_text(HARNESS, encoding="ascii")
        self.scratch = rf"Software\UniOverPowerTest-{uuid.uuid4().hex}"

    def save(self, adapter: int | None = 0) -> None:
        old = {"scheme": SCHEME, "seconds": 1800}
        record = {
            "standby-timeout-ac": old,
            "hibernate-timeout-ac": {"scheme": SCHEME, "seconds": 10800},
            "adapters": {ADAPTER: adapter},
        }
        self.record.write_text(json.dumps(record), encoding="ascii")

    def now(self, standby: int, hibernate: int) -> None:
        values = {"STANDBYIDLE": standby, "HIBERNATEIDLE": hibernate}
        self.values.write_text(json.dumps(values), encoding="ascii")

    def timeouts(self) -> tuple[int, int]:
        now = json.loads(self.values.read_text(encoding="utf-8-sig"))
        return now["STANDBYIDLE"], now["HIBERNATEIDLE"]

    def run(self, script: Path, elevation: str = "accepted") -> str:
        key = rf"HKCU:\{self.scratch}"
        done = subprocess.run(  # noqa: S603 - programas do sistema, com argumentos do teste
            [
                POWERSHELL,
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(self.harness),
                *[str(script), str(self.base), str(self.powercfg), key, elevation],
            ],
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
def fake(tmp_path: Path) -> Iterator[Fake]:
    pc = Fake(tmp_path)
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, pc.scratch + r"\0001") as key:
        winreg.SetValueEx(key, "NetCfgInstanceId", 0, winreg.REG_SZ, ADAPTER)
        winreg.SetValueEx(key, "PnPCapabilities", 0, winreg.REG_DWORD, 24)
    yield pc
    winreg.DeleteKey(winreg.HKEY_CURRENT_USER, pc.scratch + r"\0001")
    winreg.DeleteKey(winreg.HKEY_CURRENT_USER, pc.scratch)


def adapter_value(pc: Fake) -> int | None:
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, pc.scratch + r"\0001") as key:
        try:
            return int(winreg.QueryValueEx(key, "PnPCapabilities")[0])
        except FileNotFoundError:
            return None


@pytest.mark.parametrize("script", [UNINSTALL, INSTALLER], ids=["uninstaller", "installer"])
@pytest.mark.parametrize("original", [0, None], ids=["value", "absent"])
def test_removal_puts_back_what_the_install_changed(
    fake: Fake, script: Path, original: int | None
) -> None:
    fake.save(original)
    fake.now(0, 0)

    assert fake.run(script) == ""

    assert fake.timeouts() == (1800, 10800)
    assert adapter_value(fake) == original
    assert not fake.record.exists()


def test_a_value_changed_after_the_install_is_left_alone(fake: Fake) -> None:
    fake.save()
    fake.now(600, 0)

    fake.run(UNINSTALL)

    assert fake.timeouts() == (600, 10800)


def test_a_refused_permission_is_said_and_the_record_stays(fake: Fake) -> None:
    fake.save()
    fake.now(0, 0)

    assert "placa de rede" in fake.run(UNINSTALL, "refused")

    assert adapter_value(fake) == 24
    assert fake.record.exists()


def test_an_install_without_a_record_is_told_to_the_person(fake: Fake) -> None:
    fake.now(0, 0)

    assert "sem suspender" in fake.run(UNINSTALL)


def test_the_uninstaller_and_the_installer_carry_the_same_rules() -> None:
    def shared(script: Path) -> str:
        text = script.read_text(encoding="ascii").partition("# --- power-record: start ---")[2]
        text = text.partition("# --- power-record: end ---")[0]
        head, _, rest = text.partition("function Save-PowerRecord")
        return head + rest[rest.index("function Restore-PowerSettings") :] if rest else head

    assert shared(INSTALLER) == shared(UNINSTALL)


def test_the_installer_saves_before_it_asks_for_permission() -> None:
    text = INSTALLER.read_text(encoding="ascii")
    saved = text.index("Save-PowerRecord $base @(")
    asked = text.index("$system = Set-SystemSettings")
    assert saved < asked < text.index("Limit-PowerRecord $base }")


def test_the_agent_saves_the_timeouts_before_changing_them(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    (tmp_path / "runtime").mkdir()
    calls: list[list[str]] = []

    def powercfg(args: list[str], **_kwargs: object) -> subprocess.CompletedProcess[bytes]:
        calls.append(args)
        out = f"GUID: {SCHEME}\n AC: 0x00000708\n DC: 0x00000000\n".encode()
        return subprocess.CompletedProcess(args, 0, out, b"")

    monkeypatch.setattr(installation, "run_hidden", powercfg)

    installation._apply_power_settings(tmp_path)

    saved = json.loads((tmp_path / "runtime" / "power-previous.json").read_text(encoding="utf-8"))
    assert saved["standby-timeout-ac"] == {"scheme": SCHEME, "seconds": 1800}
    assert saved["hibernate-timeout-ac"] == {"scheme": SCHEME, "seconds": 1800}
    assert calls[0][1] == "/qh", "o valor é lido antes da mudança"
