"""Resumo de um comando de texto: o que ele fez, por qual canal e a duração de cada fase."""

from dataclasses import dataclass

from uniover_agent.core.tv.text_edit_plan import CHANNEL_NONE


@dataclass(slots=True)
class _Trace:
    """O que um comando de texto fez e quanto cada fase levou. Nunca guarda o texto."""

    queued: float
    previous: int = 0
    delete: int = 0
    insert: int = 0
    groups: int = 0
    channel: str = CHANNEL_NONE
    adb_unavailable: str | None = None
    adb_wait: float | None = None
    outcome: str = "ok"
    lock_wait: float = 0.0
    wake: float = 0.0
    erase: float = 0.0
    typing: float = 0.0
    total: float = 0.0

    def line(self) -> str:
        def ms(seconds: float) -> int:
            return round(seconds * 1000)

        adb = "-" if self.adb_wait is None else str(ms(self.adb_wait))
        groups = f"grupos={self.groups} " if self.groups > 1 else ""
        fallback = f" adb_indisponivel={self.adb_unavailable}" if self.adb_unavailable else ""
        return (
            f"texto anterior={self.previous} apagar={self.delete} inserir={self.insert} "
            f"{groups}"
            f"canal={self.channel}{fallback} resultado={self.outcome} | ms "
            f"vez={ms(self.queued + self.lock_wait)} adb={adb} wake={ms(self.wake)} "
            f"apagar={ms(self.erase)} digitar={ms(self.typing)} total={ms(self.total)}"
        )
