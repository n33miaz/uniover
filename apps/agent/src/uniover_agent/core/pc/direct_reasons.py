"""Os motivos de fim de um canal direto e os códigos de recusa da oferta.

Saiu de `direct.py` sem mudar o comportamento."""

from typing import Final

REASON_REQUESTED: Final = "requested"
REASON_REPLACED: Final = "replaced"
REASON_SHUTDOWN: Final = "shutdown"
REASON_DISCONNECTED: Final = "disconnected"
REASON_FAILED: Final = "failed"
REASON_IDLE: Final = "idle"
REASON_CONNECT_TIMEOUT: Final = "connect_timeout"
REASON_LIFETIME: Final = "lifetime"
REASON_REVOKED: Final = "revoked"
REASON_CLOUD: Final = "cloud"
# A pessoa perdeu um dos escopos (o do PC ou o da TV) mas não o acesso todo: o app abre outro já.
REASON_RESCOPED: Final = "rescoped"
# Os motivos que o app diz no `bye` ao fechar o canal por conta própria (a página saiu de vista, a
# tela fechou, o canal parou de responder...). Só estes viram `peer_<motivo>`; qualquer outro texto
# vira `peer_other`, para o registro nunca levar o que o par quiser escrever.
PEER_BYE_REASONS: Final = frozenset(
    {"hidden", "stopped", "stalled", "closed", "account", "rescope", "renew", "failed"}
)
# Destes, os que contam uma queda, e não um pedido de fim: a tela aberta espera o próximo canal.
PEER_DROP_REASONS: Final = frozenset({"stalled", "closed", "renew", "failed"})
# Os motivos que o contrato aceita em `pc.rtc.close.v1` (a API manda) e em `pc.rtc.closed.v1`.
KNOWN_REASONS: Final = frozenset(
    {
        REASON_REQUESTED,
        REASON_REPLACED,
        REASON_SHUTDOWN,
        REASON_DISCONNECTED,
        REASON_FAILED,
        REASON_IDLE,
        REASON_CONNECT_TIMEOUT,
        REASON_LIFETIME,
        REASON_REVOKED,
        REASON_CLOUD,
        REASON_RESCOPED,
    }
)

# Recusas da oferta (`command.result.v1`, código estável).
REFUSED_UNAVAILABLE: Final = "rtc_unavailable"
REFUSED_FAILED: Final = "rtc_failed"
# O fechamento daquela sessão chegou antes da oferta (ou durante ela): nenhum canal nasce de uma
# sessão que a API já mandou fechar.
REFUSED_CLOSED: Final = "rtc_closed"


def peer_failure_reason(unavailable: bool, timed_out: bool) -> str:
    """Por que o par da tela não respondeu à oferta, quando ninguém a parou no meio."""
    if timed_out:
        return "accept_timeout"
    return "peer_unavailable" if unavailable else "peer_failed"
