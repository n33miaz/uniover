"""Tipos e códigos dos handlers da TV: os códigos que voltam num resultado, os envelopes de
comando que a fila carrega e os protocolos que os handlers pedem à sessão."""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Final, Protocol

from uniover_agent.core.domain import Command
from uniover_agent.core.tv.session_types import PowerOffResult, PowerOnResult

# Esquemas de link que podem ser abertos na TV. `intent://` e afins ficam de fora de propósito: o
# contrato só fixa o formato do link, quem decide o que pode ser aberto é este agente.
DEFAULT_LINK_SCHEMES: Final = frozenset({"https", "http", "market", "vnd.youtube"})

KEY_BLOCKED: Final = "key_blocked"
# Um `POWER` ignorado por repetir o anterior (resultado interno; no fio continua `ok`).
POWER_IGNORED: Final = "power_repeat_ignored"
UNSUPPORTED: Final = "unsupported"
LINK_SCHEME_BLOCKED: Final = "link_scheme_not_allowed"
INVALID_TARGET: Final = "invalid_target"
# A tecla perde o sentido depois da espera pela sessão; a API já pode ter desistido do toque.
KEY_MAX_AGE_SECONDS: Final = 1.5
# A parada do próprio laço do agente não conta para `KEY_MAX_AGE_SECONDS` (ver `LoopProgress`), mas
# nenhuma tecla passa desta idade inteira, com a parada: não se executa um toque de minutos atrás.
# Abaixo dos prazos de quem espera a resposta (6,5 s no canal direto, 8 s na API) e nenhum dos dois
# reenvia a tecla: ela nunca chega à TV depois de o app já ter desistido dela.
KEY_STALLED_MAX_AGE_SECONDS: Final = 4.0
# Toques que chegam juntos com a sessão pronta são todos intencionais. Só se junta uma repetição
# depois desta espera, que indica que a abertura da sessão segurou a fila. A parada do laço do
# agente não conta: as teclas tocadas durante ela foram intencionais e vão todas, na ordem.
KEY_COALESCE_AFTER_SECONDS: Final = 0.3
AGENT_TIMEOUT: Final = "agent_timeout"
# O canal direto que mandou a tecla fechou antes de ela chegar à TV.
CHANNEL_CLOSED: Final = "channel_closed"
# O caminho de quem chegou pelo canal direto (`TimedKeyCommand.path`).
PATH_DIRECT: Final = "canal direto"
# A tecla passou da validade contada desde o envio: o mesmo código dos comandos velhos do PC.
EXPIRED: Final = "expired"


@dataclass(frozen=True, slots=True)
class TimedKeyCommand(Command):
    """Chegada no agente e tecla mais recente, sem mudar o contrato recebido."""

    received_at: float = 0.0
    is_latest: Callable[[], bool] | None = None
    # Idade desde o envio pela API, medida NA CHEGADA (pelo `ClockOffset`): a espera aqui dentro
    # soma por cima. `None` sem referência de relógio (API antiga, recém-conectado, canal direto):
    # a idade conta só desde a chegada, como antes.
    sent_age: float | None = None
    # Só nas teclas do canal direto: a sessão dele ainda vale? Fechada, a tecla não chega à TV.
    is_valid: Callable[[], bool] | None = None
    # Por onde chegou (nuvem ou canal direto) e o instante da chegada em `perf_counter_ns`: só para
    # medir os trechos da tecla (`KeyTimings`); `0` sem medida.
    path: str | None = None
    received_ns: int = 0


@dataclass(frozen=True, slots=True)
class ValidatedCommand(Command):
    """Comando do canal direto com a validade da sessão que o mandou (como `TimedKeyCommand`)."""

    is_valid: Callable[[], bool] | None = None


class PackageLauncher(Protocol):
    """Abre um app pelo nome do pacote (o canal ADB; sem ele o pedido é recusado)."""

    async def launch_package(self, package: str) -> None: ...


class TvControl(Protocol):
    """O que os handlers pedem à sessão da TV (o `TvSessionManager` implementa)."""

    async def send_key(
        self, key: str, direction: str = "SHORT", *, validate: Callable[[], None] | None = None
    ) -> bool | None: ...

    async def launch_link(self, link: str) -> None: ...

    async def send_text(self, text: str) -> None: ...

    async def wake(self) -> None: ...

    async def power_off(self) -> PowerOffResult: ...


class TvPowerOnControl(Protocol):
    """Quem liga a TV a pedido de uma pessoa (o `TvSessionManager`)."""

    async def power_on(self) -> PowerOnResult: ...


class TextEditor(Protocol):
    """Faz o campo em foco na TV passar a ter um texto (a diferença ou o campo inteiro)."""

    async def set_text(
        self, text: str, *, queued: float = 0.0, validate: Callable[[], None] | None = None
    ) -> None: ...


class LoopElapsed(Protocol):
    """Quanto o laço andou desde um instante, sem as paradas dele (`LoopProgress.elapsed_since`)."""

    def __call__(self, moment: float, *, strict: bool = False) -> float: ...
