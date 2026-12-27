"""A admissão dos pedidos do canal direto: tetos, idade e o caminho dos comandos da TV.

Saiu de `direct.py` sem mudar o comportamento; a sessão é do `PcDirectService`."""

from collections.abc import Callable
from typing import Any

from uniover_agent.core.domain import Command, CommandResult
from uniover_agent.core.envelope_gate import Accepted
from uniover_agent.core.pc import direct_protocol
from uniover_agent.core.pc.direct_messages import SCOPE_TV, TV_BLOCKED_KEY, TV_KEY_TYPES
from uniover_agent.core.pc.direct_rate import Bucket, Rate
from uniover_agent.core.pc.direct_session import Session
from uniover_agent.core.tv.handlers import KEY_MAX_AGE_SECONDS
from uniover_agent.ports.pc_direct import INPUT_CHANNEL

# Leva um comando da TV (já validado) ao laço principal: `received_at` é o instante da chegada aqui
# (relógio monotônico do processo), a resposta volta por `on_result`, neste laço, e `valid` diz se a
# sessão do canal ainda vale (fechou ou foi revogada: o que ainda esperava não pode chegar à TV).
TvSubmit = Callable[[Command, float, Callable[[CommandResult], None], Callable[[], bool]], None]


def rate_charges(
    session: Session, message_type: str, body: dict[str, Any], *, release: bool
) -> list[tuple[Rate | Bucket, int]]:
    """Os tetos que um pedido paga e quanto: soltar tem balde próprio; o resto paga mensagem,
    teclas e texto. Quem chama confere todos (`can`) e só cobra (`charge`) o que for aceito."""
    if release:
        return [(session.release_rate, 1)]
    text = body.get("text")
    charges: list[tuple[Rate | Bucket, int]] = [
        (session.input_rate, 1),
        (session.press_rate, direct_protocol.press_cost(message_type, body)),
    ]
    if isinstance(text, str):
        charges.append((session.text_rate, len(text)))
    return charges


def age_of(session: Session, sent_ms: float, *, release: bool) -> float | None:
    """Idade do comando pelo relógio do app contra o monotônico daqui (como a nuvem faz).

    `None`: ainda não há escala de relógio (menos de dois sinais de vida que concordam), e
    o comando não é de soltar. Soltar sempre passa, com idade zero.
    """
    if release:
        return 0.0
    try:
        return session.clock.age(direct_protocol.iso(sent_ms))
    except OverflowError, OSError, ValueError:
        return None


def on_tv_command(  # noqa: PLR0913, PLR0911 - uma recusa por regra, cada uma com código
    session: Session,
    data: dict[str, Any],
    command_id: str,
    message_type: str,
    body: dict[str, Any],
    *,
    now: float,
    refuse: Callable[..., None],
    submit: TvSubmit | None,
    validate: Callable[[str, dict[str, Any], float], Accepted | None],
    send: Callable[[Session, str, dict[str, Any]], None],
) -> None:
    """Uma tecla ou um texto da TV: validados aqui (esquema e tetos) e entregues à ponte, que os
    leva ao MESMO caminho das teclas da nuvem. A resposta (`ack`) volta quando a TV responde."""
    if SCOPE_TV not in session.scopes or submit is None:
        refuse("not_allowed", violation=True)
        return
    is_key = message_type in TV_KEY_TYPES
    text = body.get("text")
    if is_key and body.get("key") == TV_BLOCKED_KEY:
        refuse("not_allowed", violation=True)
        return
    text_cost = len(text) if isinstance(text, str) else 0
    if not session.tv_rate.can(now) or (text_cost and not session.text_rate.can(now, text_cost)):
        refuse("rate_limited")
        return
    age = 0.0
    if is_key:
        # A tecla atrasada no caminho (rede, retransmissão) seria uma ação fora de hora.
        sent_ms = direct_protocol.as_millis(data.get("ts"))
        if sent_ms is None:
            refuse("invalid_message", violation=True)
            return
        measured = age_of(session, sent_ms, release=False)
        if measured is None:
            refuse("not_ready")
            return
        if measured > KEY_MAX_AGE_SECONDS:
            refuse("expired")
            return
        age = measured
    accepted = validate(message_type, body, age)
    if accepted is None:
        refuse("invalid_message", violation=True)
        return
    session.tv_rate.charge(now)
    if text_cost:
        session.text_rate.charge(now, text_cost)
    # Mensagem de conteúdo válido: a sequência de recusas recomeça (sem marcar o PC como usado).
    session.violations = 0
    session.remember(command_id)

    def answered(result: CommandResult) -> None:
        ok = result.status.value == "ok"
        payload: dict[str, Any] = {"k": "ack", "i": command_id, "ok": ok}
        # A soma da trilha da TV conta só o que a TV confirmou: o recusado (canal fechado, TV
        # fora, tecla velha) fica em `tv_refused`, que só vai ao registro do agente.
        if ok and is_key:
            session.tv_keys += 1
        elif ok:
            session.tv_texts += 1
        else:
            session.tv_refused += 1
            payload["c"] = result.code or result.status.value
        session.answers[command_id] = payload
        send(session, INPUT_CHANNEL, payload)

    # Lido no laço principal antes de a tecla chegar à TV: fechar o canal a invalida de uma vez.
    submit(accepted.command, now, answered, lambda: not session.closed)
