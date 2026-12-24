"""A recusa de um `SendInput`: o erro que ela levanta e a causa, a partir do que foi medido.

Só regras puras, testadas em qualquer sistema. As medidas (o desktop de entrada e a integridade da
janela em primeiro plano) ficam em `pc_windows.py`, que continua oferecendo estes nomes.
"""

from typing import Final

from uniover_agent.ports.pc import (
    CAUSE_ELEVATED_WINDOW,
    CAUSE_SESSION_LOCKED,
    CAUSE_UNKNOWN,
    PcInputRefused,
)


class PartialSendError(PcInputRefused):
    """O Windows aceitou só parte dos eventos de um lote (`sent` deles, os primeiros).

    `cause` diz por quê, quando o adaptador conseguiu medir (ver `classify_refusal`)."""

    def __init__(
        self, sent: int, requested: int, cause: str = CAUSE_UNKNOWN, detail: str = ""
    ) -> None:
        super().__init__(
            f"o Windows aceitou {sent} de {requested} eventos de entrada", cause, detail
        )
        self.sent = sent


# Níveis de integridade do Windows (o RID do SID obrigatório): baixo, médio, alto, sistema.
INTEGRITY_LOW: Final = 0x1000
INTEGRITY_MEDIUM: Final = 0x2000
INTEGRITY_HIGH: Final = 0x3000
INTEGRITY_SYSTEM: Final = 0x4000
# Nome do desktop do usuário logado; a tela de bloqueio e o UAC rodam em outro (`Winlogon`).
USER_DESKTOP: Final = "default"


def integrity_name(level: int | None) -> str:
    """O nível de integridade em texto fixo, para o registro."""
    if level is None:
        return "desconhecido"
    if level >= INTEGRITY_SYSTEM:
        return "sistema"
    if level >= INTEGRITY_HIGH:
        return "alto"
    if level >= INTEGRITY_MEDIUM:
        return "médio"
    return "baixo"


def classify_refusal(desktop: str | None, foreground: int | None, own: int | None) -> str:
    """A causa de um `SendInput` recusado, a partir do que foi medido depois da recusa.

    `desktop` é o nome do desktop que recebe a entrada agora (`None` se nem dá para abri-lo: é o
    desktop seguro, como a tela de bloqueio ou o UAC); `foreground` e `own` são os níveis de
    integridade da janela em primeiro plano e deste processo. Um desktop que não é o do usuário
    vale como PC bloqueado; uma janela com integridade acima da deste processo, como janela de
    administrador na frente (o Windows impede de propósito, UIPI); o resto não se sabe."""
    if desktop is None or desktop.lower() != USER_DESKTOP:
        return CAUSE_SESSION_LOCKED
    if foreground is not None and own is not None and foreground > own:
        return CAUSE_ELEVATED_WINDOW
    return CAUSE_UNKNOWN
