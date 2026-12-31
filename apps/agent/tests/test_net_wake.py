"""Acordar um vizinho da rede local a pedido da API (`net.wake.v1`)."""

import json
import logging
import socket
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import wol
from uniover_agent.adapters.fakes import FakeClock, FakeSecretStore, FakeTransport
from uniover_agent.adapters.local_networks import LocalInterface
from uniover_agent.composition.connection import build_remote_care
from uniover_agent.composition.connection_capabilities import API_LISTED_CAPABILITIES
from uniover_agent.config import Settings
from uniover_agent.core import Accepted, Command, EnvelopeFactory, EnvelopeGate, ResultStatus
from uniover_agent.core.net_wake import (
    INVALID_MAC,
    NET_WAKE_CAPABILITY,
    NET_WAKE_TYPE,
    NO_LOCAL_NETWORK,
    RATE_LIMITED,
    WAKE_FAILED,
    WINDOW_SECONDS,
    HourlyLimit,
    net_wake_capabilities,
    net_wake_handler,
)
from uniover_agent.core.process_message import MAINTENANCE_TYPES

from .support import AGENT_ID, envelope

MAC = "02:00:5E:10:A0:7C"


class RecordingSend:
    def __init__(self, networks: int = 1, error: OSError | None = None) -> None:
        self.networks = networks
        self.error = error
        self.macs: list[str] = []

    async def __call__(self, mac: str) -> int:
        self.macs.append(mac)
        if self.error is not None:
            raise self.error
        return self.networks


def wake(mac: object, command_id: str = "c1") -> Command:
    return Command(command_id, NET_WAKE_TYPE, {"mac": mac})


def limit(per_hour: int = 6, clock: FakeClock | None = None) -> HourlyLimit:
    return HourlyLimit(per_hour, (clock or FakeClock()).monotonic)


async def test_a_valid_request_sends_the_packet_and_never_logs_the_whole_mac(
    caplog: pytest.LogCaptureFixture,
) -> None:
    send = RecordingSend(networks=2)
    caplog.set_level(logging.DEBUG)
    result = await net_wake_handler(send, limit())(wake(MAC))
    assert result.status is ResultStatus.OK
    assert send.macs == ["02:00:5e:10:a0:7c"]
    assert "02:00:5e" not in caplog.text.lower()
    assert "**:**:**:**:**:7c" in caplog.text


async def test_the_hyphen_form_is_accepted_and_normalized() -> None:
    send = RecordingSend()
    result = await net_wake_handler(send, limit())(wake("02-00-5E-10-A0-7C"))
    assert result.status is ResultStatus.OK
    assert send.macs == ["02:00:5e:10:a0:7c"]


@pytest.mark.parametrize(
    "mac",
    [
        "ff:ff:ff:ff:ff:ff",
        "00:00:00:00:00:00",
        "01:00:5e:00:00:fb",
        "33:33:00:00:00:01",
        "02:00:5e:10:a0",
        "02:00:5e:10:a0:7c:01",
        "02:00:5e:10:a0:zz",
        "0200.5e10.a07c",
        "",
        None,
        42,
    ],
)
async def test_an_invalid_mac_is_refused_without_sending(mac: object) -> None:
    send = RecordingSend()
    result = await net_wake_handler(send, limit())(wake(mac))
    assert result.status is ResultStatus.REJECTED
    assert result.code == INVALID_MAC
    assert send.macs == []


def test_the_contract_refuses_a_malformed_mac_and_any_address_field() -> None:
    gate = EnvelopeGate(AGENT_ID)

    def check(body: dict[str, Any]) -> bool:
        return isinstance(gate.check_inbound(json.dumps(envelope(NET_WAKE_TYPE, body))), Accepted)

    assert check({"mac": MAC})
    assert not check({"mac": "02:00:5e:10:a0"})
    assert not check({"mac": "02-00-5e-10-a0-7c"})
    assert not check({"mac": MAC, "host": "192.168.0.20"})
    assert not check({})


async def test_the_hourly_limit_covers_every_mac_and_frees_up_after_the_window() -> None:
    clock = FakeClock()
    send = RecordingSend()
    handle = net_wake_handler(send, limit(per_hour=2, clock=clock))
    assert (await handle(wake(MAC, "c1"))).status is ResultStatus.OK
    clock.advance(60)
    assert (await handle(wake("02:00:5e:10:a0:7d", "c2"))).status is ResultStatus.OK
    refused = await handle(wake("02:00:5e:10:a0:7e", "c3"))
    assert refused.status is ResultStatus.REJECTED
    assert refused.code == RATE_LIMITED
    assert len(send.macs) == 2
    clock.advance(WINDOW_SECONDS - 60)
    assert (await handle(wake(MAC, "c4"))).status is ResultStatus.OK
    assert (await handle(wake(MAC, "c5"))).code == RATE_LIMITED
    clock.advance(60)
    assert (await handle(wake(MAC, "c6"))).status is ResultStatus.OK


async def test_an_invalid_mac_does_not_use_up_the_limit() -> None:
    send = RecordingSend()
    handle = net_wake_handler(send, limit(per_hour=1))
    assert (await handle(wake("ff:ff:ff:ff:ff:ff"))).code == INVALID_MAC
    assert (await handle(wake(MAC))).status is ResultStatus.OK


