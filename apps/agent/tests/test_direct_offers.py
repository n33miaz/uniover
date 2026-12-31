"""Os handlers `pc.rtc.*` da oferta direta: aceite, recusa, expiração, repetição e limites."""

import logging
from typing import Any

import pytest

from uniover_agent.core import Command, ResultStatus, pc_rtc_handlers
from uniover_agent.core.pc.direct import REFUSED_CLOSED, REFUSED_FAILED, REFUSED_UNAVAILABLE
from uniover_agent.core.pc.direct_messages import (
    CANDIDATE_TYPE,
    CLOSE_TYPE,
    EXTEND_TYPE,
    OFFER_TYPE,
    RECONCILED_TYPE,
)
from uniover_agent.core.pc.direct_types import DirectRefused
from uniover_agent.ports import TransportError

from .support_pc_direct import SDP, SESSION, TOKEN, Lab

OUTRA = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e02"
PAI = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e33"
COMANDO = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e77"


def oferta(  # noqa: PLR0913 - cada campo da oferta é um parâmetro nomeado do cenário
    session_id: str = SESSION,
    token: str = TOKEN,
    ttl: int = 30,
    vida: int | None = 60,
    *,
    scopes: list[str] | None = None,
    sent_at: str | None = None,
) -> Command:
    body: dict[str, Any] = {
        "sessionId": session_id,
        "sdp": SDP,
        "token": token,
        "tokenTtlSeconds": ttl,
        "maxLifetimeSeconds": vida,
    }
    if scopes is not None:
        body["scopes"] = scopes
    return Command(COMANDO, OFFER_TYPE, body, sent_at=sent_at)


async def abre(lab: Lab, session_id: str = SESSION) -> None:
    await lab.service.open(session_id, SDP, TOKEN, lab.ttl, None)


def handlers_de(lab: Lab) -> dict[str, Any]:
    return pc_rtc_handlers(lab.service, lab.transport, lab.envelopes)


@pytest.mark.parametrize("codigo", [REFUSED_CLOSED, REFUSED_FAILED, REFUSED_UNAVAILABLE])
async def test_uma_oferta_recusada_vem_rejeitada_com_o_codigo_estavel(
    codigo: str,
) -> None:
    """A recusa do serviço vira um resultado rejeitado com o código da recusa, sem resposta SDP."""

    lab = Lab()
    try:

        async def recusada(*args: object, **kwargs: object) -> str:
            raise DirectRefused(codigo, "motivo fixo")

        lab.service.open = recusada  # type: ignore[method-assign]
        handlers = handlers_de(lab)

        resultado = await handlers[OFFER_TYPE](oferta(OUTRA))

        assert resultado.status is ResultStatus.REJECTED
        assert resultado.code == codigo
        assert resultado.detail == "canal direto indisponível"
        assert lab.transport.sent == []
    finally:
        await lab.aclose()


async def test_uma_oferta_aceita_envia_a_resposta_e_termina_em_ok() -> None:
    lab = Lab()
    try:
        handlers = handlers_de(lab)

        resultado = await handlers[OFFER_TYPE](oferta(OUTRA))

        assert resultado.status is ResultStatus.OK
        assert resultado.code == ""
        assert resultado.detail == ""
        enviadas = [m for m in lab.transport.sent if m["type"] == "pc.rtc.answer.v1"]
        assert len(enviadas) == 1
        assert enviadas[0]["body"] == {"sessionId": OUTRA, "sdp": "ANSWER-SDP"}
        assert enviadas[0]["correlationId"] == COMANDO
    finally:
        await lab.aclose()


