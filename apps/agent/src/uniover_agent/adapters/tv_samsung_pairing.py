"""Pareamento Samsung: o token do WebSocket vai direto para o Cofre de Credenciais.

A biblioteca aceita `token=`; não há motivo para criar o `token_file` que ela também oferece.
"""

import asyncio
import logging
import time

import websocket

from uniover_agent.adapters.tv_samsung import (
    SAMSUNG_PERMISSION_TIMEOUT_SECONDS,
    SAMSUNG_PORT,
    SamsungClient,
    SamsungFactory,
)
from uniover_agent.adapters.tv_samsung_pin import SamsungPin
from uniover_agent.adapters.tv_samsung_refusal import is_permission_failure, permission_reason
from uniover_agent.adapters.tv_samsung_ws import _SamsungTvWs
from uniover_agent.core.tv.prompt_lease import PermissionScreenRequired, PromptGuard

SAMSUNG_PAIR_TIMEOUT_SECONDS = SAMSUNG_PERMISSION_TIMEOUT_SECONDS
# `close()` é síncrono na biblioteca e algumas TVs não respondem ao fechamento. O pareamento já
# terminou neste ponto; não faz sentido segurar o instalador por isso.
SAMSUNG_CLOSE_TIMEOUT_SECONDS = 3.0
# O prazo do aviso conta no soquete, depois de a conexão abrir. O daqui é só uma rede de segurança e
# precisa ser maior: menor ou igual, o aceite dos últimos instantes chegava e era jogado fora.
SAMSUNG_PAIR_GUARD_SECONDS = 10.0
# Onde a pessoa desfaz, na TV, um "Negar" que ela guardou.
SAMSUNG_REFUSED_MESSAGE = (
    "a TV recusou o UniOver; no menu dela, abra o Gerenciador de Conexão de Dispositivos, "
    "na Lista de Dispositivos, e permita o UniOver"
)
_log = logging.getLogger(__name__)


class SamsungPairingError(Exception):
    """Falha do pareamento Samsung, sem propagar detalhes que podem trazer o token."""


class _PairingWs(_SamsungTvWs):
    """A abertura do pedido da pessoa: registra quando a TV a atendeu e passou a perguntar."""

    def _await_connect(self, connection: websocket.WebSocket, deadline: float) -> None:
        _log.info("permissão da TV Samsung: aviso enviado; esperando a resposta da TV")
        super()._await_connect(connection, deadline)


def _pairing_factory(host: str, token: str | None, name: str) -> SamsungClient:
    # A TV só responde ao WebSocket depois que alguém aceita o aviso: o tempo do socket precisa
    # cobrir a espera inteira, não os 5 s do controle (que estouravam antes do aceite).
    return _PairingWs(
        host, token=token, port=SAMSUNG_PORT, timeout=SAMSUNG_PAIR_TIMEOUT_SECONDS, name=name
    )


async def pair_samsung_tv(  # noqa: PLR0913 - what the driver injects plus the test client
    host: str,
    name: str,
    *,
    guard: PromptGuard,
    token: str | None = None,
    factory: SamsungFactory = _pairing_factory,
    pin: SamsungPin | None = None,
) -> str:
    """Espera o aceite na TV e devolve apenas o token para quem o guarda no cofre.

    Com `token` (o que já estava guardado), uma TV que ainda o reconhece conecta sem mostrar
    aviso nenhum; uma que o esqueceu mostra o aviso "Permitir" e espera. O `name` é sempre o mesmo
    do primeiro pareamento: é a ele que a TV liga a permissão.

    Só abre com uma concessão viva (o celular na tela de espera) e o fim dela fecha a conexão
    pendente: `PermissionScreenRequired` sobe sem ter deixado o aviso na TV.

    Com `pin`, uma TV que mostra outro certificado não recebe o `token`: é pareada como nova.
    """
    started = time.monotonic()

    def answered(how: str) -> None:
        _log.info("permissão da TV Samsung: %s (%.0f s)", how, time.monotonic() - started)

    _log.info("permissão da TV Samsung: pedido recebido")
    client: SamsungClient = factory(host, token, name)
    if isinstance(client, _SamsungTvWs):
        client.pin, client.pair_without_token = pin, True
    try:

        async def wait_for_accept() -> None:
            async with asyncio.timeout(SAMSUNG_PAIR_TIMEOUT_SECONDS + SAMSUNG_PAIR_GUARD_SECONDS):
                await asyncio.to_thread(client.open)

        await guard.under_lease(wait_for_accept, lambda: asyncio.to_thread(client.close))
        if not client.token:
            answered("aceito, mas sem o token da TV")
            raise SamsungPairingError("a TV não entregou o token de pareamento")
        answered("aceito")
        return client.token
    except TimeoutError:
        answered("sem aceite no prazo")
        raise SamsungPairingError("o aviso na TV não foi aceito em até 60 segundos") from None
    except PermissionScreenRequired:
        answered("sem aceite; a tela de espera do celular fechou")
        raise
    except SamsungPairingError:
        raise
    except Exception as exc:
        if permission_reason(exc) == "refused":
            answered("recusado pela TV")
            raise SamsungPairingError(SAMSUNG_REFUSED_MESSAGE) from None
        if is_permission_failure(exc):
            # Tempo esgotado do aviso ou a TV desistindo: nenhum token chegou.
            answered("sem aceite no prazo")
            raise SamsungPairingError("o aviso na TV não foi aceito em até 60 segundos") from None
        answered(f"sem conexão com a TV, {type(exc).__name__}")
        raise SamsungPairingError(
            "não consegui parear com a TV Samsung; confira o endereço, se ela está ligada "
            "e aceite o aviso"
        ) from None
    finally:
        try:
            await asyncio.wait_for(
                asyncio.to_thread(client.close), timeout=SAMSUNG_CLOSE_TIMEOUT_SECONDS
            )
        except Exception:
            _log.warning("falha ao fechar o canal Samsung depois do pareamento")
