"""The tray tooltip names the viewing device, only for its own viewing."""

import asyncio
import mmap
from collections.abc import Callable
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from uniover_agent.adapters import pc_screen_presence, pc_screen_worker
from uniover_agent.adapters.pc_screen_presence import TrayBeat, screen_indicator
from uniover_agent.adapters.pc_screen_worker import Offer, ScreenSession, Viewing
from uniover_agent.adapters.tray_status import read_tray_inputs
from uniover_agent.core.tray_model import view_of

from .support_pc_screen_tray import WORKER, windows_only
from .test_pc_screen_stop_notice import worker_offer


@windows_only
async def test_the_tray_tooltip_names_the_viewing_device(
    monkeypatch: pytest.MonkeyPatch, live_tray: TrayBeat
) -> None:
    viewing = "a" * 32
    offered = worker_offer(
        viewing=viewing, deviceName="  Celular do " + chr(0x202E) + "escritório\n "
    )
    titles: list[str] = []

    def read_pipe(
        loop: asyncio.AbstractEventLoop,
        raw: asyncio.Future[bytes],
        _closed: asyncio.Event,
        *_: object,
    ) -> None:
        loop.call_soon_threadsafe(raw.set_result, offered)

    async def show(
        _session: ScreenSession,
        _offer: Offer,
        _closed: asyncio.Event,
        _reply: Callable[[dict[str, str]], None],
        indicator: Viewing,
    ) -> None:
        async with indicator():
            view = view_of(read_tray_inputs(datetime.now(UTC)))
            assert view.screen_session == viewing
            titles.append(view.title)

    monkeypatch.setattr(pc_screen_worker, "_read_pipe", read_pipe)
    monkeypatch.setattr(
        f"{WORKER}.ctypes",
        SimpleNamespace(windll=SimpleNamespace(user32=Mock()), c_void_p=lambda value: value),
    )
    monkeypatch.setattr(ScreenSession, "run", show)

    await pc_screen_worker.main()

    assert titles == ["uniover: tela vista por Celular do escritório"]
    assert not read_tray_inputs(datetime.now(UTC)).screen_session


@windows_only
@pytest.mark.usefixtures("live_tray")
async def test_a_name_with_only_control_characters_keeps_the_generic_tooltip() -> None:
    async with screen_indicator("b" * 32, device_name="\n\u202e\x07 \t"):
        current = read_tray_inputs(datetime.now(UTC))
        assert current.screen_session == "b" * 32
        assert current.screen_device_name is None
        assert view_of(current).title == "uniover: um aparelho está vendo a tela"


@windows_only
@pytest.mark.usefixtures("live_tray")
async def test_the_device_name_belongs_only_to_its_viewing() -> None:
    async with screen_indicator("c" * 32, device_name="Celular da sala"):
        assert pc_screen_presence.viewing_device_name("c" * 32) == "Celular da sala"
        assert pc_screen_presence.viewing_device_name("d" * 32) is None
    assert pc_screen_presence.viewing_device_name("c" * 32) is None


@windows_only
@pytest.mark.usefixtures("live_tray")
async def test_a_renewal_without_a_name_clears_the_name_a_reader_still_holds() -> None:
    viewing = "f" * 32
    async with screen_indicator(viewing, device_name="Celular da sala"):
        # Um leitor com o mapeamento aberto o mantém vivo entre as duas sessões.
        held = mmap.mmap(
            -1,
            pc_screen_presence._NAME_BYTES,
            tagname=f"{pc_screen_presence._namespace()}.Viewer.{viewing}",
        )
    try:
        async with screen_indicator(viewing, device_name=None):
            assert pc_screen_presence.viewing_device_name(viewing) is None
    finally:
        held.close()


@windows_only
@pytest.mark.usefixtures("private_screen_names")
@pytest.mark.parametrize("raw", [b"\xff\xfe\x00", b"\x00Celular", b"\x1b\x07\x00"])
def test_an_unreadable_published_name_counts_as_no_name(
    monkeypatch: pytest.MonkeyPatch, raw: bytes
) -> None:
    monkeypatch.setattr(pc_screen_presence, "_read_mapping", lambda _kernel, _name, _size: raw)

    assert pc_screen_presence.viewing_device_name("e" * 32) is None