async def test_uma_oferta_da_tela_recusada_registra_codigo_fixo(
    caplog: pytest.LogCaptureFixture,
) -> None:
    lab = Lab()
    try:

        async def recusada(*args: object, **kwargs: object) -> str:
            raise DirectRefused(REFUSED_FAILED, "device_denied")

        lab.service.open = recusada  # type: ignore[method-assign]
        handlers = handlers_de(lab)

        caplog.set_level(logging.WARNING)
        resultado = await handlers[OFFER_TYPE](oferta(scopes=["screen"]))

        assert resultado.status is ResultStatus.REJECTED
        assert resultado.code == REFUSED_FAILED
        assert "oferta de tela recusada" in caplog.text
        assert lab.transport.sent == []
    finally:
        await lab.aclose()


async def test_uma_oferta_expirada_vem_rejeitada() -> None:
    """O prazo da oferta (`tokenTtlSeconds` desde o `sent_at`) passou: recusa estável."""

    lab = Lab()
    try:
        lab.service._api_clock.age = lambda _sent: 40.0  # type: ignore[method-assign,assignment]
        handlers = handlers_de(lab)

        resultado = await handlers[OFFER_TYPE](oferta(ttl=30, sent_at="2026-01-01T00:00:00Z"))

        assert resultado.status is ResultStatus.REJECTED
        assert resultado.code == REFUSED_CLOSED
    finally:
        await lab.aclose()


async def test_uma_oferta_repetida_com_token_errado_vem_rejeitada() -> None:
    """A mesma sessão em uso com outro token é uma repetição recusada: mesma resposta não sai."""

    lab = Lab()
    try:
        await abre(lab)
        handlers = handlers_de(lab)

        resultado = await handlers[OFFER_TYPE](oferta(token="outro-token-invalido"))

        assert resultado.status is ResultStatus.REJECTED
        assert resultado.code == REFUSED_CLOSED
    finally:
        await lab.aclose()


async def test_uma_oferta_repetida_reenvia_a_mesma_resposta() -> None:
    lab = Lab()
    try:
        await abre(lab)
        handlers = handlers_de(lab)

        resultado = await handlers[OFFER_TYPE](oferta(token=TOKEN))

        assert resultado.status is ResultStatus.OK
        respostas = [m for m in lab.transport.sent if m["type"] == "pc.rtc.answer.v1"]
        assert len(respostas) == 1
        assert respostas[0]["body"] == {"sessionId": SESSION, "sdp": "ANSWER-SDP"}
        assert respostas[0]["correlationId"] == COMANDO
    finally:
        await lab.aclose()


async def test_um_candidato_da_rede_local_registra_ok() -> None:
    lab = Lab()
    try:
        await abre(lab)
        handlers = handlers_de(lab)

        comando = Command(
            COMANDO,
            CANDIDATE_TYPE,
            {
                "sessionId": SESSION,
                "candidate": "candidate:1 1 UDP 1 10.0.0.1 9 typ host",
                "sdpMid": "0",
                "sdpMLineIndex": 0,
            },
        )
        resultado = await handlers[CANDIDATE_TYPE](comando)

        assert resultado.status is ResultStatus.OK
        assert lab.peer.candidates == [("candidate:1 1 UDP 1 10.0.0.1 9 typ host", "0", 0)]
    finally:
        await lab.aclose()


async def test_um_candidato_fora_da_rede_local_eh_ignorado_mesmo_assim() -> None:
    lab = Lab()
    try:
        await abre(lab)
        handlers = handlers_de(lab)

        comando = Command(
            COMANDO,
            CANDIDATE_TYPE,
            {
                "sessionId": SESSION,
                "candidate": "candidate:2 3 TCP 1 1.2.3.4 443 typ relay",
                "sdpMid": None,
                "sdpMLineIndex": None,
            },
        )
        resultado = await handlers[CANDIDATE_TYPE](comando)

        assert resultado.status is ResultStatus.OK
        assert lab.peer.candidates == []
    finally:
        await lab.aclose()


async def test_um_fecha_o_canal_e_termina_em_ok() -> None:
    lab = Lab()
    try:
        await abre(lab)
        handlers = handlers_de(lab)

        resultado = await handlers[CLOSE_TYPE](
            Command(COMANDO, CLOSE_TYPE, {"sessionId": SESSION, "reason": "failed"})
        )

        assert resultado.status is ResultStatus.OK
        assert lab.service._was_closed(SESSION)
    finally:
        await lab.aclose()


