"""Porta do canal direto (WebRTC) entre o app e o PC.

O núcleo decide quem pode abrir o canal, o que cada mensagem vale e quando ele fecha; quem fala
WebRTC (a biblioteca, os candidatos de rede, a impressão digital DTLS) é o adaptador.
"""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Final, Protocol

# Os dois canais de dados que o app abre: o ponteiro (não ordenado, sem retransmissão: o que se
# perde é coberto pelo total acumulado da próxima mensagem) e a entrada (ordenado e confiável:
# cliques, teclas, texto e mídia, mais o `auth` e as respostas).
POINTER_CHANNEL = "pointer"
INPUT_CHANNEL = "input"
# Quanto uma sessão de tela vale sem outra confirmação da API. Quem conta é o agente.
SCREEN_MAX_LIFETIME_SECONDS: Final = 90
# O teto do processo da tela: o do canal de controle, que nunca vive mais que isto. Cada período da
# sessão termina antes, no prazo que o agente conta, e ele encerra o processo.
SCREEN_PROCESS_MAX_SECONDS: Final = 900


class DirectUnavailable(Exception):  # noqa: N818 - o nome diz o que aconteceu
    """O canal direto não pode ser aberto neste PC (biblioteca ausente, oferta recusada)."""


@dataclass(frozen=True, slots=True)
class PeerCallbacks:
    """O que o adaptador avisa ao núcleo, sempre no laço de eventos do agente."""

    # (canal, texto): só mensagens de texto chegam; binário é descartado pelo adaptador.
    on_message: Callable[[str, str], None]
    # Os dois canais abriram.
    on_open: Callable[[], None]
    # O par acabou (queda, falha do teste de consentimento do ICE, o app fechou).
    on_closed: Callable[[], None]


class DirectPeer(Protocol):
    async def accept_offer(self, sdp: str) -> str:
        """Aplica a oferta do app e devolve a resposta (com a impressão digital DTLS do agente)."""
        ...

    async def add_candidate(self, candidate: str, mid: str | None, index: int | None) -> None: ...

    def send(self, channel: str, text: str) -> bool:
        """Envia um texto no canal; `False` se ele não está aberto."""
        ...

    def close_info(self) -> str:
        """Uma linha sobre por que o par fechou (evento e estados), só de rótulos fixos.

        Nunca endereço, SDP, candidato nem conteúdo de mensagem. Vazia se o par não caiu sozinho.
        """
        ...

    async def close(self) -> None: ...


@dataclass(frozen=True, slots=True)
class ScreenViewing:
    """A visualização a que uma sessão de tela pertence: as renovações dela repetem o `id`.

    `id` são 32 hexadecimais sorteados pelo agente (o nome do pedido de parar que a bandeja
    sinaliza)."""

    id: str
    device_name: str | None = None


class ScreenPeer(Protocol):
    async def accept_offer(
        self,
        sdp: str,
        token: str,
        ttl_seconds: int,
        lifetime_seconds: int,
        *,
        viewing: ScreenViewing | None = None,
    ) -> str: ...

    def stop(self) -> None: ...

    def stop_reported(self) -> bool:
        """A sessão entregou ao app o aviso de que o dono parou a tela (`stopped`)?"""
        ...

    async def wait(self) -> None:
        """Espera a medição acabar; levanta se ela falhou sem ter sido parada."""
        ...


DirectPeerFactory = Callable[[PeerCallbacks], DirectPeer]


class ScreenStopHold(Protocol):
    """O pedido de parar de uma visualização, seguro pelo agente entre um processo da tela e o
    seguinte."""

    def asked(self) -> bool:
        """O dono já mandou parar esta visualização?"""
        ...

    def release(self) -> None:
        """Solta o pedido (chamar de novo não faz nada)."""
        ...


ScreenStopKeeper = Callable[[str], ScreenStopHold]
