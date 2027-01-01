"""Composição do controle do PC: o que o `hello` declara conforme a API lista."""

import pytest

from uniover_agent.composition import connection as connection_module

from .support_pc_composition import hello_body, hello_capabilities


async def test_the_hello_declares_pc_key_v2_only_when_the_api_lists_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    older_api = frozenset({"agent.diagnostics.v1", "tv.pair.v1"})
    capabilities = await hello_capabilities(monkeypatch, older_api)
    # Uma API anterior recusaria o `hello` com capacidade que não conhece: o agente atual segue
    # declarando só o que ela entende, e a v1 das teclas segue servida.
    assert "pc.control.v1" in capabilities
    assert "pc.key.v2" not in capabilities

    capabilities = await hello_capabilities(monkeypatch, older_api | {"pc.key.v2"})
    assert capabilities[-2:] == ["pc.control.v1", "pc.key.v2"]


async def test_the_hello_declares_pc_text_v2_and_click_v2_only_when_the_api_lists_them(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    older_api = frozenset({"agent.diagnostics.v1", "tv.pair.v1", "pc.key.v2"})
    capabilities = await hello_capabilities(monkeypatch, older_api)
    # Uma API que ainda não lista as `v2` novas recusaria o `hello` com elas: o agente só declara
    # o que a API entende, e a v1 do texto e do clique segue servida.
    assert "pc.text.v2" not in capabilities
    assert "pc.click.v2" not in capabilities

    capabilities = await hello_capabilities(monkeypatch, older_api | {"pc.text.v2"})
    assert "pc.text.v2" in capabilities
    assert "pc.click.v2" not in capabilities

    capabilities = await hello_capabilities(monkeypatch, older_api | {"pc.text.v2", "pc.click.v2"})
    assert capabilities[-4:] == ["pc.control.v1", "pc.key.v2", "pc.text.v2", "pc.click.v2"]


async def test_the_hello_declares_pc_text_v3_only_when_the_api_lists_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    older_api = frozenset({"agent.diagnostics.v1", "tv.pair.v1", "pc.key.v2", "pc.text.v2"})
    # Sem a v3 na lista, o app segue mandando as quebras de linha como a tecla Enter da v2.
    assert "pc.text.v3" not in await hello_capabilities(monkeypatch, older_api)
    capabilities = await hello_capabilities(monkeypatch, older_api | {"pc.text.v3"})
    assert {"pc.text.v2", "pc.text.v3"} <= set(capabilities)


async def test_the_hello_carries_the_windows_mouse_settings_only_when_the_api_lists_them(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    older_api = frozenset({"agent.diagnostics.v1", "tv.pair.v1"})
    body = await hello_body(monkeypatch, older_api)
    # Uma API que não lista `pc.mouse.v1` recusaria o campo: ele nem vai.
    assert "pc.mouse.v1" not in body["capabilities"]
    assert "pcMouse" not in body

    body = await hello_body(monkeypatch, older_api | {"pc.mouse.v1"})
    assert "pc.mouse.v1" in body["capabilities"]
    # O `conftest` fixa a leitura do Windows (aceleração ligada, velocidade 10).
    assert body["pcMouse"] == {"acceleration": True, "speed": 10}


async def test_the_hello_carries_the_uptime_only_when_the_api_lists_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A leitura do Windows fica fixa: 1 h 30 min e uns milissegundos desde que o PC ligou.
    monkeypatch.setattr(connection_module, "windows_uptime_seconds", lambda: 5400.75)
    older_api = frozenset({"agent.diagnostics.v1", "tv.pair.v1"})
    # Uma API que não lista `agent.hello.uptime` recusaria o `hello` inteiro com o campo.
    assert "uptimeSeconds" not in await hello_body(monkeypatch, older_api)

    body = await hello_body(monkeypatch, older_api | {"agent.hello.uptime"})
    assert body["uptimeSeconds"] == 5400


async def test_the_hello_declares_the_restart_capability_only_when_the_api_lists_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    older_api = frozenset({"agent.diagnostics.v1", "tv.pair.v1", "pc.key.v2"})
    # Uma API anterior recusaria o `hello` com capacidade que não conhece (e nunca mandaria o 4411).
    assert "transport.restart.v1" not in await hello_capabilities(monkeypatch, older_api)

    capabilities = await hello_capabilities(monkeypatch, older_api | {"transport.restart.v1"})
    assert capabilities[0] == "transport.keepalive.v1"
    assert "transport.restart.v1" in capabilities


async def test_the_hello_declares_the_swap_capability_only_when_the_api_lists_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    older_api = frozenset({"agent.diagnostics.v1", "transport.restart.v1"})
    assert "transport.swap.v1" not in await hello_capabilities(monkeypatch, older_api)
    listed = older_api | {"transport.swap.v1"}
    assert "transport.swap.v1" in await hello_capabilities(monkeypatch, listed)


async def test_the_hello_declares_zoom_and_volume_only_when_the_api_lists_them(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    older_api = frozenset({"agent.diagnostics.v1", "pc.key.v2", "pc.text.v2", "pc.click.v2"})
    capabilities = await hello_capabilities(monkeypatch, older_api)
    # Uma API que ainda não lista as novas recusaria o `hello` com elas, e um agente com esquema
    # fechado nunca recebe mensagem que não declarou: sem a listagem, nada de zoom nem de volume.
    assert "pc.pointer.zoom.v1" not in capabilities
    assert "pc.volume.v1" not in capabilities

    capabilities = await hello_capabilities(monkeypatch, older_api | {"pc.pointer.zoom.v1"})
    assert "pc.pointer.zoom.v1" in capabilities
    assert "pc.volume.v1" not in capabilities

    capabilities = await hello_capabilities(
        monkeypatch, older_api | {"pc.pointer.zoom.v1", "pc.volume.v1"}
    )
    assert capabilities[-2:] == ["pc.pointer.zoom.v1", "pc.volume.v1"]


async def test_the_hello_declares_hibernate_only_when_the_api_lists_it_and_the_pc_has_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    older_api = frozenset({"agent.diagnostics.v1", "pc.key.v2", "pc.power.v2"})
    # Uma API anterior recusaria o `hello` com a capacidade nova: sem a listagem, nada de hibernar.
    capabilities = await hello_capabilities(monkeypatch, older_api)
    assert "pc.power.v2" in capabilities
    assert "pc.power.hibernate.v1" not in capabilities

    listed = older_api | {"pc.power.hibernate.v1"}
    capabilities = await hello_capabilities(monkeypatch, listed)
    assert "pc.power.hibernate.v1" in capabilities
    # Com a API listando, mas a hibernação desligada no PC, também não.
    capabilities = await hello_capabilities(monkeypatch, listed, hibernation=False)
    assert "pc.power.v2" in capabilities
    assert "pc.power.hibernate.v1" not in capabilities


async def test_the_hello_declares_now_playing_and_clipboard_only_when_the_api_lists_them(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    older_api = frozenset({"agent.diagnostics.v1", "pc.key.v2"})
    capabilities = await hello_capabilities(monkeypatch, older_api)
    assert "pc.media.state.v1" not in capabilities
    assert "pc.clipboard.v1" not in capabilities

    listed = older_api | {"pc.media.state.v1", "pc.clipboard.v1"}
    capabilities = await hello_capabilities(monkeypatch, listed)
    assert "pc.media.state.v1" in capabilities
    assert "pc.clipboard.v1" in capabilities


async def test_the_hello_declares_the_handover_capability_only_when_the_api_lists_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    older_api = frozenset({"agent.diagnostics.v1", "tv.pair.v1", "pc.key.v2"})
    # Sem ela a API fecharia a antiga com 4409 e não 4410 (que só quem a declara entende).
    assert "agent.handover.v1" not in await hello_capabilities(
        monkeypatch, older_api, handover=True
    )
    listed = older_api | {"agent.handover.v1"}
    assert "agent.handover.v1" in await hello_capabilities(monkeypatch, listed, handover=True)
    # Com a passagem desligada (o padrão) nem a declara, mesmo com a API a listando.
    assert "agent.handover.v1" not in await hello_capabilities(monkeypatch, listed)