async def test_uma_extensao_aceita_termina_em_ok() -> None:
    lab = Lab()
    try:

        def estendida(*args: object, **kwargs: object) -> None:
            return None

        lab.service.extend_screen = estendida  # type: ignore[method-assign]
        handlers = handlers_de(lab)

        resultado = await handlers[EXTEND_TYPE](
            Command(
                COMANDO,
                EXTEND_TYPE,
                {"sessionId": SESSION, "parentSessionId": PAI, "maxLifetimeSeconds": 90},
            )
        )

        assert resultado.status is ResultStatus.OK
    finally:
        await lab.aclose()


async def test_uma_extensao_recusada_vem_rejeitada_com_o_codigo() -> None:
    lab = Lab()
    try:

        def recusada(*args: object, **kwargs: object) -> None:
            raise DirectRefused(REFUSED_CLOSED, "screen_mismatch")

        lab.service.extend_screen = recusada  # type: ignore[method-assign]
        handlers = handlers_de(lab)

        resultado = await handlers[EXTEND_TYPE](
            Command(
                COMANDO,
                EXTEND_TYPE,
                {"sessionId": SESSION, "parentSessionId": PAI, "maxLifetimeSeconds": 90},
            )
        )

        assert resultado.status is ResultStatus.REJECTED
        assert resultado.code == REFUSED_CLOSED
        assert resultado.detail == "a tela não foi estendida"
    finally:
        await lab.aclose()


async def test_uma_mensagem_reconciliada_confirma_cada_sessao() -> None:
    lab = Lab()
    try:
        chamadas: list[str] = []
        original = lab.service.confirm_reconciled

        def espiao(session_id: str) -> None:
            chamadas.append(session_id)
            return original(session_id)

        lab.service.confirm_reconciled = espiao  # type: ignore[method-assign]
        handlers = handlers_de(lab)

        resultado = await handlers[RECONCILED_TYPE](
            Command(COMANDO, RECONCILED_TYPE, {"sessionIds": [SESSION, OUTRA]})
        )

        assert resultado.status is ResultStatus.OK
        assert chamadas == [SESSION, OUTRA]
    finally:
        await lab.aclose()


@pytest.mark.parametrize("corpo", [{}, {"sessionIds": "não é uma lista"}, {"sessionIds": 7}])
async def test_uma_mensagem_reconciliada_sem_lista_confirma_nada(corpo: dict[str, Any]) -> None:
    lab = Lab()
    try:
        chamadas: list[str] = []
        original = lab.service.confirm_reconciled

        def espiao(session_id: str) -> None:
            chamadas.append(session_id)
            return original(session_id)

        lab.service.confirm_reconciled = espiao  # type: ignore[method-assign]
        handlers = handlers_de(lab)

        resultado = await handlers[RECONCILED_TYPE](Command(COMANDO, RECONCILED_TYPE, corpo))

        assert resultado.status is ResultStatus.OK
        assert chamadas == []
    finally:
        await lab.aclose()


class EnvioQueFalha:
    """Um `Sender` que levanta `TransportError` em todo envio: a resposta nunca chega à API."""

    def __init__(self) -> None:
        self.envios = 0

    async def send(self, message: dict[str, Any]) -> None:
        self.envios += 1
        raise TransportError("sem rede")


async def test_uma_resposta_que_nao_sai_encerra_a_sessao_em_falha() -> None:
    lab = Lab()
    try:
        falha = EnvioQueFalha()
        handlers = pc_rtc_handlers(lab.service, falha, lab.envelopes)

        resultado = await handlers[OFFER_TYPE](oferta(OUTRA))

        assert resultado.status is ResultStatus.FAILED
        assert resultado.code == REFUSED_FAILED
        assert resultado.detail == "resposta não enviada"
        assert falha.envios == 1
    finally:
        await lab.aclose()
