"""The `tv.livre.v1` command: runs the action, sends the state and answers."""

import asyncio
import logging
from typing import TYPE_CHECKING, Any, Final

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.tv.livre_types import LivreError
from uniover_agent.ports import AdbError, Transport, TransportError
from uniover_agent.ports.tv_livre import LauncherApkError

if TYPE_CHECKING:
    from uniover_agent.core.tv.livre import TvLivre

_log = logging.getLogger("uniover_agent.core.tv.livre")

SEND_FAILED: Final = "send_failed"
TCL_PACKAGE_MISSING: Final = "tcl_tv_package_missing"


def tv_livre_handler(livre: TvLivre, transport: Transport, envelopes: EnvelopeFactory) -> Handler:
    """`tv.livre.v1`: executa a ação, manda o estado (antes do resultado) e responde."""

    async def handle(command: Command) -> CommandResult:
        request_id = command.body.get("requestId")
        action = str(command.body.get("action", ""))
        if not isinstance(request_id, str) or not request_id:
            return CommandResult(command.id, ResultStatus.REJECTED, "campo 'requestId' ausente")
        outcome = await _run(livre, command.body)
        deferred = livre.take_apply_deferred()
        failure = livre.notice_is_failure
        notice = livre.take_notice()
        if notice is not None and outcome.status is ResultStatus.OK:
            if failure:
                # `ok` não leva texto no contrato: o dono só lê o aviso num resultado com erro (o
                # estado da TV já foi enviado e o TV Livre foi instalado).
                outcome = CommandResult("", ResultStatus.FAILED, notice, TCL_PACKAGE_MISSING)
            elif livre.notice_supported:
                # Só a API que lista `tv.livre.notice.v1` aceita `notice` no resultado `ok`.
                outcome = CommandResult("", ResultStatus.OK, notice=notice)
        livre.audit(action, outcome.code or "ok", _detail(command.body))
        # A consulta à publicação corre junto com a leitura da TV: o pedido tem prazo curto na API e
        # não deve esperar uma depois da outra.
        lookup = (
            asyncio.create_task(livre.published_version()) if livre.published_supported else None
        )
        try:
            state = await livre.read_state()
            published = await lookup if lookup is not None and state.installed else None
            await transport.send(
                envelopes.tv_livre_state(
                    request_id,
                    command.id,
                    supported=state.supported,
                    sdk=state.sdk,
                    installed=state.installed,
                    version=state.version,
                    is_home=state.is_home,
                    factory_launcher=state.factory_launcher,
                    disabled_packages=state.disabled_packages,
                    apps=[(a.package, a.factory, a.disabled) for a in state.apps],
                    # Campos novos só vão à API que os entende (o esquema do estado é fechado).
                    launcher_level=state.launcher_level if livre.extended else None,
                    apply_deferred=True if deferred and livre.extended else None,
                    published_version=published,
                )
            )
        except AdbError:
            _log.info("TV Livre: sem estado para enviar (a TV não respondeu)")
        except TransportError:
            return CommandResult(
                command.id, ResultStatus.FAILED, "não consegui enviar o estado à API", SEND_FAILED
            )
        finally:
            if lookup is not None:
                # Sem o app ou sem estado ninguém a esperou: não fica tarefa solta.
                lookup.cancel()
                await asyncio.wait([lookup])
        return CommandResult(
            command.id, outcome.status, outcome.detail, outcome.code, outcome.notice
        )

    return handle


def _detail(body: dict[str, Any]) -> str:
    count = len(body.get("disable") or []) + len(body.get("enable") or [])
    return f"({count} apps)" if count else ""


async def _run(livre: TvLivre, body: dict[str, Any]) -> CommandResult:
    ok = CommandResult("", ResultStatus.OK)
    try:
        await livre.run(body)
    except LivreError as exc:
        status = ResultStatus.REJECTED if exc.rejected else ResultStatus.FAILED
        return CommandResult("", status, exc.message, exc.code)
    except LauncherApkError as exc:
        return CommandResult("", ResultStatus.FAILED, exc.message, exc.code)
    except AdbError as exc:
        return CommandResult("", ResultStatus.FAILED, exc.message, exc.code)
    except Exception:
        _log.exception("falha inesperada no TV Livre")
        return CommandResult(
            "", ResultStatus.FAILED, "O TV Livre falhou por um erro inesperado.", "livre_failed"
        )
    return ok
