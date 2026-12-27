"""Estado do canal direto: a sessão aberta e a visualização da tela que atravessa as renovações.

Saiu de `direct.py` sem mudar o comportamento; quem decide sobre ele é o `PcDirectService`."""

import asyncio
from dataclasses import dataclass, field
from typing import Any, Final

from uniover_agent.core.pc.clock_offset import ClockOffset
from uniover_agent.core.pc.direct_messages import SCOPE_PC
from uniover_agent.core.pc.direct_rate import Bucket, Rate
from uniover_agent.core.pc.direct_touch import TouchState
from uniover_agent.ports.pc_direct import DirectPeer, ScreenStopHold

# Quantos comandos aceitos um canal lembra: mais do que os tetos de taxa deixam passar enquanto um
# comando ainda não venceu por idade.
MAX_REMEMBERED_COMMANDS: Final = 2048


class _NoStopHold:
    def asked(self) -> bool:
        return False

    def release(self) -> None:
        return None


def keep_nothing(_viewing: str) -> ScreenStopHold:
    return _NoStopHold()


@dataclass(slots=True)
class ViewingState:
    """A visualização da tela que atravessa as renovações: mesmo canal de controle e aparelho."""

    id: str
    parent: str | None
    device: str | None
    hold: ScreenStopHold
    # Quando a última sessão dela acabou (nulo enquanto uma está aberta).
    ended: float | None = None
    expiry: asyncio.TimerHandle | None = None
    # Quando acabou a primeira sessão que entregou o aviso de parada. Entregue não quer dizer
    # ouvido (o app descarta o que vem de uma sessão que ele já trocou): o pedido fica até o prazo.
    stop_reported_at: float | None = None


@dataclass(slots=True)
class ScreenLease:
    """Até quando a sessão de tela vale: cada período pede uma confirmação nova da API."""

    # No relógio monotônico do serviço.
    deadline: float
    # A chave que o aparelho provou ter na oferta (ver `peer_proof`): a aprovação é conferida de
    # novo a cada período contra ela.
    peer_key: str | None = None
    # A API de agora sabe desta tela. A que volta de uma queda pode ter reiniciado, e só a conhece
    # de novo na próxima extensão.
    known: bool = True


@dataclass(slots=True)
class KeptScreen:
    """A tela cujo canal de controle caiu sem ordem de fim, à espera do próximo do aparelho."""

    parent: str
    device_id: str
    device_name: str | None
    # No relógio monotônico do serviço.
    deadline: float
    watch: asyncio.Task[None] | None = None


@dataclass(slots=True)
class Session:
    id: str
    token: str
    created: float
    token_deadline: float
    lifetime: float
    clock: ClockOffset
    input_rate: Rate
    press_rate: Bucket
    text_rate: Rate
    release_rate: Rate
    pointer_rate: Rate
    tv_rate: Rate
    # O que a API concedeu a este canal (`pc`, `tv`); sem escopos na oferta, só o PC.
    scopes: frozenset[str] = frozenset({SCOPE_PC})
    # O bilhete assinado que a API deu na oferta, para ela reconhecer o canal depois de reiniciar
    # (só vem a quem declara `pc.rtc.reconcile.v1`; sem ele o canal não pode ser reconhecido).
    ticket: str | None = None
    device_id: str | None = None
    device_name: str | None = None
    # A API reconheceu o canal depois da reconexão.
    reconciled: bool = False
    peer: DirectPeer | None = None
    # Os dois canais de dados abriram (o app chegou a este PC).
    opened: bool = False
    authenticated: bool = False
    # Já comandou alguma coisa (movimento ou comando): só então um comando da nuvem o fecha.
    used: bool = False
    # O último número (`seq`) de pedido de entrada da nuvem que o app diz ter emitido antes de usar
    # o canal (`cs` do `auth` e dos comandos): o que a nuvem entrega com número até aqui é anterior
    # à troca de caminho e não fecha o canal.
    cloud_marker: int | None = None
    # A época da página que numerou esses pedidos (`ce`): um `seq` só vale ao lado dela, porque uma
    # página reaberta recomeça a contagem do zero.
    cloud_epoch: str | None = None
    closed: bool = False
    last_rx: float = 0.0
    violations: int = 0
    pointer_seq: int = 0
    # O maior `s` de posição absoluta já aplicado (ou coberto por um toque aceito).
    abs_seq: int = 0
    # O toque e o arrasto sobre a imagem (ver `direct_touch`).
    touch: TouchState = field(default_factory=TouchState)
    totals: list[int] = field(default_factory=lambda: [0, 0, 0, 0])
    lost_pointers: int = 0
    dropped: int = 0
    messages: int = 0
    rtts: list[int] = field(default_factory=list)
    # As teclas e os textos da TV que o canal levou (a soma do fechamento), e os que a TV recusou.
    tv_keys: int = 0
    tv_texts: int = 0
    tv_refused: int = 0
    watchdog: asyncio.Task[None] | None = None
    # Quando o app se autenticou (monotônico).
    ready_at: float | None = None
    # O app já contou por que o canal anterior caiu (uma vez por canal).
    drop_told: bool = False
    # A oferta que abriu a sessão e a resposta dada a ela: a mesma oferta entregue de novo recebe a
    # mesma resposta, sem mexer no canal. `answered`: a resposta já saiu para a API.
    offer: str = field(default="", repr=False)
    answer: str | None = field(default=None, repr=False)
    answered: bool = False
    # Os comandos aceitos (o `i` do app) e a resposta de cada um, nula enquanto ele roda: o mesmo
    # comando enviado de novo não executa outra vez.
    answers: dict[str, dict[str, Any] | None] = field(default_factory=dict, repr=False)

    def remember(self, command_id: str) -> None:
        """Anota o comando aceito, à espera da resposta; o mais antigo sai quando não cabe."""
        self.answers[command_id] = None
        while len(self.answers) > MAX_REMEMBERED_COMMANDS:
            del self.answers[next(iter(self.answers))]
