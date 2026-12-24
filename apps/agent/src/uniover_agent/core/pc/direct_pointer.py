"""O movimento do ponteiro no canal direto: os totais acumulados e as posições do arrasto.

Saiu de `direct.py` sem mudar o comportamento; quem abre e fecha o canal é o `PcDirectService`."""

from collections.abc import Callable
from typing import Any, Final

from uniover_agent.core.domain import Command
from uniover_agent.core.envelope_gate import Accepted
from uniover_agent.core.pc.absolute import ABS_POINTER_TYPE, MAX_ABS_SEQ
from uniover_agent.core.pc.direct_protocol import as_int
from uniover_agent.core.pc.direct_session import Session
from uniover_agent.core.pc.handlers import MAX_POINTER_DELTA, MAX_SCROLL_DELTA, POINTER_TYPE

# Peças em que um deslocamento acumulado grande é dividido (os limites do contrato são por comando).
MAX_POINTER_CHUNKS: Final = 8


class PointerMoves:
    """Transforma as mensagens de movimento em comandos `pc.*` já validados, na ordem do app."""

    def __init__(
        self,
        *,
        validate: Callable[[str, dict[str, Any], float], Accepted | None],
        submit: Callable[[Command], None],
        accepted: Callable[[Session], None],
        violation: Callable[[Session], None],
        screen_open_for: Callable[[Session], bool],
    ) -> None:
        self._validate = validate
        self._submit = submit
        self._accepted = accepted
        self._violation = violation
        self._screen_open_for = screen_open_for

    def on_absolute(self, session: Session, data: dict[str, Any], now: float) -> None:
        """Uma posição absoluta do dedo sobre a imagem da tela (`s` crescente, sem resposta)."""
        if not self._screen_open_for(session):
            session.dropped += 1  # a tela fechou: o app para de mandar assim que souber
            return
        seq = as_int(data.get("s"))
        if seq is None or not 0 < seq <= MAX_ABS_SEQ:
            self._violation(session)
            return
        if seq <= session.abs_seq:
            session.dropped += 1  # chegou depois de uma mais nova (ou de um toque): já não vale
            return
        if not session.pointer_rate.allow(now):
            session.dropped += 1  # a próxima posição corrige: absoluta não acumula erro
            return
        self._apply_drag_position(session, data, seq)

    def _apply_drag_position(self, session: Session, data: dict[str, Any], seq: int) -> None:
        body: dict[str, Any] = {key: data.get(key) for key in ("m", "l", "u", "v", "w", "h")}
        body["seq"] = seq
        accepted = self._validate(ABS_POINTER_TYPE, body, 0.0)
        if accepted is None:
            self._violation(session)
            return
        if not session.touch.held:
            # Fora de um arrasto, ou antes de o `DOWN` que o abre ter executado: mover o ponteiro
            # agora o tiraria do ponto onde o botão vai ser apertado. A próxima posição (ou o `UP`,
            # que leva o ponto) corrige.
            session.dropped += 1
            return
        session.abs_seq = seq
        self._accepted(session)
        self._submit(accepted.command)

    def apply_snapshot(self, session: Session, data: dict[str, Any], *, heartbeat: bool) -> None:
        """Aplica o que falta para chegar ao total do app (`s` número, `x y w h` totais)."""
        seq = as_int(data.get("s"))
        values = [as_int(data.get(key)) for key in ("x", "y", "w", "h")]
        totals = [value for value in values if value is not None]
        if seq is None or len(totals) != len(values):
            self._violation(session)
            return
        if seq <= session.pointer_seq:
            return  # repetida, ou chegou depois de uma mais nova: o total dela já foi aplicado
        if session.pointer_seq > 0:
            session.lost_pointers += seq - session.pointer_seq - 1
        session.pointer_seq = seq
        delta = [new - old for new, old in zip(totals, session.totals, strict=True)]
        session.totals = totals
        self._accepted(session)
        self._emit_pointer(session, delta, heartbeat=heartbeat)

    def _emit_pointer(self, session: Session, delta: list[int], *, heartbeat: bool) -> None:
        limits = (MAX_POINTER_DELTA, MAX_POINTER_DELTA, MAX_SCROLL_DELTA, MAX_SCROLL_DELTA)
        if not any(delta):
            if heartbeat:
                self._submit_pointer(session, [0, 0, 0, 0])
            return
        remaining = list(delta)
        for _ in range(MAX_POINTER_CHUNKS):
            chunk = [
                max(-limit, min(limit, value))
                for value, limit in zip(remaining, limits, strict=True)
            ]
            remaining = [value - part for value, part in zip(remaining, chunk, strict=True)]
            self._submit_pointer(session, chunk)
            if not any(remaining):
                return
        session.dropped += 1  # um salto absurdo (acima de 8 comandos): o resto não é aplicado

    def _submit_pointer(self, session: Session, chunk: list[int]) -> None:
        body: dict[str, Any] = {"dx": chunk[0], "dy": chunk[1]}
        if chunk[2]:
            body["scrollX"] = chunk[2]
        if chunk[3]:
            body["scrollY"] = chunk[3]
        accepted = self._validate(POINTER_TYPE, body, 0.0)
        if accepted is None:
            session.dropped += 1
            return
        self._submit(accepted.command)
