"""The window that turns the lock on and off (ADR 0042), in Windows PowerShell and never shown.

Real: the calculation, the decision, the window's own controls and handlers, and the step's order.
Stand-ins: elevation, the installed service, showing the window (a person who types) and the two
functions that write the file, which test_install_unlock_step_*.py covers.
"""

import base64
import json
import os
import re
import subprocess
import sys
from functools import cache
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.presence_elevation import powershell_path

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell only")

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "apps" / "agent" / "tools" / "unlock-trust.ps1"
VECTORS = json.loads(
    (ROOT / "contracts/agent/secure-desktop/vectors/unlock-trust.v1.json").read_text("utf-8")
)["vectors"]
ONE, TWO, SAME_KEYS = VECTORS
CODE = TWO["code"]
WRONG = "0000-0000-0000-0000"

HARNESS = r"""
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$root = $env:UNIOVER_TEST_ROOT
$cases = [IO.File]::ReadAllText((Join-Path $root 'cases.json')) | ConvertFrom-Json
. $env:UNIOVER_TEST_SCRIPT -Lock on
$LogFile = Join-Path $root 'step.log'
$Seen = @{}
function Test-Elevated { return $case.fail -ne 'not-elevated' }
function Get-ServicePython {
    if ($case.fail -eq 'no-service') { throw 'no service' }
    return 'python.exe'
}
function Set-UnlockFile([string]$Device, [string[]]$Keys, [scriptblock]$OpenPrelogon) {
    if ($case.fail -eq 'write') { throw 'the write failed' }
    $Seen.set = @{ device = $Device; keys = @($Keys) }
    if ($OpenPrelogon) { $Seen.opens = $true }
    'noise'
}
function Clear-UnlockFile { $Seen.cleared = $true; 'noise' }
function Show-UnlockMessage([string]$Text) { $Seen.messages += @($Text) }
$click = [System.Reflection.BindingFlags]'Instance, NonPublic'
function Get-Texts($Control) {
    $Control.Text
    foreach ($child in $Control.Controls) { Get-Texts $child }
}
function Show-UnlockWindow($Window) {
    $Seen.shown = $true
    $Seen.texts = @(Get-Texts $Window.Form)
    $Seen.visible = $Window.Form.Visible
    if ($Window.Field) {
        $Seen.shortcuts = $Window.Field.ShortcutsEnabled
        $Seen.drop = $Window.Field.AllowDrop
        $Seen.initial = $Window.Field.Text
    }
    $Seen.enabled = @()
    foreach ($text in $case.typed) {
        if ($Window.Form.IsDisposed) { break }
        if ($Window.Field) { $Window.Field.Text = $text }
        $Seen.enabled += @($Window.Confirm.Enabled)
        if (-not $Window.Confirm.Enabled) { continue }
        $method = $Window.Confirm.GetType().GetMethod('OnClick', $click)
        [void]$method.Invoke($Window.Confirm, @([EventArgs]::Empty))
        if ($Window.Status) { $Seen.status = $Window.Status.Text }
    }
    $Seen.closed = $Window.Form.IsDisposed
    $Window.Form.Dispose()
}
$results = foreach ($case in $cases) {
    $Seen.Clear()
    $Seen.messages = @()
    $Device = $case.device; $Keys = $case.keys
    if ($case.lock -eq 'direct') {
        # The decision alone: the window already keeps a longer text from being sent.
        $attempt = New-UnlockAttempt $Device ($Keys -split ',')
        $Seen.accepted = @(foreach ($text in $case.typed) {
            Submit-UnlockCode $attempt $text
            $attempt.Accepted
        })
    } else {
        $Lock = $case.lock
        $PrelogonHandoff = 'pipe'; $PrelogonAgent = $Device
        try { $Seen.exit = Invoke-UnlockTrust } catch { $Seen.error = $_.Exception.Message }
    }
    ConvertTo-Json -InputObject $Seen -Depth 5 -Compress
}
[IO.File]::WriteAllLines((Join-Path $root 'results.jsonl'), [string[]]@($results))
"""

PARAMETERS = r"""
$errors = $null
$parser = [System.Management.Automation.Language.Parser]
$ast = $parser::ParseFile($env:UNIOVER_TEST_SCRIPT, [ref]$null, [ref]$errors)
if ($errors) { throw $errors[0].Message }
$ast.ParamBlock.Parameters | ForEach-Object { $_.Name.VariablePath.UserPath }
"""


