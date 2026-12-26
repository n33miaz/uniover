"""O resumo de um canal direto que fechou: a soma da TV, o detalhe da queda e as linhas do registro.

Saiu de `direct.py` sem mudar o comportamento; só lê a sessão, que o `PcDirectService` fecha."""

import contextlib
import logging
import statistics
from collections.abc import Callable

from uniover_agent.core.pc.direct_messages import SCOPE_TV
from uniover_agent.core.pc.direct_protocol import as_int, bucket
from uniover_agent.core.pc.direct_session import Session
from uniover_agent.core.pc.direct_types import TvCounts

Record = Callable[[str, str, str], None]

# O mesmo nome de antes da separação: os filtros e a leitura do registro não mudam.
_log = logging.getLogger("uniover_agent.core.pc.direct")


def drop_detail(session: Session, now: float) -> str:
    """Por que o par caiu sem `bye`: há quanto tempo calou, o evento e os estados."""
    silent = max(0.0, now - session.last_rx)
    info = ""
    if session.peer is not None:
        with contextlib.suppress(Exception):
            info = session.peer.close_info()
    return f"sem `bye`; último recebido há {silent:.1f} s" + (f"; {info}" if info else "")


_DROP_EVENTS = frozenset(
    {"input-close", "pointer-close", "connection-failed", "connection-closed"}
    | {"disconnected", "stalled", "bye"}
)
_CONNECTION_STATES = frozenset(
    {"new", "connecting", "connected", "disconnected", "failed", "closed"}
)
_ICE_STATES = frozenset(
    {"new", "checking", "connected", "completed", "disconnected", "failed", "closed"}
)
_SCTP_STATES = frozenset({"connecting", "connected", "closed"})
_MAX_DROP_MILLIS = 3_600_000


def log_drop_report(session: Session, data: dict[str, object]) -> None:
    """O que o app viu quando o canal anterior caiu: uma linha, só de rótulos fixos e números.

    O que não está na lista vira `?`: o registro nunca leva o que o par quiser escrever."""

    def label(key: str, known: frozenset[str]) -> str:
        value = data.get(key)
        return value if isinstance(value, str) and value in known else "?"

    def millis(key: str) -> int | None:
        value = as_int(data.get(key))
        return value if value is not None and 0 <= value <= _MAX_DROP_MILLIS else None

    def flag(key: str) -> str:
        value = data.get(key)
        return ("sim" if value else "não") if isinstance(value, bool) else "?"

    rtt, silent = millis("rtt"), millis("ms")
    _log.info(
        "queda anterior do canal direto, vista pelo app (sessão %s): evento %s; conexão %s; "
        "ICE %s; SCTP %s; RTT %s; último recebido há %s; página à vista %s; aparelho online %s",
        session.id[:8],
        label("e", _DROP_EVENTS),
        label("cs", _CONNECTION_STATES),
        label("is", _ICE_STATES),
        label("ss", _SCTP_STATES),
        "?" if rtt is None else f"{rtt} ms",
        "?" if silent is None else f"{silent / 1000:.1f} s",
        flag("vis"),
        flag("on"),
    )


def has_tv_sum(session: Session) -> bool:
    """O canal levou algo da TV: só então a API é avisada de um fechamento que ela pediu."""
    counts = tv_counts(session)
    return counts is not None and (counts.keys > 0 or counts.texts > 0)


def tv_counts(session: Session) -> TvCounts | None:
    """A soma da TV do canal: só de um canal com o escopo `tv` que chegou a autenticar."""
    if SCOPE_TV not in session.scopes or not session.authenticated:
        return None
    return TvCounts(session.tv_keys, session.tv_texts)


def summarize(
    session: Session, reason: str, detail: str, *, now: float, record: Record | None
) -> None:
    """O ciclo do canal: uma linha no registro (INFO) e, se autenticou, uma no diagnóstico.

    Nenhuma das duas leva endereço, SDP, candidato nem token: só motivo, duração, RTT e perdas
    (e, se o par caiu sem `bye`, o `detail`: silêncio, evento e estados da conexão).
    """
    median = statistics.median(session.rtts) if session.rtts else None
    if session.authenticated:
        _log.info(
            "canal direto fechado (sessão %s): motivo %s; escopos %s; aberto por %.0f s; "
            "RTT %s; movimentos perdidos %d; mensagens %d%s%s",
            session.id[:8],
            reason,
            "+".join(sorted(session.scopes)),
            now - (session.ready_at if session.ready_at is not None else session.created),
            bucket(median, (10, 30, 100, 300)),
            session.lost_pointers,
            session.messages,
            (
                f"; TV pelo canal: {session.tv_keys} teclas, {session.tv_texts} textos, "
                f"{session.tv_refused} recusados pela TV"
                if SCOPE_TV in session.scopes
                else ""
            ),
            f"; {detail}" if detail else "",
        )
    else:
        _log.info(
            "canal direto fechado antes de autenticar (sessão %s): motivo %s; %.1f s depois "
            "da oferta; os canais de dados %s%s",
            session.id[:8],
            reason,
            now - session.created,
            "abriram" if session.opened else "não abriram",
            f"; {detail}" if detail else "",
        )
    if record is None or not session.authenticated:
        return
    lost = "sem perda" if session.lost_pointers == 0 else "com perda de movimentos"
    record(
        "pc.direct_closed",
        "info",
        f"canal direto fechado ({reason}); RTT {bucket(median, (10, 30, 100, 300))}; {lost}",
    )
