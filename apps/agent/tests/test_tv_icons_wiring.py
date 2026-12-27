"""`compose_icons` sozinho: quando não há o que ligar e quando os ícones esperam."""

from collections.abc import Callable
from pathlib import Path

import pytest

from uniover_agent.adapters.android_tools import ToolWatch
from uniover_agent.adapters.fakes import FakeClock, FakeTvAdb, FakeTvRemote
from uniover_agent.composition import tv_icons
from uniover_agent.config import Settings
from uniover_agent.core import AppIconPublisher

from .test_tv_composition import TV_HOST, make_tv, pair_fake_tv


def use_watch(monkeypatch: pytest.MonkeyPatch, watch: ToolWatch) -> None:
    monkeypatch.setattr(tv_icons, "aapt2_watch", lambda *_args, **_kwargs: watch)


def test_without_the_tool_and_without_a_download_nothing_is_wired(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pair_fake_tv(monkeypatch, FakeTvRemote())
    use_watch(monkeypatch, ToolWatch("aapt2", lambda: None))
    settings = Settings(tv_host=TV_HOST)
    setup = make_tv(settings)
    assert setup is not None
    before = list(setup.background)
    icons = tv_icons.compose_icons(setup, settings, FakeTvAdb(), FakeClock())  # type: ignore[arg-type]
    assert icons is None
    assert setup.background == before


def test_the_icons_wait_for_the_tool_and_for_the_focus_mode(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    pair_fake_tv(monkeypatch, FakeTvRemote())
    tool = tmp_path / "aapt2.exe"
    now = 0.0

    async def install() -> Path:
        return tool

    watch = ToolWatch(
        "aapt2", lambda: tool if tool.exists() else None, install, monotonic=lambda: now
    )
    use_watch(monkeypatch, watch)
    gates: list[Callable[[], bool]] = []

    def spy(*args: object, **kwargs: object) -> AppIconPublisher:
        gates.append(kwargs["is_paused"])  # type: ignore[arg-type]
        return AppIconPublisher(*args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(tv_icons, "AppIconPublisher", spy)
    settings = Settings(tv_host=TV_HOST, icons_dir=str(tmp_path / "icones"))
    setup = make_tv(settings)
    assert setup is not None
    focus = False
    icons = tv_icons.compose_icons(
        setup,
        settings,
        FakeTvAdb(),  # type: ignore[arg-type]
        FakeClock(),
        lambda: focus,
    )
    assert icons is not None
    assert setup.background[-2:] == [icons.run, watch.run]
    (paused,) = gates
    assert paused()
    tool.write_text("x")
    now = 3600.0
    assert not paused()
    focus = True
    assert paused()
