"""A Android TV só mostra um aviso (código de pareamento, "Permitir depuração USB") enquanto o
celular está na tela de espera (uma concessão viva). Aqui o pareamento e o ADB, com duplos que
contam quantos avisos a TV mostraria (`async_start_pairing` e `adb connect`)."""

import asyncio
import contextlib
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.tv_adb import AdbTv
from uniover_agent.adapters.tv_pairing import pair_tv
from uniover_agent.core import Command, CommandResult, ResultStatus
from uniover_agent.core.tv.pairing import TvPairing
from uniover_agent.core.tv.prompt_lease import PromptGuard, PromptLeases
from uniover_agent.ports import AdbUnauthorized, user_initiated_adb

from .support_adb import CONNECT, FakeAdbRunner
from .test_tv_adb_permission import (
    DEVICE,
    PAIRING,
    UNAUTHORIZED,
    Home,
    instant,
    runner_with,
    script_apps,
    watched,
)

CODE = "A1B2C3"
SCREEN = "permission_screen_required"


class Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def home(tmp_path: Path) -> Home:
    house = Home(tmp_path)
    house.write_key()
    return house


# --- Android TV: o código de pareamento -------------------------------------------------------


class CountingTv:
    """A biblioteca de pareamento: cada `async_start_pairing` é um código na tela da TV."""

    def __init__(self) -> None:
        self.prompts = 0
        self.codes: list[str] = []
        self.closed = 0

    async def async_generate_cert_if_missing(self) -> bool:
        return False

    async def async_start_pairing(self) -> None:
        self.prompts += 1

    async def async_finish_pairing(self, pairing_code: str) -> None:
        self.codes.append(pairing_code)

    def disconnect(self) -> None:
        self.closed += 1


class Phone:
    """O `TvPairing` real sobre o `pair_tv` real, com a TV de contagem e uma concessão manual."""

    def __init__(self, tmp_path: Path, *, lease: bool, leases: bool = True) -> None:
        self.tv = CountingTv()
        self.clock = Clock()
        self.leases = PromptLeases(self.clock)
        if lease:
            self.leases.grant("tela", 30)
        self.paired = 0
        self.asked = 0
        self.tmp_path = tmp_path
        self.service = TvPairing(
            self._run,
            self._paired,
            code_seconds=5,
            step_seconds=2,
            lock_seconds=2,
            leases=self.leases if leases else None,
        )
        self.handle = self.service.handler()

    async def _run(self, ask_code: Callable[[], Awaitable[str]]) -> None:
        async def asking() -> str:
            self.asked += 1
            return await ask_code()

        await pair_tv(
            "10.0.0.4",
            "UniOver",
            self.tmp_path / "tv",
            asking,
            guard=PromptGuard(self.leases),
            factory=lambda *_: self.tv,
        )

    async def _paired(self) -> None:
        self.paired += 1

    async def send(self, code: str | None = None) -> CommandResult:
        body: dict[str, object] = {} if code is None else {"code": code}
        return await self.handle(Command("c-1", "tv.pair.v1", body))


async def test_without_a_lease_no_code_is_shown_or_asked(tmp_path: Path) -> None:
    phone = Phone(tmp_path, lease=False)
    result = await phone.send()
    assert result.status is ResultStatus.REJECTED and result.code == SCREEN
    assert phone.tv.prompts == 0 and phone.asked == 0


async def test_a_service_without_leases_never_prompts(tmp_path: Path) -> None:
    phone = Phone(tmp_path, lease=True, leases=False)
    result = await phone.send()
    assert result.code == SCREEN
    assert phone.tv.prompts == 0


async def test_with_a_lease_the_tv_shows_exactly_one_code(tmp_path: Path) -> None:
    phone = Phone(tmp_path, lease=True)
    result = await phone.send()
    assert result.status is ResultStatus.OK
    assert phone.tv.prompts == 1 and phone.asked == 1
    await phone.service.aclose()


async def test_the_end_of_the_lease_cancels_the_code_still_waited(tmp_path: Path) -> None:
    phone = Phone(tmp_path, lease=True)
    await phone.send()
    phone.leases.grant("tela", 0)
    await asyncio.sleep(0.05)
    result = await phone.send(CODE)
    assert result.status is ResultStatus.FAILED and result.code == SCREEN
    assert phone.tv.codes == [] and phone.paired == 0
    assert phone.tv.closed == 1  # a conexão do pareamento foi fechada
    assert phone.tv.prompts == 1  # e nenhum código novo apareceu


async def test_the_lease_expiring_by_time_cancels_the_code_too(tmp_path: Path) -> None:
    phone = Phone(tmp_path, lease=True)
    await phone.send()
    phone.clock.now = 31.0
    assert not phone.leases.active  # o vencimento por tempo chama o fim da concessão
    await asyncio.sleep(0.05)
    result = await phone.send(CODE)
    assert result.code == SCREEN and phone.tv.codes == []


