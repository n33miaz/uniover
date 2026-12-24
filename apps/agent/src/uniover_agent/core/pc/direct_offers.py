"""Os `pc.rtc.*` que a API manda, ligados ao serviço do canal direto.

Saiu de `direct.py` sem mudar o comportamento."""

import asyncio
import logging

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.pc.direct import (
    REASON_FAILED,
    REASON_REQUESTED,
    REFUSED_FAILED,
    PcDirectService,
)
from uniover_agent.core.pc.direct_messages import (
    CANDIDATE_TYPE,
    CLOSE_TYPE,
    EXTEND_TYPE,
    OFFER_TYPE,
    RECONCILED_TYPE,
    SCOPE_SCREEN,
)
from uniover_agent.core.pc.direct_protocol import scopes_of, text_of
from uniover_agent.core.pc.direct_types import DirectRefused
from uniover_agent.ports import Sender, TransportError

# O mesmo nome de antes da separação: os filtros e a leitura do registro não mudam.
_log = logging.getLogger("uniover_agent.core.pc.direct")


def _log_screen_refusal(session_id: str, code: str, reason: str) -> None:
    """A linha da oferta de tela recusada: só o id curto da sessão e códigos fixos."""
    _log.warning(
        "oferta de tela recusada (sessão %s): código %s; motivo %s", session_id[:8], code, reason
    )


def _log_screen_interrupted(session_id: str) -> None:
    """A linha da oferta de tela cancelada antes de terminar."""
    _log.warning("oferta de tela interrompida (sessão %s): cancelled", session_id[:8])


async def _open_offer(
    service: PcDirectService, command: Command, screen: bool
) -> str | CommandResult:
    """Aplica a oferta no serviço: devolve a resposta SDP ou o resultado de recusa do comando."""
    body = command.body
    session_id = str(body["sessionId"])
    try:
        return await service.open(
            session_id,
            str(body["sdp"]),
            str(body["token"]),
            int(body["tokenTtlSeconds"]),
            int(body["maxLifetimeSeconds"]),
            device_id=command.device_id,
            device_name=command.device_name,
            scopes=scopes_of(body.get("scopes")),
            ticket=text_of(body.get("ticket")),
            parent_session_id=text_of(body.get("parentSessionId")),
            sent_at=command.sent_at,
        )
    except DirectRefused as refused:
        if screen:
            _log_screen_refusal(session_id, refused.code, refused.reason)
        return CommandResult(
            command.id, ResultStatus.REJECTED, "canal direto indisponível", refused.code
        )
    except asyncio.CancelledError:
        if screen:
            _log_screen_interrupted(session_id)
        raise
    except Exception:
        if screen:
            # Sem a mensagem da exceção, que pode trazer o que veio na oferta.
            _log.warning(
                "oferta de tela com erro (sessão %s): motivo internal_error", session_id[:8]
            )
        raise


async def _send_answer(  # noqa: PLR0913 - o serviço, a via, a fábrica, o comando e a resposta
    service: PcDirectService,
    transport: Sender,
    envelopes: EnvelopeFactory,
    command: Command,
    answer: str,
    *,
    screen: bool,
) -> CommandResult:
    """Envia a resposta SDP; se não sair, fecha a sessão e devolve a falha do comando."""
    session_id = str(command.body["sessionId"])
    try:
        # A resposta sai antes do resultado do comando: a API a espera depois dele, com folga.
        await transport.send(envelopes.pc_rtc_answer(session_id, answer, command.id))
    except TransportError:
        if screen:
            _log_screen_refusal(session_id, REFUSED_FAILED, "answer_not_sent")
        await service.answer_not_sent(session_id)
        return CommandResult(
            command.id, ResultStatus.FAILED, "resposta não enviada", REFUSED_FAILED
        )
    except asyncio.CancelledError:
        if screen:
            _log_screen_interrupted(session_id)
            await service.close(session_id, REASON_FAILED)
        raise
    service.answer_sent(session_id)
    if screen:
        _log.info("oferta de tela aceita (sessão %s)", session_id[:8])
    return CommandResult(command.id, ResultStatus.OK)


def pc_rtc_handlers(
    service: PcDirectService, transport: Sender, envelopes: EnvelopeFactory
) -> dict[str, Handler]:
    """Os `pc.rtc.*` que a API manda: a oferta (com a resposta pelo `pc.rtc.answer.v1`), o candidato
    tardio e o fechamento. Não passam pela conferência de idade nem pela faixa do PC."""

    async def offer(command: Command) -> CommandResult:
        # Cada oferta de tela termina em uma linha no registro: aceita ou o motivo de não ter sido.
        screen = SCOPE_SCREEN in (scopes_of(command.body.get("scopes")) or [])
        opened = await _open_offer(service, command, screen)
        if isinstance(opened, CommandResult):
            return opened
        return await _send_answer(service, transport, envelopes, command, opened, screen=screen)

    async def candidate(command: Command) -> CommandResult:
        body = command.body
        index = body.get("sdpMLineIndex")
        await service.add_candidate(
            str(body["sessionId"]),
            str(body["candidate"]),
            body.get("sdpMid"),
            int(index) if index is not None else None,
        )
        return CommandResult(command.id, ResultStatus.OK)

    async def close(command: Command) -> CommandResult:
        reason = command.body.get("reason")
        await service.close(
            str(command.body["sessionId"]), reason if isinstance(reason, str) else REASON_REQUESTED
        )
        return CommandResult(command.id, ResultStatus.OK)

    async def extend(command: Command) -> CommandResult:
        body = command.body
        try:
            service.extend_screen(
                str(body["sessionId"]),
                text_of(body.get("parentSessionId")),
                int(body["maxLifetimeSeconds"]),
                device_id=command.device_id,
                sent_at=command.sent_at,
            )
        except DirectRefused as refused:
            _log.info(
                "tela não estendida (sessão %s): código %s; motivo %s",
                str(body["sessionId"])[:8],
                refused.code,
                refused.reason,
            )
            return CommandResult(
                command.id, ResultStatus.REJECTED, "a tela não foi estendida", refused.code
            )
        return CommandResult(command.id, ResultStatus.OK)

    async def reconciled(command: Command) -> CommandResult:
        ids = command.body.get("sessionIds")
        for session_id in ids if isinstance(ids, list) else []:
            service.confirm_reconciled(str(session_id))
        return CommandResult(command.id, ResultStatus.OK)

    return {
        OFFER_TYPE: offer,
        CANDIDATE_TYPE: candidate,
        CLOSE_TYPE: close,
        EXTEND_TYPE: extend,
        RECONCILED_TYPE: reconciled,
    }
