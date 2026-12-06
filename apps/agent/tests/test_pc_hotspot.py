"""Consulta do hotspot móvel do Windows: só leitura, desligada por padrão, sem dado da rede.

Nenhum teste inicia o PowerShell: o executor do script é um dublê (e a guarda do `conftest`
reprova quem chegar ao de verdade).
"""

import json
import subprocess
import sys
from typing import Any

import pytest

from uniover_agent.adapters import pc_hotspot_windows
from uniover_agent.adapters.pc_hotspot_windows import WindowsHotspotProbe, parse_hotspot_status
from uniover_agent.composition.pc import hotspot_probe
from uniover_agent.config import Settings
from uniover_agent.ports.pc import PcUnsupported
from uniover_agent.ports.pc_hotspot import (
    CAPABILITY_ENABLED,
    CAPABILITY_GROUP_POLICY,
    CAPABILITY_HARDWARE,
    CAPABILITY_NO_UPLINK,
    CAPABILITY_UNKNOWN,
    MAX_HOTSPOT_CLIENTS,
    STATE_OFF,
    STATE_ON,
    STATE_UNKNOWN,
    UPLINK_CELLULAR,
    UPLINK_NONE,
    UPLINK_OTHER,
    UPLINK_WIFI,
    HotspotStatus,
)

ENV = "UNIOVER_PC_HOTSPOT"

# O que o Windows devolveu num PC com cabo de rede e o hotspot desligado.
CABLED_OFF: dict[str, Any] = {
    "capability": "Enabled",
    "wlan": False,
    "wwan": False,
    "cost": "Unrestricted",
    "roaming": False,
    "state": "Off",
    "clients": 0,
    "maxClients": 8,
}


def answer(data: object, code: int = 0) -> WindowsHotspotProbe:
    return WindowsHotspotProbe(run=lambda: (code, json.dumps(data)))


def test_cabled_pc_with_the_hotspot_off() -> None:
    status = answer(CABLED_OFF).read()

    assert status == HotspotStatus(
        CAPABILITY_ENABLED, state=STATE_OFF, uplink=UPLINK_OTHER, clients=0, max_clients=8
    )
    assert status.available


def test_hotspot_on_over_wifi_with_one_client() -> None:
    data = {**CABLED_OFF, "wlan": True, "state": "On", "clients": 1}

    status = answer(data).read()

    assert (status.state, status.uplink, status.clients) == (STATE_ON, UPLINK_WIFI, 1)


@pytest.mark.parametrize(
    ("cost", "roaming", "metered"),
    [
        ("Unrestricted", False, False),
        ("Unknown", False, False),
        ("Fixed", False, True),
        ("Variable", False, True),
        ("Unrestricted", True, True),
    ],
)
def test_metered_uplink(cost: str, roaming: bool, metered: bool) -> None:
    data = {**CABLED_OFF, "wwan": True, "cost": cost, "roaming": roaming}

    status = answer(data).read()

    assert status.uplink == UPLINK_CELLULAR
    assert status.metered is metered


def test_without_internet_there_is_nothing_to_share() -> None:
    status = answer({"capability": "NoUplink"}).read()

    assert status == HotspotStatus(CAPABILITY_NO_UPLINK, uplink=UPLINK_NONE)
    assert not status.available


@pytest.mark.parametrize(
    ("raw", "capability"),
    [
        ("DisabledByGroupPolicy", CAPABILITY_GROUP_POLICY),
        ("DisabledByHardwareLimitation", CAPABILITY_HARDWARE),
        ("DisabledDueToUnknownCause", CAPABILITY_UNKNOWN),
        ("SomethingWindowsAddsLater", CAPABILITY_UNKNOWN),
    ],
)
def test_blocked_capability_has_no_state(raw: str, capability: str) -> None:
    data = {"capability": raw, "wlan": False, "wwan": False, "cost": "Unrestricted"}

    status = answer(data).read()

    assert (status.capability, status.state, status.clients) == (capability, STATE_UNKNOWN, 0)
    assert not status.available


@pytest.mark.parametrize(
    ("clients", "expected"),
    [(-1, 0), (MAX_HOTSPOT_CLIENTS + 1, MAX_HOTSPOT_CLIENTS), ("3", 0), (True, 0), (None, 0)],
)
def test_client_count_stays_in_bounds(clients: object, expected: int) -> None:
    status = answer({**CABLED_OFF, "clients": clients, "maxClients": clients}).read()

    assert (status.clients, status.max_clients) == (expected, expected)


def test_unknown_state_name_is_unknown() -> None:
    assert answer({**CABLED_OFF, "state": "Sleeping"}).read().state == STATE_UNKNOWN
    assert answer({**CABLED_OFF, "state": 1}).read().state == STATE_UNKNOWN


@pytest.mark.parametrize("output", ["", "não é json", "[]", '{"state": "On"}', '{"capability": 1}'])
def test_malformed_output_is_an_error(output: str) -> None:
    with pytest.raises(OSError, match="não devolveu"):
        parse_hotspot_status(output)


def test_failed_script_is_an_error() -> None:
    with pytest.raises(OSError, match="código 1"):
        answer(CABLED_OFF, code=1).read()


def test_script_only_reads_and_never_touches_the_network_name_or_password() -> None:
    script = pc_hotspot_windows._SCRIPT

    for forbidden in (
        "GetCurrentAccessPointConfiguration",
        "ConfigureAccessPoint",
        "StartTethering",
        "StopTethering",
        "Passphrase",
        "Ssid",
        "ProfileName",
    ):
        assert forbidden not in script
    assert "GetTetheringCapabilityFromConnectionProfile" in script


def test_script_runs_hidden_and_bounded(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[list[str], dict[str, Any]]] = []

    def fake_run(args: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        calls.append((args, kwargs))
        return subprocess.CompletedProcess(args, 0, stdout=json.dumps(CABLED_OFF), stderr="")

    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setenv("SystemRoot", "C:\\Windows")
    monkeypatch.setattr(pc_hotspot_windows, "run_hidden", fake_run)

    assert WindowsHotspotProbe().read().available

    [(args, kwargs)] = calls
    assert args[0].endswith("powershell.exe")
    assert "-NoProfile" in args
    assert "-NonInteractive" in args
    assert args[-2] == "-EncodedCommand"
    assert kwargs["timeout"] > 0


def test_script_past_its_deadline_is_an_error(monkeypatch: pytest.MonkeyPatch) -> None:
    def slow_run(args: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        raise subprocess.TimeoutExpired(args, kwargs["timeout"])

    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setenv("SystemRoot", "C:\\Windows")
    monkeypatch.setattr(pc_hotspot_windows, "run_hidden", slow_run)

    with pytest.raises(OSError, match="prazo"):
        WindowsHotspotProbe().read()


def test_outside_windows_the_query_is_unsupported(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "linux")

    with pytest.raises(PcUnsupported):
        WindowsHotspotProbe().read()


def test_query_is_off_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(ENV, raising=False)
    settings = Settings()

    assert settings.pc_hotspot is False
    assert hotspot_probe(settings, platform="win32") is None


def test_query_exists_only_when_turned_on_in_windows(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(ENV, "1")
    settings = Settings()

    assert isinstance(hotspot_probe(settings, platform="win32"), WindowsHotspotProbe)
    assert hotspot_probe(settings, platform="linux") is None