async def test_a_code_already_submitted_is_never_cut_by_the_end_of_the_lease(
    tmp_path: Path,
) -> None:
    phone = Phone(tmp_path, lease=True)
    gate = asyncio.Event()
    finish = phone.tv.async_finish_pairing

    async def slow_finish(pairing_code: str) -> None:
        await gate.wait()
        await finish(pairing_code)

    phone.tv.async_finish_pairing = slow_finish  # type: ignore[method-assign]
    await phone.send()
    finishing = asyncio.create_task(phone.send(CODE))
    await asyncio.sleep(0.05)
    phone.leases.grant("tela", 0)  # a tela fechou com o código já na TV
    gate.set()
    result = await finishing
    await phone.service.settled()
    assert result.status is ResultStatus.OK
    assert phone.tv.codes == [CODE] and phone.paired == 1


# --- ADB: nenhum `adb connect` sem a permissão provada e sem a concessão ---------------------


def connects(runner: FakeAdbRunner) -> int:
    return runner.calls.count(CONNECT)


def operations(adb: AdbTv) -> dict[str, Callable[[], Awaitable[Any]]]:
    """Uma operação por caminho que usa o canal: pedido, atualização de apps, TV Livre, partida,
    vigia, agenda e ajustes de espera (todos passam pelo mesmo portão `_may_connect`)."""
    return {
        "start-up": adb.connect,
        "apps refresh": adb.list_apps,
        "tv livre install": lambda: adb.install(Path("tv-livre.apk")),
        "watchdog": adb.running_packages,
        "schedule": adb.wake_settings,
        "volume": adb.read_volume,
        "typing": lambda: adb.input_text("a"),
        "open settings": lambda: adb.open_settings("wifi"),
    }


@pytest.mark.parametrize("person", [False, True])
@pytest.mark.parametrize(
    "name",
    [
        "start-up",
        "apps refresh",
        "tv livre install",
        "watchdog",
        "schedule",
        "volume",
        "typing",
        "open settings",
    ],
)
async def test_unproven_permission_without_a_lease_never_connects(
    home: Home, name: str, person: bool
) -> None:
    runner = runner_with(state=UNAUTHORIZED)
    script_apps(runner)
    adb = home.adb(runner, leases=PromptLeases(lambda: 0.0))  # nenhuma concessão
    operation = operations(adb)[name]
    with contextlib.suppress(Exception):
        if person:
            with user_initiated_adb():
                await operation()
        else:
            await operation()
    assert connects(runner) == 0


async def test_unproven_permission_without_leases_at_all_never_connects(home: Home) -> None:
    runner = runner_with(state=UNAUTHORIZED)
    adb = home.adb(runner, leases=None)
    with user_initiated_adb(), pytest.raises(AdbUnauthorized):
        await adb.connect()
    assert connects(runner) == 0


async def test_unproven_permission_with_a_lease_and_a_person_connects_exactly_once(
    home: Home,
) -> None:
    runner = runner_with(state=UNAUTHORIZED)
    adb = home.adb(runner, sleep=instant, **PAIRING)  # `home.leases` tem a concessão viva
    with user_initiated_adb(), pytest.raises(AdbUnauthorized):
        await adb.connect()
    await watched(adb)
    assert connects(runner) == 1


async def test_a_lease_never_lets_an_automatic_path_prompt(home: Home) -> None:
    runner = runner_with(state=UNAUTHORIZED)
    adb = home.adb(runner)  # concessão viva, mas sem pedido da pessoa
    with pytest.raises(AdbUnauthorized):
        await adb.connect()
    assert connects(runner) == 0


@pytest.mark.parametrize("active", [True, False])
async def test_proven_permission_keeps_working_without_a_lease(home: Home, active: bool) -> None:
    authorization = home.verify(settled=True)
    home.active = active
    runner = runner_with(state=DEVICE)
    script_apps(runner)
    adb = home.adb(runner, authorization=authorization, leases=PromptLeases(lambda: 0.0))
    with user_initiated_adb():
        assert await adb.list_apps() == []
    assert connects(runner) == 1  # a pessoa pediu: vale como "usando a TV"; o aviso não existe


async def test_the_acceptance_watch_ends_with_the_lease(home: Home) -> None:
    leases = PromptLeases(lambda: 0.0)
    leases.grant("tela", 30)

    async def lease_ends_then_waits(seconds: float) -> None:
        del seconds
        leases.grant("tela", 0)
        await asyncio.sleep(0)

    runner = runner_with(state=UNAUTHORIZED)
    adb = home.adb(runner, leases=leases, sleep=lease_ends_then_waits, **PAIRING)
    with user_initiated_adb(), pytest.raises(AdbUnauthorized):
        await adb.connect()
    await watched(adb)
    # Nenhuma leitura depois do fim da concessão e a conexão não provada é desfeita.
    assert runner.calls == [CONNECT, runner.calls[1], runner.calls[2]]
    assert runner.calls[2][0] == "disconnect"
    assert connects(runner) == 1