async def test_no_local_network_and_a_failed_send_have_their_own_codes() -> None:
    nowhere = await net_wake_handler(RecordingSend(networks=0), limit())(wake(MAC))
    assert (nowhere.status, nowhere.code) == (ResultStatus.FAILED, NO_LOCAL_NETWORK)
    broken = RecordingSend(error=OSError("rede"))
    failed = await net_wake_handler(broken, limit())(wake(MAC))
    assert (failed.status, failed.code) == (ResultStatus.FAILED, WAKE_FAILED)


async def test_a_failed_send_uses_a_slot_and_the_next_one_recovers() -> None:
    clock = FakeClock()
    send = RecordingSend(error=OSError("rede"))
    handle = net_wake_handler(send, limit(per_hour=2, clock=clock))
    assert (await handle(wake(MAC, "c1"))).code == WAKE_FAILED
    send.error = None
    assert (await handle(wake(MAC, "c2"))).status is ResultStatus.OK
    assert (await handle(wake(MAC, "c3"))).code == RATE_LIMITED
    assert len(send.macs) == 2
    clock.advance(WINDOW_SECONDS)
    assert (await handle(wake(MAC, "c4"))).status is ResultStatus.OK
    assert len(send.macs) == 3


def test_the_capability_goes_only_when_enabled_and_listed_by_the_api() -> None:
    assert NET_WAKE_CAPABILITY in API_LISTED_CAPABILITIES
    listed = {NET_WAKE_CAPABILITY}.__contains__
    assert net_wake_capabilities(enabled=True, api_supports=listed) == (NET_WAKE_CAPABILITY,)
    assert net_wake_capabilities(enabled=True, api_supports=lambda _c: False) == ()
    assert net_wake_capabilities(enabled=False, api_supports=listed) == ()


def test_the_request_runs_in_the_maintenance_lane() -> None:
    assert NET_WAKE_TYPE in MAINTENANCE_TYPES


@pytest.mark.parametrize("enabled", [True, False])
def test_the_handler_exists_only_with_the_option_on(
    enabled: bool, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("UNIOVER_HOME", str(tmp_path))
    settings = Settings(net_wake=enabled)
    care = build_remote_care(
        settings,
        FakeTransport(),
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), FakeClock()),
        FakeSecretStore(),
        AGENT_ID,
    )
    assert (NET_WAKE_TYPE in care) is enabled


def test_the_hourly_limit_setting_is_bounded() -> None:
    assert Settings().net_wake_per_hour == 6
    with pytest.raises(ValueError, match="net_wake_per_hour"):
        Settings(net_wake_per_hour=0)


class RecordingSocket:
    def __init__(self, sent: list[tuple[str, str, int]], failing: set[str]) -> None:
        self.sent = sent
        self.failing = failing
        self.source = ""

    def __enter__(self) -> RecordingSocket:
        return self

    def __exit__(self, *_exc: object) -> None:
        return None

    def setsockopt(self, *_args: object) -> None:
        return None

    def bind(self, address: tuple[str, int]) -> None:
        if address[0] in self.failing:
            raise OSError("placa sem rede")
        self.source = address[0]

    def sendto(self, payload: bytes, target: tuple[str, int]) -> None:
        assert payload == wol.magic_packet(MAC)
        self.sent.append((self.source, target[0], target[1]))


def fake_sockets(
    monkeypatch: pytest.MonkeyPatch, failing: set[str] | None = None
) -> list[tuple[str, str, int]]:
    sent: list[tuple[str, str, int]] = []
    monkeypatch.setattr(wol, "_new_socket", lambda: RecordingSocket(sent, failing or set()))
    return sent


async def test_the_packet_only_goes_to_the_broadcast_of_each_local_network(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sent = fake_sockets(monkeypatch)
    interfaces = [LocalInterface("192.168.0.10", 24), LocalInterface("172.20.10.3", 28)]
    assert await wol.send_wake_to_local_networks(MAC, lambda: interfaces) == 2
    assert {(source, target) for source, target, _port in sent} == {
        ("192.168.0.10", "192.168.0.255"),
        ("192.168.0.10", "255.255.255.255"),
        ("172.20.10.3", "172.20.10.15"),
        ("172.20.10.3", "255.255.255.255"),
    }
    assert {port for _source, _target, port in sent} == set(wol.WOL_PORTS)


async def test_a_failing_card_does_not_stop_the_others_and_none_means_no_network(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sent = fake_sockets(monkeypatch, failing={"192.168.0.10"})
    interfaces = [LocalInterface("192.168.0.10", 24), LocalInterface("10.0.0.5", 24)]
    assert await wol.send_wake_to_local_networks(MAC, lambda: interfaces) == 1
    assert {source for source, _target, _port in sent} == {"10.0.0.5"}
    assert await wol.send_wake_to_local_networks(MAC, lambda: []) == 0
    assert await wol.send_wake_to_local_networks(MAC, lambda: None) == 0
    with pytest.raises(OSError, match="placa sem rede"):
        await wol.send_wake_to_local_networks(MAC, lambda: interfaces[:1])


def test_the_real_socket_is_a_udp_one() -> None:
    with wol._new_socket() as sock:
        assert sock.type == socket.SOCK_DGRAM
