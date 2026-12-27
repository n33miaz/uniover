"""A passagem sem queda (`run --handover`): os prazos, a sondagem da API, a admissão e a trava."""

import asyncio
import logging
import os
import sys
import time
from collections.abc import Awaitable, Callable
from typing import Protocol

from uniover_agent.adapters.single_instance import ALREADY_RUNNING_MESSAGE, EXIT_ALREADY_RUNNING
from uniover_agent.composition.system import EXIT_HANDOVER_UNSUPPORTED
from uniover_agent.core.api_features import FEATURES_TIMEOUT_SECONDS, HANDOVER_FEATURE
from uniover_agent.ports import Clock

# O mesmo registro da composição da conexão: as linhas saem com o nome de sempre.
_log = logging.getLogger("uniover_agent")
# Quem entende o fechamento 4410 (a passagem de versão): a API só o usa com a sessão que declarou
# isto (senão a antiga sai como substituída).
HANDOVER_CAPABILITY = HANDOVER_FEATURE
# Passagem sem queda (`run --handover`): quanto esta execução espera a API confirmar que a promoveu
# (`agent.handover.accepted.v1`) e quanto tenta saber se a API sabe fazer a passagem. O supervisor
# desiste dela em 60 s contados do início do processo, e passa a ela, por esta variável, o instante
# absoluto (epoch, em segundos) a que o prazo vale (com margem): os prazos daqui são contados do
# começo desta execução e nunca passam dele. Depois da confirmação a antiga já foi mandada sair e
# não reconecta, mas a candidata ainda precisa tomar a trava num prazo finito: se ficar presa, sai
# com o mesmo código de adiamento para o supervisor reiniciar pela versão em uso. Enquanto espera a
# trava, ela avisa no registro a cada `HANDOVER_WAIT_LOG_SECONDS`.
HANDOVER_DEADLINE_ENV = "UNIOVER_HANDOVER_DEADLINE"
HANDOVER_TAKEOVER_SECONDS_ENV = "UNIOVER_HANDOVER_TAKEOVER_SECONDS"
HANDOVER_CONFIRM_SECONDS = 40.0
HANDOVER_TAKEOVER_SECONDS = 30.0
HANDOVER_WAIT_LOG_SECONDS = 30.0
HANDOVER_PROBE_SECONDS = 15.0
HANDOVER_POLL_SECONDS = 0.25
# O que a execução antiga ainda tem em curso termina em até isto antes de ela fechar tudo.
HANDOVER_DRAIN_SECONDS = 2.0
# De quanto em quanto a execução em uso olha se o supervisor pediu a saída ordenada.
HANDOVER_EXIT_POLL_SECONDS = 0.5
# Prazo próprio do preparo da TV (ADB) de quem acabou de virar a dona: passado ele, a TV e os
# comandos `tv.*` seguem sem esperar, e o preparo termina em segundo plano (as capacidades que ele
# declara vão ao `hello` assim que acabar).
HANDOVER_TV_PREPARE_SECONDS = 20.0


class FetchFeatures(Protocol):
    """A consulta do que a API aceita (`fetch_api_features`)."""

    async def __call__(self, base_url: str, wait_seconds: float = ...) -> frozenset[str] | None: ...


class HandoverTimeout(Exception):  # noqa: N818 - nome do domínio
    """A execução anterior não largou a trava da instalação a tempo."""


def handover_budget(confirm_seconds: float) -> float:
    """Quantos segundos esta execução tem para a API confirmar a passagem, contados de agora (o
    começo dela): o prazo próprio, limitado pelo instante absoluto que o supervisor passou."""
    budget = confirm_seconds
    raw = os.environ.get(HANDOVER_DEADLINE_ENV, "")
    try:
        left = float(raw) - time.time()
    except ValueError:
        return budget
    return min(budget, max(1.0, left))


def handover_takeover_budget() -> float:
    """Prazo, após o ACK, para a candidata obter a trava da instalação.

    O supervisor o deriva do pedido de saída, da espera ordenada e da margem. Assim a candidata
    só desiste depois de a antiga poder ter sido derrubada e ainda haver tempo para assumir. Uma
    execução manual conserva o padrão seguro.
    """
    raw = os.environ.get(HANDOVER_TAKEOVER_SECONDS_ENV, "")
    try:
        configured = float(raw)
    except ValueError:
        return HANDOVER_TAKEOVER_SECONDS
    return configured if configured > 0 else HANDOVER_TAKEOVER_SECONDS


