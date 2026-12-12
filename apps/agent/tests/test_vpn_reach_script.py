"""O script test-vpn-reach.ps1 no Windows PowerShell, com os cmdlets de rede trocados por falsos."""

import os
import subprocess
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell só no Windows")

SCRIPT = Path(__file__).resolve().parents[1] / "tools" / "test-vpn-reach.ps1"

# Funções com o nome dos cmdlets valem mais que os cmdlets do módulo; o script é rodado como
# arquivo, então elas são definidas no mesmo escopo por um prólogo carregado antes.
PROLOGUE = r"""
$ErrorActionPreference = 'Stop'
function Get-NetAdapter { param($ErrorAction)
    if ($env:T_ADAPTER -eq '1') {
        [pscustomobject]@{ Name = 'Tailscale'; InterfaceDescription = 'Tailscale Tunnel';
            Status = 'Up'; ifIndex = 7 }
    } }
function Get-NetConnectionProfile { param($InterfaceIndex, $ErrorAction)
    [pscustomobject]@{ NetworkCategory = $env:T_CATEGORY } }
function Get-NetFirewallRule { param($Direction, $Action, $Enabled, $ErrorAction)
    if ($env:T_RULE -eq '1') { [pscustomobject]@{ Name = 'r1' } } }
function Get-NetFirewallPortFilter { param($AssociatedNetFirewallRule, $ErrorAction)
    [pscustomobject]@{ Protocol = 'UDP' } }
function Get-NetFirewallApplicationFilter { param($AssociatedNetFirewallRule, $ErrorAction)
    [pscustomobject]@{ Program = 'C:\uniover\python.exe' } }
& $env:T_SCRIPT -ConfigPath $env:T_CONFIG
exit $LASTEXITCODE
"""


def run(
    tmp_path: Path,
    *,
    adapter: str = "1",
    category: str = "Private",
    rule: str = "1",
    ranges: str | None = "100.64.0.0/10",
) -> subprocess.CompletedProcess[str]:
    config = tmp_path / "agent.toml"
    lines = ['secret_token = "must-not-appear"']
    if ranges is not None:
        lines.append(f'pc_direct_extra_ranges = ["{ranges}"]')
    config.write_text("\n".join(lines), encoding="utf-8")
    prologue = tmp_path / "prologue.ps1"
    prologue.write_text(PROLOGUE, encoding="utf-8")
    env = {
        **os.environ,
        "T_SCRIPT": str(SCRIPT),
        "T_CONFIG": str(config),
        "T_ADAPTER": adapter,
        "T_CATEGORY": category,
        "T_RULE": rule,
        "UNIOVER_PC_DIRECT_EXTRA_RANGES": "",
    }
    return subprocess.run(  # noqa: S603
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-File", str(prologue)],  # noqa: S607
        capture_output=True,
        text=True,
        env=env,
        timeout=120,
        check=False,
    )


def test_passes_when_everything_is_in_place(tmp_path: Path) -> None:
    result = run(tmp_path)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "tailscale_adapter_category: Private" in result.stdout
    assert "pc_direct_extra_ranges: 100.64.0.0/10" in result.stdout
    assert "inbound_udp_rule_for_agent: True" in result.stdout
    assert "RESULT: PASS" in result.stdout


def test_fails_when_adapter_is_public_without_rule(tmp_path: Path) -> None:
    result = run(tmp_path, category="Public", rule="0")
    assert result.returncode == 1
    assert "RESULT: FAIL" in result.stdout


def test_public_adapter_is_fine_with_an_inbound_rule(tmp_path: Path) -> None:
    assert run(tmp_path, category="Public", rule="1").returncode == 0


def test_fails_without_the_range(tmp_path: Path) -> None:
    result = run(tmp_path, ranges=None)
    assert result.returncode == 1
    assert "pc_direct_extra_ranges: (empty)" in result.stdout


def test_fails_without_adapter(tmp_path: Path) -> None:
    result = run(tmp_path, adapter="0")
    assert result.returncode == 1
    assert "tailscale_adapter_category: absent" in result.stdout


def test_prints_no_secret(tmp_path: Path) -> None:
    result = run(tmp_path)
    assert "must-not-appear" not in result.stdout + result.stderr
