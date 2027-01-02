"""Ícones dos apps: publicação em `tv.apps.v2` e ligação com a lista."""

import base64
import logging
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTvAdb, FakeTvRemote
from uniover_agent.core import (
    AppEntry,
    Command,
    EnvelopeFactory,
    EnvelopeGate,
    ResultStatus,
    TvApps,
    TvSessionManager,
    TvState,
    tv_apps_refresh_handler,
)
from uniover_agent.core.envelopes import serialized_size
from uniover_agent.core.tv.icon_badging import MAX_ICON_BYTES
from uniover_agent.core.tv.icons import MAX_ENVELOPE_BYTES
from uniover_agent.ports import (
    AdbTimeout,
    AdbUnreachable,
    AppIcon,
    IconToolError,
    LaunchableApp,
    TransportError,
)

from .support import AGENT_ID
from .support_icons import png_bytes
from .support_tv_icons import (
    BASE,
    CINEVS,
    CINEVS_ICON,
    ICON_BIG,
    PLAYER,
    PLAYER_BASE,
    Pub,
    Rig,
    entries,
    icon_of,
)

# `test_tv_apps_gentle.py` importa estes nomes daqui.
__all__ = ["Pub", "Rig", "entries"]


@pytest.fixture
def rig(tmp_path: Path) -> Rig:
    return Rig(tmp_path)


# --- publicação ---------------------------------------------------------------------------------


async def test_icons_are_published_one_message_per_pulled_app_and_the_list_is_always_complete(
    rig: Rig,
) -> None:
    pub = Pub(rig)
    pub.publisher.request(entries())
    await pub.settle()
    first, second = pub.v2()
    for message in (first, second):
        assert message["target"] == "api"
        assert message["correlationId"] is None
        assert [a["package"] for a in message["body"]["apps"]] == [CINEVS, PLAYER]
    assert [icon_of(a) for a in first["body"]["apps"]] == [CINEVS_ICON, None]
    assert [icon_of(a) for a in second["body"]["apps"]] == [None, ICON_BIG]
    assert first["body"]["apps"][0]["icon"]["mime"] == "image/webp"
    # Um respiro antes de cada APK (nada de rajada contra a TV, que tem pouca memória).
    assert pub.clock.sleeps == [0.25, 0.25]
    assert rig.scratch.leftovers() == []


async def test_cached_icons_go_out_first_in_a_single_message_without_pulling(rig: Rig) -> None:
    rig.cache.entries[(CINEVS, 50)] = AppIcon("image/webp", CINEVS_ICON)
    rig.cache.entries[(PLAYER, 7)] = AppIcon("image/png", ICON_BIG)
    pub = Pub(rig)
    pub.publisher.request(entries())
    await pub.settle()
    (message,) = pub.v2()
    assert [icon_of(a) for a in message["body"]["apps"]] == [CINEVS_ICON, ICON_BIG]
    assert rig.source.pulled == []
    assert pub.clock.sleeps == []


async def test_a_second_request_resends_from_the_cache_and_never_downloads_again(
    rig: Rig,
) -> None:
    pub = Pub(rig)
    pub.publisher.request(entries())
    await pub.settle()
    pulled = list(rig.source.pulled)
    pub.transport.sent.clear()
    pub.publisher.request(entries())  # outro refresh (ou outra conexão com a API)
    await pub.settle()
    (message,) = pub.v2()
    assert [icon_of(a) for a in message["body"]["apps"]] == [CINEVS_ICON, ICON_BIG]
    assert rig.source.pulled == pulled


async def test_an_app_with_no_usable_image_stays_in_the_list_without_the_icon_field(
    rig: Rig,
) -> None:
    for key in rig.cinevs_members():
        del rig.inspector.members[key]
    pub = Pub(rig)
    pub.publisher.request(entries())
    await pub.settle()
    (message,) = pub.v2()
    first_app = message["body"]["apps"][0]
    assert first_app == {"package": CINEVS, "label": "CineVS"}
    # Marcado como "sem ícone" no cache: a próxima lista não baixa o APK de novo.
    assert rig.cache.entries[(CINEVS, 50)] is None


