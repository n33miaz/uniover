"""The log says which step of opening a Samsung TV session took the time.

The TV is the local TLS server of the certificate tests, slowed down at one known step.
"""

import asyncio
import logging
import re
import socket
import ssl
import time
from collections.abc import Iterator
from pathlib import Path

import pytest

from uniover_agent.adapters import tv_samsung, tv_samsung_channel
from uniover_agent.adapters.fakes import FakeClock, FakeTvRemote
from uniover_agent.adapters.system_clock import SystemClock
from uniover_agent.adapters.tv_samsung import SamsungTvDriver
from uniover_agent.adapters.tv_samsung_pin import SamsungPin, open_samsung_tls
from uniover_agent.adapters.tv_samsung_steps import OpenSteps
from uniover_agent.core import TvSessionManager
from uniover_agent.core.tv.locator import TvIdentity
from uniover_agent.ports import TvUnreachable

from .support_tv_samsung import FakeSamsungClient, factory, power_on
from .test_tv_samsung_pin import ADDRESS, TOKEN, LocalTv

SESSION_LOG = "uniover_agent.core.tv.session"
TOTAL = re.compile(r"sessão da TV aberta em \d+\.\d\d s")
STEPS = "etapas da abertura da TV em ms: "
TV_NAME = "living-room-name"
SLOW_SECONDS = 0.2
SLOW_MS = 190  # the clock of the machine may round a wait down


class SlowTv(LocalTv):
    """Waits before the WebSocket upgrade or before it says that the channel is open."""

    upgrade_seconds = 0.0
    accept_seconds = 0.0

    def _talk(self, connection: ssl.SSLSocket) -> None:
        # Each part leaves when it is written: the system would hold a small one for some 40 ms.
        connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        request = b""
        while b"\r\n\r\n" not in request and (data := connection.recv(4096)):
            request += data
        head, end, event = self._accept(request).partition(b"\r\n\r\n")
        time.sleep(self.upgrade_seconds)
        connection.sendall(head + end)
        time.sleep(self.accept_seconds)
        connection.sendall(event)
        connection.recv(4096)


