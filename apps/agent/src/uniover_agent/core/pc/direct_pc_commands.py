"""Os comandos do PC no canal direto: admissão (uma recusa por regra) e entrega à faixa.

Saiu de `direct.py` sem mudar o comportamento; a sessão é do `PcDirectService`."""

from collections.abc import Callable
from dataclasses import replace
from typing import Any

from uniover_agent.core.domain import Command, CommandResult
from uniover_agent.core.envelope_gate import Accepted
from uniover_agent.core.pc import direct_admission, direct_protocol
from uniover_agent.core.pc.absolute import TAP_TYPE
from uniover_agent.core.pc.direct_messages import INPUT_TYPES, SCOPE_PC
from uniover_agent.core.pc.direct_pointer import PointerMoves
from uniover_agent.core.pc.direct_session import Session
from uniover_agent.core.pc.freshness import MAX_COMMAND_AGE_SECONDS
from uniover_agent.ports.pc_direct import INPUT_CHANNEL

# Põe um comando na faixa do PC; a resposta volta por `on_result`.
Submit = Callable[[Command, Callable[[CommandResult], None] | None], None]


def prepare(  # noqa: PLR0911, PLR0913 - uma recusa por regra, cada uma com código
    session: Session,
    data: dict[str, Any],
    message_type: Any,
    body: Any,
    *,
    now: float,
    refuse: Callable[..., None],
    absolute: bool,
    screen_open_for: Callable[[Session], bool],
    moves: PointerMoves,
    validate: Callable[[str, dict[str, Any], float], Accepted | None],
) -> tuple[Any, Any, bool, dict[str, Any]] | None:
    is_tap = message_type == TAP_TYPE and absolute
    if (
        not isinstance(message_type, str)
        or (message_type not in INPUT_TYPES and not is_tap)
        or not isinstance(body, dict)
        # Um canal sem o escopo `pc` não leva comando do PC: a API não o concedeu.
        or SCOPE_PC not in session.scopes
    ):
        refuse("not_allowed", violation=True)
        return None
    release = direct_protocol.is_release(message_type, body)
    if is_tap and not release and not screen_open_for(session):
        # A tela fechou (ou nunca abriu) neste canal: o app pode não saber ainda, não é abuso.
        refuse("not_allowed")
        return None
    # Os tetos são conferidos já (a enxurrada é barrada antes de qualquer trabalho), mas só
    # são COBRADOS depois de o pedido passar na idade, na prontidão e no esquema: uma recusa
    # por `invalid_message`, `not_ready` ou `expired` não gasta vaga nem balde de ninguém.
    charges = direct_admission.rate_charges(session, message_type, body, release=release)
    if not all(rate.can(now, cost) for rate, cost in charges):
        refuse("rate_limited")
        return None
    # Todo comando de entrada traz o instante do app (`ts`); sem ele não há como medir a idade.
    sent_ms = direct_protocol.as_millis(data.get("ts"))
    if sent_ms is None:
        refuse("invalid_message", violation=True)
        return None
    age = direct_admission.age_of(session, sent_ms, release=release)
    if age is None:
        refuse("not_ready")  # a escala de relógio ainda não existe: só soltar passa
        return None
    if age > MAX_COMMAND_AGE_SECONDS:
        refuse("expired")
        return None
    # O movimento que antecedeu o comando entra antes dele, mesmo se o ponteiro atrasou.
    snapshot = data.get("p")
    if isinstance(snapshot, dict):
        moves.apply_snapshot(session, snapshot, heartbeat=False)
        if session.closed:
            return None  # a recusa do instantâneo estourou o limite: nada mais é despachado
    accepted = validate(message_type, body, age)
    if accepted is None:
        refuse("invalid_message", violation=True)
        return None
    return charges, accepted, is_tap, body


def dispatch(  # noqa: PLR0913 - parâmetros diretos do comando já validado
    session: Session,
    data: dict[str, Any],
    command_id: str,
    body: dict[str, Any],
    *,
    now: float,
    charges: Any,
    accepted: Any,
    is_tap: bool,
    accept: Callable[[Session], None],
    track_tap: Callable[[Session, dict[str, Any], dict[str, Any]], Callable[[], None] | None],
    send: Callable[[Session, str, dict[str, Any]], None],
    submit: Submit,
) -> None:
    for rate, cost in charges:
        rate.charge(now, cost)
    accept(session)
    session.remember(command_id)
    start_drag = track_tap(session, data, body) if is_tap else None

    def answered(result: CommandResult) -> None:
        ok = result.status.value == "ok"
        if ok and start_drag is not None:
            start_drag()
        payload: dict[str, Any] = {"k": "ack", "i": command_id, "ok": ok}
        if not ok:
            payload["c"] = result.code or result.status.value
        session.answers[command_id] = payload
        send(session, INPUT_CHANNEL, payload)

    # O código do comando do app é a operação dele no registro (nunca o corpo).
    submit(replace(accepted.command, operation_id=command_id), answered)