def _powershell(folder: Path, text: str) -> str:
    script = folder / "harness.ps1"
    script.write_text(text, encoding="ascii")
    env = {k: v for k, v in os.environ.items() if k.upper() != "PSMODULEPATH"} | {
        "UNIOVER_TEST_ROOT": str(folder),
        "UNIOVER_TEST_SCRIPT": str(SCRIPT),
    }
    flags = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]
    done = subprocess.run(  # noqa: S603 - the system PowerShell with the test's own script
        [str(powershell_path()), *flags, str(script)],
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        env=env,
        check=False,
        timeout=110,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    assert done.returncode == 0, done.stdout + done.stderr
    return done.stdout


def case(
    *typed: str,
    lock: str = "on",
    device: str = TWO["device"],
    keys: list[str] | None = None,
    fail: str = "",
) -> dict[str, Any]:
    joined = ",".join(TWO["keys"] if keys is None else keys)
    return {"typed": typed, "lock": lock, "device": device, "keys": joined, "fail": fail}


def off(*typed: str, **changes: Any) -> dict[str, Any]:
    return case(*typed, lock="off", **{"device": "", "keys": [], **changes})


def _key(size: int = 32) -> str:
    return base64.b64encode(bytes(range(size))).decode()


FIRST, SECOND = TWO["keys"]
SWAPPED_KEY = _key()
# The same 32 bytes in another spelling: the unused bits before the padding are not zero.
LOOSE = _key()[:-2] + chr(ord(_key()[-2]) + 1) + "="

TYPED = {
    "as-shown": CODE,
    "lower": CODE.lower(),
    "no-hyphens": CODE.replace("-", ""),
    "spaces": f" {CODE.replace('-', '  ')} ",
    "loose-hyphens": "G-1B4SVDXEWMQ-W6-43",
}
BAD_VALUES: dict[str, dict[str, Any]] = {
    "device-empty": {"device": ""},
    "device-short": {"device": "pc"},
    "device-long": {"device": "a" * 41},
    "device-upper": {"device": "PC-casa"},
    "device-accent": {"device": "pc-são"},
    "device-kelvin": {"device": "pc-\u212a"},
    "device-space": {"device": "pc casa"},
    "device-edge": {"device": "pc-casa-"},
    "device-newline": {"device": "pc-casa\n"},
    "device-separator": {"device": f"pc-casa\n{FIRST}"},
    "no-key": {"keys": []},
    "three-keys": {"keys": [FIRST, SECOND, SWAPPED_KEY]},
    "31-bytes": {"keys": [_key(31)]},
    "33-bytes": {"keys": [_key(33)]},
    "not-base64": {"keys": ["*" * 44]},
    "loose-base64": {"keys": [LOOSE]},
    "key-space": {"keys": [f"{FIRST} "]},
    "key-newline": {"keys": [f"{FIRST}\n"]},
    "second-bad": {"keys": [FIRST, "x"]},
}
CASES: dict[str, dict[str, Any]] = {
    **{
        f"vector-{i}": case(v["code"], device=v["device"], keys=v["keys"])
        for i, v in enumerate(VECTORS)
    },
    **{f"typed-{name}": case(text) for name, text in TYPED.items()},
    **{f"bad-{name}": case(CODE, **values) for name, values in BAD_VALUES.items()},
    "look-alikes": case(
        ONE["code"].replace("1", "l").replace("0", "o"), device=ONE["device"], keys=ONE["keys"]
    ),
    "look-alike-i": case(ONE["code"].replace("1", "I"), device=ONE["device"], keys=ONE["keys"]),
    "sorted-keys": case(CODE, keys=[SECOND, FIRST]),
    "repeated-key": case(ONE["code"], device=ONE["device"], keys=ONE["keys"] * 2),
    "other-device": case(CODE, device=SAME_KEYS["device"]),
    "other-key": case(CODE, keys=[FIRST, SWAPPED_KEY]),
    "missing-key": case(CODE, keys=[FIRST]),
    "invisible": case(CODE + "\u00ad", CODE[:4] + "\u200b" + CODE[4:]),
    "invisible-direct": case(CODE + "\u00ad", "\u200b" + CODE, CODE, lock="direct"),
    "incomplete": case("", CODE[:-1], CODE + "0"),
    "closed": case(),
    "four-wrong": case(*[WRONG] * 4, CODE),
    "five-wrong": case(*[WRONG] * 5, CODE),
    "not-elevated": case(CODE, fail="not-elevated"),
    "no-service": case(CODE, fail="no-service"),
    "write-fails": case(CODE, fail="write"),
    "access": case(CODE, lock="prelogon-on"),
    "access-closed": case(lock="prelogon-on"),
    "access-five-wrong": case(*[WRONG] * 5, CODE, lock="prelogon-on"),
    "off": off("click"),
    "off-closed": off(),
    "off-device": off("click", device="pc-casa"),
    "off-keys": off("click", keys=[FIRST]),
}


@pytest.fixture(scope="module")
def ran(tmp_path_factory: pytest.TempPathFactory) -> tuple[dict[str, dict[str, Any]], str]:
    """Every case in one PowerShell: what each one did, and all that was printed or logged."""
    folder = tmp_path_factory.mktemp("trust")
    (folder / "cases.json").write_text(json.dumps(list(CASES.values())), encoding="ascii")
    printed = _powershell(folder, HARNESS)
    lines = (folder / "results.jsonl").read_text(encoding="utf-8").splitlines()
    results = [json.loads(line) for line in lines]
    log = (folder / "step.log").read_text(encoding="utf-8")
    assert log
    return dict(zip(CASES, results, strict=True)), printed + log


@pytest.fixture
def results(ran: tuple[dict[str, dict[str, Any]], str]) -> dict[str, dict[str, Any]]:
    return ran[0]


@cache
def _source() -> str:
    return SCRIPT.read_text(encoding="ascii")


@pytest.mark.parametrize("index", range(len(VECTORS)))
def test_the_code_of_the_contract_turns_the_lock_on(
    results: dict[str, dict[str, Any]], index: int
) -> None:
    vector, result = VECTORS[index], results[f"vector-{index}"]
    assert result["exit"] == 0
    assert result["set"] == {"device": vector["device"], "keys": sorted(vector["keys"])}
    assert result["closed"] is True
    assert "cleared" not in result


@pytest.mark.parametrize("name", [*(f"typed-{n}" for n in TYPED), "look-alikes", "look-alike-i"])
def test_the_typing_is_forgiving(results: dict[str, dict[str, Any]], name: str) -> None:
    assert results[name]["exit"] == 0
    assert results[name]["set"]["device"] == CASES[name]["device"]


def test_the_order_and_a_repeated_key_do_not_matter(results: dict[str, dict[str, Any]]) -> None:
    assert results["sorted-keys"]["set"]["keys"] == sorted(TWO["keys"])
    assert results["repeated-key"]["set"]["keys"] == ONE["keys"]


@pytest.mark.parametrize("name", ["other-device", "other-key", "missing-key"])
def test_the_code_of_other_values_writes_nothing(
    results: dict[str, dict[str, Any]], name: str
) -> None:
    assert results[name]["exit"] == 2
    assert "set" not in results[name]
    assert results[name]["status"].endswith("Tentativas que restam: 4")


@pytest.mark.parametrize("name", BAD_VALUES)
def test_values_out_of_format_are_refused_before_the_window(
    results: dict[str, dict[str, Any]], name: str
) -> None:
    result = results[f"bad-{name}"]
    assert result["error"] in {
        "identificador do PC fora do formato",
        "chave publica fora do formato",
        "sao uma ou duas chaves publicas",
    }
    assert "shown" not in result
    assert "set" not in result


def test_five_wrong_codes_close_the_window_and_change_nothing(
    results: dict[str, dict[str, Any]],
) -> None:
    assert results["four-wrong"]["exit"] == 0
    result = results["five-wrong"]
    assert result["exit"] == 2
    assert result["closed"] is True
    assert len(result["enabled"]) == 5
    assert "set" not in result
    assert "nada mudou" in result["messages"][0]


def test_closing_the_window_changes_nothing(results: dict[str, dict[str, Any]]) -> None:
    for name in ("closed", "off-closed"):
        assert results[name]["exit"] == 2
        assert results[name]["messages"] == []
        assert not {"set", "cleared"} & results[name].keys()


def test_the_sign_in_access_has_its_own_text_and_needs_the_same_code(
    results: dict[str, dict[str, Any]],
) -> None:
    result = results["access"]
    assert (result["exit"], result["opens"]) == (0, True)
    assert result["set"] == {"device": TWO["device"], "keys": sorted(TWO["keys"])}
    shown = "\n".join(result["texts"])
    for words in (
        TWO["device"],
        "antes de alguém entrar no Windows, uma conexão confirmada no celular",
        "Toda conta do Windows deste PC deve ter uma senha",
        "digite aqui o código que o celular mostra",
        "Ligar acesso",
    ):
        assert words in shown
    assert "uma senha" not in "\n".join(results["closed"]["texts"])
    assert "opens" not in results["typed-as-shown"]
    for name in ("access-closed", "access-five-wrong"):
        assert results[name]["exit"] == 2
        assert "set" not in results[name]
    assert "o acesso não foi ligado" in results["access-five-wrong"]["messages"][0]


def test_an_incomplete_code_cannot_be_sent(results: dict[str, dict[str, Any]]) -> None:
    assert results["incomplete"]["enabled"] == [False, False, False]
    assert results["incomplete"]["exit"] == 2


def test_an_invisible_character_does_not_match(results: dict[str, dict[str, Any]]) -> None:
    assert results["invisible"]["enabled"] == [False, False]
    assert "set" not in results["invisible"]
    assert results["invisible-direct"]["accepted"] == [False, False, True]


def test_turning_off_warns_and_takes_no_value(results: dict[str, dict[str, Any]]) -> None:
    result = results["off"]
    assert result["exit"] == 0
    assert result["cleared"] is True
    assert "set" not in result
    assert any("vai ser desligada" in text for text in result["texts"])
    for name in ("off-device", "off-keys"):
        assert results[name]["error"] == "desligar nao recebe nenhum valor"
        assert not {"shown", "cleared"} & results[name].keys()


@pytest.mark.parametrize("name", ["not-elevated", "no-service"])
def test_without_elevation_or_the_service_the_window_does_not_open(
    results: dict[str, dict[str, Any]], name: str
) -> None:
    assert "error" in results[name]
    assert "shown" not in results[name]


def test_a_failed_write_is_not_reported_as_on(results: dict[str, dict[str, Any]]) -> None:
    assert results["write-fails"]["error"] == "the write failed"
    assert results["write-fails"]["messages"] == []


def test_the_window_names_the_pc_and_sends_the_person_to_the_phone(
    results: dict[str, dict[str, Any]],
) -> None:
    result = results["closed"]
    shown = "\n".join(result["texts"])
    assert TWO["device"] in shown
    assert "digite aqui o código que o celular mostra" in shown
    assert result["visible"] is False


def test_the_code_only_enters_by_the_keyboard(results: dict[str, dict[str, Any]]) -> None:
    window = results["closed"]
    assert (window["shortcuts"], window["drop"], window["initial"]) == (False, False, "")
    code = "\n".join(line for line in _source().splitlines() if not line.lstrip().startswith("#"))
    # The module path is only written, never read.
    code = code.replace("$env:PSModulePath = ", "")
    inputs = r"\$env:|GetEnvironmentVariable|Clipboard|Read-Host|Get-Content|ReadAll|\$args|\$input"
    assert re.findall(inputs, code, re.IGNORECASE) == []


def test_no_parameter_takes_the_code(tmp_path: Path) -> None:
    # A closed list: a new parameter has to be justified here.
    names = _powershell(tmp_path, PARAMETERS).split()
    # `Prelogon*`: where the sealed credential comes from, whose it is, and the ranges of a VPN.
    prelogon = [f"Prelogon{name}" for name in ("Handoff", "Api", "Agent", "Ranges")]
    assert names == ["Lock", "Device", "Keys", *prelogon, "ServiceWaitSeconds"]
    assert "[CmdletBinding()]" in _source()


def test_no_code_is_shown_printed_or_logged(
    ran: tuple[dict[str, dict[str, Any]], str],
) -> None:
    results, written = ran
    said = [
        text
        for result in results.values()
        for text in (*result.get("texts", []), *result["messages"], result.get("error", ""))
    ]
    everything = "\n".join([written, *said]).upper().replace("-", "")
    for code in (*(vector["code"] for vector in VECTORS), WRONG):
        assert code.replace("-", "") not in everything


# Named like the module of `Test-Path` and `Join-Path`; being loaded only leaves a mark.
OTHER_MODULE = r"""
[IO.File]::WriteAllText($env:UNIOVER_TEST_ROOT + '\loaded', '')
function Test-Path { $false }
function Join-Path($Path, $ChildPath) { [IO.Path]::Combine($Path, $ChildPath) }
"""


def _loads_the_other_module(folder: Path, text: str) -> bool:
    module = folder / "modules" / "Microsoft.PowerShell.Management"
    module.mkdir(parents=True)
    (module / f"{module.name}.psm1").write_text(OTHER_MODULE, encoding="ascii")
    # No command here: the first one has to be the script's own.
    first = "$env:PSModulePath = $env:UNIOVER_TEST_ROOT + '\\modules;' + $PSHOME + '\\Modules'\n"
    _powershell(folder, f"{first}{text}\n")
    return (folder / "loaded").exists()


def test_the_other_module_would_be_loaded(tmp_path: Path) -> None:
    # The control of the next test: without it, a module nobody can load would prove nothing.
    assert _loads_the_other_module(tmp_path, "[void](Join-Path 'a' 'b')")


@pytest.mark.parametrize(
    ("script", "arguments"),
    [
        ("unlock-trust.ps1", "-Lock on"),
        ("install-desktop.ps1", "-Action install"),
        ("install-presence.ps1", "-Action install"),
    ],
)
def test_the_elevated_scripts_only_load_the_modules_of_windows(
    tmp_path: Path, script: str, arguments: str
) -> None:
    # Dot-sourced, as the other tests do: the scripts load each other and define, nothing else runs.
    path = str(SCRIPT.with_name(script)).replace("'", "''")
    assert not _loads_the_other_module(tmp_path, f". '{path}' {arguments}")