async def test_every_message_stays_under_the_transport_limit(rig: Rig) -> None:
    # Dez apps com ícones perto do teto de 32 KB: não cabem todos numa mensagem de 64 KB.
    apps: list[AppEntry] = []
    for index in range(10):
        package = f"com.exemplo.app{index}"
        apps.append(AppEntry(package, f"App {index}"))
        rig.cache.entries[(package, 1)] = AppIcon(
            "image/png", png_bytes(pad_to=MAX_ICON_BYTES - index)
        )
        rig.source.versions[package] = 1
    pub = Pub(rig)
    pub.publisher.request(apps)
    await pub.settle()
    messages = pub.v2()
    assert len(messages) > 1
    assert all(serialized_size(m) <= MAX_ENVELOPE_BYTES for m in messages)
    assert MAX_ENVELOPE_BYTES < 64 * 1024
    delivered = {a["package"] for m in messages for a in m["body"]["apps"] if "icon" in a}
    assert delivered == {a.package for a in apps}
    # Cada ícone sai uma única vez.
    sent_icons = [a["package"] for m in messages for a in m["body"]["apps"] if "icon" in a]
    assert len(sent_icons) == len(set(sent_icons)) == 10


async def test_nothing_is_pulled_while_the_session_is_not_hot_and_it_resumes_when_hot(
    rig: Rig,
) -> None:
    pub = Pub(rig, hot=False)
    pub.publisher.request(entries())
    await pub.settle()
    assert rig.source.pulled == []
    assert pub.v2() == []
    pub.hot = True
    pub.publisher.on_state(TvState("on", None, None, "hot"))
    await pub.settle()
    assert len(pub.v2()) == 2


async def test_nothing_is_pulled_during_focus_and_it_resumes_when_focus_ends(rig: Rig) -> None:
    pub = Pub(rig)
    pub.paused = True
    asked: list[str] = []
    original = rig.source.package_versions

    async def counting() -> dict[str, int]:
        asked.append("versions")
        return await original()

    rig.source.package_versions = counting  # type: ignore[method-assign]
    pub.publisher.request(entries())
    await pub.settle()
    assert rig.source.pulled == []
    assert asked == []
    assert pub.v2() == []

    pub.paused = False
    pub.publisher.resume()
    await pub.settle()
    assert len(pub.v2()) == 2


async def test_focus_that_starts_between_two_apks_stops_before_the_next_one(rig: Rig) -> None:
    pub = Pub(rig)
    real_sleep = pub.publisher._sleep

    async def sleep_then_focus(seconds: float) -> None:
        await real_sleep(seconds)
        pub.paused = True

    pub.publisher._sleep = sleep_then_focus
    pub.publisher.request(entries())
    await pub.settle()
    assert len(rig.source.pulled) == 0

    pub.paused = False
    pub.publisher._sleep = real_sleep
    pub.publisher.resume()
    await pub.settle()
    assert len(pub.v2()) == 2


async def test_resume_does_nothing_when_nothing_was_left_unfinished(rig: Rig) -> None:
    pub = Pub(rig)
    pub.publisher.request(entries())
    await pub.settle()
    pub.transport.sent.clear()
    pub.publisher.resume()
    await pub.settle()
    assert pub.v2() == []


async def test_a_state_change_does_not_trigger_work_when_nothing_is_unfinished(rig: Rig) -> None:
    pub = Pub(rig)
    pub.publisher.request(entries())
    await pub.settle()
    pub.transport.sent.clear()
    pub.publisher.on_state(TvState("on", None, None, "hot"))
    await pub.settle()
    assert pub.v2() == []


async def test_a_tv_that_stops_answering_ends_the_pass_and_resumes_later(rig: Rig) -> None:
    rig.source.errors[CINEVS] = AdbUnreachable("a conexão ADB com a TV caiu")
    pub = Pub(rig)
    pub.publisher.request(entries())
    await pub.settle()
    assert pub.v2() == []
    assert rig.source.pulled == []  # parou no primeiro: o segundo nem foi tentado
    del rig.source.errors[CINEVS]
    pub.publisher.on_state(TvState("on", None, None, "hot"))
    await pub.settle()
    assert len(pub.v2()) == 2


async def test_a_failing_app_does_not_block_the_others(
    rig: Rig, caplog: pytest.LogCaptureFixture
) -> None:
    rig.source.errors[CINEVS] = AdbTimeout("a TV demorou demais para responder ao ADB")
    pub = Pub(rig)
    with caplog.at_level(logging.DEBUG):
        pub.publisher.request(entries())
        await pub.settle()
    (message,) = pub.v2()
    assert [icon_of(a) for a in message["body"]["apps"]] == [None, ICON_BIG]
    assert CINEVS in caplog.text
    # O conteúdo da imagem nunca vai ao registro.
    assert base64.b64encode(ICON_BIG).decode() not in caplog.text


async def test_a_version_listing_failure_leaves_icons_for_later(rig: Rig) -> None:
    rig.source.version_error = AdbUnreachable("x")
    pub = Pub(rig)
    pub.publisher.request(entries())
    await pub.settle()
    assert pub.v2() == []
    rig.source.version_error = None
    pub.publisher.on_state(TvState("on", None, None, "hot"))
    await pub.settle()
    assert len(pub.v2()) == 2


