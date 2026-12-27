"""Espera entre reconexões e prazo de cada passo da conexão."""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Final

# Prazo de cada passo da conexão. O transporte já limita a abertura (105 s, a API dormindo acorda
# em até ~1 min); estes prazos são a segunda barreira: nenhum `await` de rede ou de reanúncio pode
# parar o laço para sempre.
CONNECT_TIMEOUT_SECONDS: Final = 120.0
SEND_TIMEOUT_SECONDS: Final = 60.0
ON_CONNECTED_TIMEOUT_SECONDS: Final = 180.0
CLOSE_TIMEOUT_SECONDS: Final = 15.0
# Cada passo declara até quando deve acabar; este é o atraso a mais que ainda se tolera antes de a
# conexão ser dada por parada (ver `ConnectionSupervisor.is_stalled`).
STALL_GRACE_SECONDS: Final = 120.0


@dataclass(frozen=True, slots=True)
class BackoffPolicy:
    base: float = 1.0
    cap: float = 30.0
    # Quanto a conexão precisa durar para a espera voltar ao início.
    stable_after: float = 60.0
    # Espera depois de `replaced`: outra instância do mesmo agente assumiu; evita disputa.
    replaced_wait: float = 60.0
    # Espera depois de o servidor avisar que reinicia (1012/1001): a API nova sobe em segundos,
    # então volta-se logo, com jitter para uma frota de agentes não bater junta na porta.
    restart_wait: float = 0.5
    # Espera depois do 4411 (a API pediu para reconectar já): sorteada entre os dois extremos,
    # para uma frota de agentes não bater junta na instância nova.
    restart_now_min: float = 0.2
    restart_now_max: float = 0.5
    # A troca de conexão que a API pede antes de sair (`api.restart.v1`): intervalo sorteado entre
    # as tentativas, por quanto tempo tentar, prazo de cada uma e até quando ler a anterior.
    swap_retry_min: float = 0.3
    swap_retry_max: float = 0.6
    swap_window: float = 60.0
    swap_attempt_timeout: float = 10.0
    swap_drain: float = 30.0
    # Fração de variação para mais e para menos (0,2 = de 80% a 120%).
    jitter: float = 0.2
    # Prazos de cada passo (ver as constantes acima).
    connect_timeout: float = CONNECT_TIMEOUT_SECONDS
    send_timeout: float = SEND_TIMEOUT_SECONDS
    on_connected_timeout: float = ON_CONNECTED_TIMEOUT_SECONDS
    close_timeout: float = CLOSE_TIMEOUT_SECONDS
    stall_grace: float = STALL_GRACE_SECONDS


class Backoff:
    """Espera exponencial com jitter limitado; sem número máximo de tentativas."""

    def __init__(self, policy: BackoffPolicy, random: Callable[[], float]) -> None:
        self._policy = policy
        self._random = random
        self._attempt = 0

    def next_delay(self, cap: float | None = None) -> float:
        ceiling = self._policy.cap if cap is None else min(cap, self._policy.cap)
        raw = min(ceiling, self._policy.base * (2**self._attempt))
        self._attempt = min(self._attempt + 1, 32)
        factor = 1 + self._policy.jitter * (2 * self._random() - 1)
        # O teto vale também depois do jitter.
        return float(min(ceiling, raw * factor))

    def reset(self) -> None:
        self._attempt = 0
