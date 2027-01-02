"""O que cada item do menu da bandeja faz: "Sair" fecha só o ícone, e nenhum balão abre sozinho."""

from dataclasses import replace

from uniover_agent.adapters.tray_controller import CLOSED_FLAG, TrayController

from .support_tray_controller import (
    FIRST,
    NOW,
    World,
)
from .support_tray_controller import world as world  # noqa: PLC0414 - fixture


def test_open_goes_to_the_site(world: World) -> None:
    world.controller().handle("open")

    assert world.opened_urls == ["https://uniover.example"]


def test_status_shows_a_balloon_with_the_summary(world: World) -> None:
    world.controller().handle("status")

    ((message, title),) = world.balloons
    assert title == "uniover"
    assert message.splitlines()[:2] == ["Agente: conectado", "TV: Sala ligada"]
    assert message.endswith("Versão: bbbbbbbbbbbb")


def test_log_opens_the_file_or_says_there_is_none(world: World) -> None:
    controller = world.controller()
    controller.handle("log")
    assert world.opened_files == []
    assert world.balloons == [("Ainda não há registro para mostrar.", "uniover")]

    (world.base / "logs").mkdir()
    (world.base / "logs" / "agent.log").write_text("x", encoding="utf-8")
    controller.handle("log")
    assert world.opened_files == [world.base / "logs" / "agent.log"]


def test_update_and_restart_leave_the_flags_the_supervisor_reads(world: World) -> None:
    controller = world.controller()
    controller.handle("update")
    controller.handle("restart")

    assert world.runtime_files() == {"update-now", "restart-now"}
    # Pedir atualização não abre balão: quem pediu já sabe.
    assert world.balloons == []


def test_quit_closes_only_the_icon_and_leaves_the_agent_alone(world: World) -> None:
    world.controller().handle("quit")

    assert world.stopped == 1
    # Só o sinal de "ícone fechado" (para o supervisor não reabri-lo): nada que reinicie,
    # atualize ou pare o agente.
    assert world.runtime_files() == {CLOSED_FLAG}
    assert world.balloons == []
    assert world.records == []


def test_a_failing_item_becomes_a_diagnostic_and_never_raises(world: World) -> None:
    def broken(_: str) -> None:
        raise OSError("sem navegador em C:\\Users\\alguem")

    env = world.env()
    env.open_url = broken
    TrayController(env).handle("open")

    ((kind, severity, detail),) = world.records
    assert (kind, severity) == ("tray.action_failed", "error")
    # O tipo e o lugar da falha, nunca a mensagem (que pode ter caminho de usuário).
    assert detail.startswith("open: OSError em ")
    assert "alguem" not in detail


def test_an_unknown_item_is_a_diagnostic_too(world: World) -> None:
    world.controller().handle("explodir")

    assert world.records[0][:2] == ("tray.action_failed", "error")


class TestNothingOpensByItself:
    """O padrão: a legenda e o menu contam, e nenhum balão interrompe quem usa o PC."""

    def test_a_new_viewing_opens_no_balloon_and_the_caption_tells(self, world: World) -> None:
        controller = world.controller()
        controller.refresh(announce=False)
        world.viewing(FIRST)
        view = controller.refresh()

        assert world.balloons == []
        assert view.title == "uniover: um aparelho está vendo a tela"
        # É o que mostra o "Parar de mostrar a tela" no menu.
        assert view.screen_session == FIRST

    def test_a_failed_update_opens_no_balloon_and_the_caption_tells(self, world: World) -> None:
        world.inputs = replace(world.inputs, update_outcome="failed", update_checked_at=NOW)
        controller = world.controller()
        controller.refresh(announce=False)
        view = controller.refresh()

        assert world.balloons == []
        assert view.attention
        assert view.title.endswith("atenção: falha na atualização")
        assert world.runtime_files() == set()

    def test_the_status_the_person_asks_for_still_opens(self, world: World) -> None:
        world.inputs = replace(world.inputs, update_outcome="failed", update_checked_at=NOW)
        world.viewing(FIRST)
        world.controller().handle("status")

        ((message, title),) = world.balloons
        assert title == "uniover"
        assert "Tela: um aparelho está vendo" in message
        assert "Atualização: falhou; veja o registro" in message