async def test_a_broken_aapt_for_one_app_is_logged_and_the_next_app_is_tried(rig: Rig) -> None:
    rig.inspector.badging_error = IconToolError("o aapt2 não conseguiu ler o APK")
    pub = Pub(rig)
    pub.publisher.request(entries())
    await pub.settle()
    assert pub.v2() == []
    assert rig.source.pulled == [BASE, PLAYER_BASE]


async def test_a_new_list_requested_in_the_middle_restarts_with_the_new_list(rig: Rig) -> None:
    pub = Pub(rig)
    original = rig.resolver.resolve
    calls: list[str] = []

    async def spying(package: str, version: int | None) -> AppIcon | None:
        calls.append(package)
        if package == CINEVS:
            pub.publisher.request([AppEntry(PLAYER, "Player")])
        return await original(package, version)

    rig.resolver.resolve = spying  # type: ignore[method-assign]
    pub.publisher.request(entries())
    await pub.settle()
    # O CineVS terminou; a lista nova (só o Player) fez o laço recomeçar sem o resto da antiga.
    assert calls.count(PLAYER) == 1
    last = pub.v2()[-1]
    assert [a["package"] for a in last["body"]["apps"]] == [PLAYER]
    assert icon_of(last["body"]["apps"][0]) == ICON_BIG


async def test_a_transport_failure_is_swallowed_and_the_icons_are_sent_again_on_the_next_request(
    rig: Rig,
) -> None:
    pub = Pub(rig)
    failures = {"left": 2}
    real_send = pub.transport.send

    async def flaky(message: dict[str, Any]) -> None:
        if failures["left"]:
            failures["left"] -= 1
            raise TransportError("canal fechado")
        await real_send(message)

    pub.transport.send = flaky  # type: ignore[method-assign]
    pub.publisher.request(entries())
    await pub.settle()
    assert pub.v2() == []
    pub.publisher.request(entries())
    await pub.settle()
    (message,) = pub.v2()
    assert [icon_of(a) for a in message["body"]["apps"]] == [CINEVS_ICON, ICON_BIG]


async def test_an_unexpected_error_in_the_background_task_does_not_kill_it(
    rig: Rig, caplog: pytest.LogCaptureFixture
) -> None:
    pub = Pub(rig)
    boom = {"left": 1}
    original = rig.source.package_versions

    async def versions() -> dict[str, int]:
        if boom["left"]:
            boom["left"] -= 1
            raise RuntimeError("falha inesperada")
        return await original()

    rig.source.package_versions = versions  # type: ignore[method-assign]
    pub.publisher.request(entries())
    with caplog.at_level(logging.ERROR):
        await pub.settle()
    assert "ícones" in caplog.text
    pub.publisher.on_state(TvState("on", None, None, "hot"))
    await pub.settle()
    assert len(pub.v2()) == 2


# --- ligação com a lista (`tv.apps.v1` sempre primeiro) ------------------------------------------


class ListEnv:
    def __init__(self, rig: Rig) -> None:
        self.rig = rig
        self.clock = FakeClock()
        self.manager = TvSessionManager(self.clock, FakeTvRemote())
        self.adb = FakeTvAdb(
            [
                LaunchableApp(CINEVS, ".ui.LoginActivity", user_installed=True),
                LaunchableApp(PLAYER, ".Main", user_installed=True),
            ]
        )
        self.pub = Pub(rig)
        self.transport = self.pub.transport
        envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), self.clock)
        self.apps = TvApps(self.manager, self.adb, self.transport, envelopes, self.pub.publisher)
        self.refresh = tv_apps_refresh_handler(self.apps)


async def test_the_list_without_icons_is_published_first_and_the_refresh_answers_at_once(
    rig: Rig,
) -> None:
    env = ListEnv(rig)
    result = await env.refresh(Command("0192f1e4-0000-7000-8000-000000000001", "x", {}))
    assert result.status is ResultStatus.OK
    # O pedido já foi respondido e nenhum APK foi tocado: os ícones só rodam na tarefa de fundo.
    assert [m["type"] for m in env.transport.sent] == ["tv.apps.v1"]
    assert rig.source.pulled == []
    assert all("icon" not in app for app in env.transport.sent[0]["body"]["apps"])
    await env.pub.settle()
    assert [m["type"] for m in env.transport.sent] == ["tv.apps.v1", "tv.apps.v2", "tv.apps.v2"]


async def test_without_a_publisher_the_list_works_exactly_as_before(rig: Rig) -> None:
    env = ListEnv(rig)
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), env.clock)
    plain = TvApps(env.manager, env.adb, env.transport, envelopes)
    await plain.publish(await plain.refresh())
    assert [m["type"] for m in env.transport.sent] == ["tv.apps.v1"]