@pytest.fixture
def tv(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[SlowTv]:
    local = SlowTv(tmp_path, "tv")

    def open_local(
        _host: str, _port: int, timeout: float | None, steps: OpenSteps | None = None
    ) -> tuple[ssl.SSLSocket, str]:
        return open_samsung_tls("127.0.0.1", local.port, timeout, steps)

    monkeypatch.setattr(tv_samsung_channel, "open_samsung_tls", open_local)
    yield local
    local.close()


def steps_of(caplog: pytest.LogCaptureFixture) -> dict[str, int]:
    """The line right after the total, which keeps its text: a measuring tool reads it."""
    lines = [r.getMessage() for r in caplog.records if r.name == SESSION_LOG]
    at = next(i for i, line in enumerate(lines) if TOTAL.fullmatch(line))
    assert lines[at + 1].startswith(STEPS)
    pairs = (item.split("=") for item in lines[at + 1].removeprefix(STEPS).split(" "))
    return {name: int(value) for name, value in pairs}


async def opened(
    tv: SlowTv,
    caplog: pytest.LogCaptureFixture,
    *,
    info_seconds: float = 0.0,
    liveness_seconds: float = 0.0,
) -> dict[str, int]:
    async def info(_host: str) -> dict[str, object]:
        await asyncio.sleep(info_seconds)
        return {"device": {"type": "Samsung SmartTV", "duid": "uuid:tv-id", "PowerState": "on"}}

    async def alive() -> bool:
        await asyncio.sleep(liveness_seconds)
        return True

    learned: list[TvIdentity] = []
    driver = SamsungTvDriver(
        ADDRESS,
        TOKEN,
        TV_NAME,
        pin=SamsungPin(tv.certificate),
        on_identity=learned.append,
        save_token=lambda _token: None,
    )
    manager = TvSessionManager(SystemClock(), driver, liveness=alive)
    with pytest.MonkeyPatch.context() as patch, caplog.at_level(logging.INFO):
        patch.setattr(tv_samsung, "fetch_samsung_info", info)
        await manager.wake()
        await manager.aclose()
    assert learned
    return steps_of(caplog)


async def test_every_step_of_the_opening_is_in_the_log(
    tv: SlowTv, caplog: pytest.LogCaptureFixture
) -> None:
    tv.hands_out = "renewed-token"
    steps = await opened(tv, caplog)
    assert list(steps) == [
        "tentativas",
        "anteriores",
        "rede",
        "tcp",
        "tls",
        "certificado",
        "websocket",
        "aceite",
        "token",
        "energia",
        "identidade",
        "outros",
    ]
    assert (steps["tentativas"], steps["anteriores"]) == (1, 0)
    # The log of the library is silenced by `silence_noisy_loggers`; this is what the agent writes.
    written = " ".join(r.getMessage() for r in caplog.records if r.name.startswith("uniover_agent"))
    for private in (ADDRESS, "127.0.0.1", TOKEN, "renewed-token", TV_NAME, tv.certificate, "tv-id"):
        assert private not in written


@pytest.mark.parametrize("slow", ["rede", "websocket", "aceite", "energia"])
async def test_the_slow_step_is_the_one_with_the_time(
    tv: SlowTv, caplog: pytest.LogCaptureFixture, slow: str
) -> None:
    tv.upgrade_seconds = SLOW_SECONDS if slow == "websocket" else 0.0
    tv.accept_seconds = SLOW_SECONDS if slow == "aceite" else 0.0
    steps = await opened(
        tv,
        caplog,
        liveness_seconds=SLOW_SECONDS if slow == "rede" else 0.0,
        info_seconds=SLOW_SECONDS if slow == "energia" else 0.0,
    )
    assert steps[slow] >= SLOW_MS
    assert max(steps, key=lambda name: steps[name]) == slow


async def test_the_attempts_before_the_good_one_are_told_apart(
    caplog: pytest.LogCaptureFixture,
) -> None:
    clock = FakeClock()
    client = FakeSamsungClient()
    answers = iter([False, True])

    async def alive() -> bool:
        clock.advance(0.5)
        return next(answers)

    driver = SamsungTvDriver(ADDRESS, TOKEN, TV_NAME, factory=factory(client), fetch_power=power_on)
    manager = TvSessionManager(clock, driver, liveness=alive, backoff=(1.0,))
    with caplog.at_level(logging.INFO):
        await manager.wake()
    steps = steps_of(caplog)
    # 0.5 s without an answer and the fixed 1 s wait come before the attempt that opened it.
    assert (steps["tentativas"], steps["anteriores"], steps["rede"]) == (2, 1500, 500)


async def test_the_steps_of_a_failed_opening_do_not_reach_the_next_one() -> None:
    client = FakeSamsungClient()
    driver = SamsungTvDriver(ADDRESS, TOKEN, TV_NAME, factory=factory(client), fetch_power=power_on)
    driver._save_token = lambda _token: None
    await driver.connect()
    assert [name for name, _ in driver.open_steps] == ["token", "energia"]
    await driver.disconnect()

    def refuse() -> object:
        raise OSError

    client.open = refuse  # type: ignore[method-assign]
    with pytest.raises(TvUnreachable):
        await driver.connect()
    assert driver.open_steps == ()


async def test_a_tv_that_does_not_report_steps_keeps_only_the_total(
    caplog: pytest.LogCaptureFixture,
) -> None:
    manager = TvSessionManager(FakeClock(), FakeTvRemote())
    with caplog.at_level(logging.INFO):
        await manager.wake()
    assert "sessão da TV aberta em 0.00 s" in caplog.messages
    assert STEPS not in caplog.text
