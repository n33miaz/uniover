"""PC screen extra range tests."""

import ipaddress
import json
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters.pc_screen_process import ScreenProcess
from uniover_agent.composition import pc as pc_composition
from uniover_agent.config import ConfigError

from .support_pc_screen_lifecycle import FakeSubprocess, patch_worker_process


async def test_screen_process_sends_the_extra_ranges_to_the_worker(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_proc = FakeSubprocess(stdout_lines=[b'{"sdp": "resposta-sdp"}\n'])
    patch_worker_process(monkeypatch, fake_proc)
    process = ScreenProcess(extra_ranges=(ipaddress.ip_network("100.64.0.0/10"),))
    await process.accept_offer("sdp", "token", 10, 60)
    assert len(fake_proc.stdin.written) == 1
    offer = json.loads(fake_proc.stdin.written[0])
    assert offer["extraRanges"] == ["100.64.0.0/10"]


async def test_screen_process_without_extra_ranges_sends_an_empty_list(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_proc = FakeSubprocess(stdout_lines=[b'{"sdp": "resposta-sdp"}\n'])
    patch_worker_process(monkeypatch, fake_proc)
    process = ScreenProcess()
    await process.accept_offer("sdp", "token", 10, 60)
    offer = json.loads(fake_proc.stdin.written[0])
    assert offer["extraRanges"] == []


def test_composition_passes_the_extra_ranges_to_the_screen_and_the_service(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("sys.platform", "win32")
    unused: Any = SimpleNamespace()
    settings: Any = SimpleNamespace(
        pc_direct_connect_timeout_seconds=10,
        pc_direct_idle_seconds=60,
        pc_direct_max_lifetime_seconds=900,
        pc_direct_api_grace_seconds=30,
        pc_direct_reconcile_seconds=30,
        pc_direct_extra_ranges=["100.64.0.0/10"],
        pc_direct_ice_servers=[],
    )
    service = pc_composition._build_direct(
        settings, unused, None, unused, unused, "agente", unused, None, None, unused
    )
    expected = (ipaddress.ip_network("100.64.0.0/10"),)
    assert service._extra_ranges == expected
    assert service._screen_factory is not None
    screen = service._screen_factory()
    assert isinstance(screen, ScreenProcess)
    assert screen._extra_ranges == expected


def test_composition_refuses_an_invalid_extra_range(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("sys.platform", "win32")
    unused: Any = SimpleNamespace()
    settings: Any = SimpleNamespace(
        pc_direct_connect_timeout_seconds=10,
        pc_direct_idle_seconds=60,
        pc_direct_max_lifetime_seconds=900,
        pc_direct_api_grace_seconds=30,
        pc_direct_reconcile_seconds=30,
        pc_direct_extra_ranges=["8.8.8.0/24"],
        pc_direct_ice_servers=[],
    )
    with pytest.raises(ConfigError):
        pc_composition._build_direct(
            settings, unused, None, unused, unused, "agente", unused, None, None, unused
        )


def test_composition_gives_the_screen_process_the_diagnostic_record(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("sys.platform", "win32")
    unused: Any = SimpleNamespace()
    settings: Any = SimpleNamespace(
        pc_direct_connect_timeout_seconds=10,
        pc_direct_idle_seconds=60,
        pc_direct_max_lifetime_seconds=900,
        pc_direct_api_grace_seconds=30,
        pc_direct_reconcile_seconds=30,
        pc_direct_extra_ranges=[],
        pc_direct_ice_servers=[],
    )

    def record(_kind: str, _severity: str, _detail: str) -> None:
        pass

    service = pc_composition._build_direct(
        settings, unused, None, unused, unused, "agente", unused, None, record, unused
    )

    assert service._screen_factory is not None
    screen = service._screen_factory()
    assert isinstance(screen, ScreenProcess)
    assert screen._record is record