async def handover_features(
    api_url: str, clock: Clock, limit: float, *, fetch: FetchFeatures
) -> frozenset[str] | None:
    """O que a API aceita, se ela diz saber passar a conexão para uma versão nova; senão `None`.

    Pergunta por até alguns segundos, medidos no relógio (cada consulta pode gastar até
    `FEATURES_TIMEOUT_SECONDS`, então contar só as esperas passaria do prazo). Sem resposta (API
    dormindo, rede) também é "não": a passagem sem queda só vale com a API confirmando, e o
    supervisor tem o caminho de reserva (troca com o agente parado)."""
    started = clock.monotonic()
    while True:
        features = await fetch(api_url, wait_seconds=FEATURES_TIMEOUT_SECONDS)
        if features is not None:
            return features if HANDOVER_FEATURE in features else None
        if clock.monotonic() - started >= limit:
            return None
        await clock.sleep(2.0)


async def admit(
    agent_id: str,
    *,
    handover: bool,
    enabled: bool,
    probe: Callable[[], Awaitable[frozenset[str] | None]],
    take_identity: Callable[[str], bool],
) -> frozenset[str] | int:
    """A admissão de uma execução: o que a API aceita na partida, ou o código de saída que a recusa.

    O que a API disse aceitar no momento da partida: a passagem sem queda já o perguntou (`probe`),
    e o primeiro `hello` não pode sair mais pobre que o da execução que ela substitui. Sem passagem,
    só a trava da identidade (`take_identity`) decide."""
    if handover and not enabled:
        # A passagem está desligada nesta instalação (`update_handover`): nada é aberto, o
        # supervisor usa o caminho de reserva.
        _log.warning("a passagem sem queda está desligada (update_handover); uso a reserva")
        return EXIT_HANDOVER_UNSUPPORTED
    if handover:
        probed = await probe()
        if probed is None:
            # Antes de tudo: nada foi aberto nem gravado, o supervisor só troca de caminho.
            _log.warning(
                "a API não sabe passar a conexão para uma versão nova; uso o caminho de reserva"
            )
            return EXIT_HANDOVER_UNSUPPORTED
        return probed
    if not take_identity(agent_id):
        # Outra pasta de instalação (ou uma execução manual) já serve esta identidade.
        print(f"Erro: {ALREADY_RUNNING_MESSAGE}", file=sys.stderr)
        _log.error("%s (mesma identidade)", ALREADY_RUNNING_MESSAGE)
        return EXIT_ALREADY_RUNNING
    return frozenset()


async def wait_for_lock(  # noqa: PLR0913 - a trava, o relógio e os prazos, nomeados
    acquire: Callable[[], bool],
    clock: Clock,
    accepted: asyncio.Event,
    *,
    confirm_until: Callable[[], float],
    takeover_seconds: float,
    log_seconds: float,
    poll_seconds: float,
) -> None:
    """Espera a execução antiga largar a trava (`acquire`), ou levanta `HandoverTimeout`.

    Sem a confirmação da API da candidatura de agora (`accepted`), a antiga não foi mandada sair:
    passado o prazo (`confirm_until`, lido a cada volta porque recomeça se a candidatura voltou) ela
    desiste (nada mudou para ninguém) e a trava nem é tentada. Com a confirmação, ela espera o prazo
    de tomada da trava (a antiga sai ao receber o 4410, ou o supervisor a derruba)."""
    logged = clock.monotonic()
    accepted_at: float | None = None
    while True:
        now = clock.monotonic()
        if accepted.is_set():
            if accepted_at is None:
                accepted_at = now
            if await asyncio.to_thread(acquire):
                return
            if now >= accepted_at + takeover_seconds:
                _log.error(
                    "a API me promoveu, mas a execução anterior não largou a trava em %.0f s",
                    takeover_seconds,
                )
                raise HandoverTimeout
            if now - logged >= log_seconds:
                logged = now
                _log.warning("a API me promoveu, mas a execução anterior ainda não largou a trava")
        else:
            # Sem a confirmação de agora (ou ela foi desfeita por um 4409): o prazo da trava
            # só começa a contar da confirmação seguinte.
            accepted_at = None
            if now >= confirm_until():
                _log.error("a API não confirmou a passagem a tempo")
                raise HandoverTimeout
        await clock.sleep(poll_seconds)
