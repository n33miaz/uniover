"""Captura de um quadro: desktop do usuário ou, na tela de bloqueio, o ajudante."""

import ctypes
import logging
from collections.abc import Callable
from time import monotonic, sleep
from typing import Any

from PIL import Image, ImageGrab

from uniover_agent.adapters.pc_screen_frame import Capture, FrameRequest, encode_frame
from uniover_agent.adapters.pc_windows import USER_DESKTOP

_log = logging.getLogger(__name__)

SECURE_CAPTURE_RETRY_SECONDS = 0.05
# Quanto uma recusa passageira do ajudante pode durar antes de a tela fechar como bloqueada. A troca
# do relógio para a senha na tela de bloqueio passa disso raramente; fechar custa uma reabertura
# inteira no celular. Bem abaixo do prazo de um quadro no celular (10 s).
SECURE_CAPTURE_PATIENCE_SECONDS = 2.0
# Com a trava ligada (ADR 0041), quanto o quadro espera a confirmação do dono: a liberação só
# alcança a tela se este processo ainda existe. Também abaixo do prazo de um quadro.
UNLOCK_PATIENCE_SECONDS = 6.0
UNLOCK_RETRY_SECONDS = 0.25


class DesktopLockedError(RuntimeError):
    """O desktop de entrada deixou de ser o do usuário."""


class DesktopUnlockRequiredError(DesktopLockedError):
    """O ajudante responde, mas a trava espera a confirmação do dono. O contrato da tela não tem
    esse estado: o app recebe `locked`."""


def capture_frame(request: FrameRequest, previous_crc: int | None = None) -> Capture:
    if not _on_user_desktop():
        return _capture_secure(request, previous_crc)
    try:
        return _capture_local(request, previous_crc)
    except OSError:
        # Bloqueio ou UAC entre a leitura do desktop e a captura: o quadro vem do ajudante.
        if _on_user_desktop():
            raise
        return _capture_secure(request, previous_crc)


def _on_user_desktop() -> bool:
    from uniover_agent.adapters.pc_windows import _input_desktop_name  # noqa: PLC0415

    desktop = _input_desktop_name()
    return desktop is not None and desktop.lower() == USER_DESKTOP


def _capture_local(request: FrameRequest, previous_crc: int | None = None) -> Capture:
    # O modo DPI do processo fornece pixels físicos.
    if request.area is not None:
        # Com `all_screens`, o recorte usa o retângulo virtual: monitores à esquerda ou acima do
        # principal têm origem negativa.
        with ImageGrab.grab(bbox=request.area, all_screens=True) as image:
            return encode_frame(image, request, previous_crc)
    # O monitor principal sempre começa em (0, 0).
    metrics = ctypes.windll.user32.GetSystemMetrics
    with ImageGrab.grab(bbox=(0, 0, metrics(0), metrics(1))) as image:
        return encode_frame(image, request, previous_crc)


def _capture_secure(  # noqa: PLR0913 - pontos de troca para os testes
    request: FrameRequest,
    previous_crc: int | None,
    client: Callable[[], Any] | None = None,
    pause: Callable[[float], None] = sleep,
    local: Callable[[FrameRequest, int | None], Capture] | None = None,
    *,
    clock: Callable[[], float] = monotonic,
    patience: float = SECURE_CAPTURE_PATIENCE_SECONDS,
) -> Capture:
    """Tela de bloqueio, UAC ou Ctrl+Alt+Del: o quadro vem do ajudante do serviço do desktop seguro
    (ADR 0036). Sem ele, `DesktopLockedError`, como antes. Uma recusa passageira do ajudante (limite
    de taxa, captura falha na troca de desktop) é tentada de novo por até `patience` segundos, para
    não fechar a tela à toa: fechar obriga o celular a reabrir a tela, um travamento visível."""
    from uniover_agent.adapters import secure_desktop_client  # noqa: PLC0415

    broker = (client or secure_desktop_client.shared_client)()
    if broker is None:
        raise DesktopLockedError
    if request.area is not None:
        left, top, right, bottom = request.area
    else:
        metrics = ctypes.windll.user32.GetSystemMetrics
        left, top, right, bottom = 0, 0, metrics(0), metrics(1)
    shot = None
    local_error: OSError | None = None
    started = clock()
    deadline = started + patience
    while True:
        try:
            shot = broker.capture((left, top, right, bottom))
            break
        except secure_desktop_client.BrokerUserDesktopError:
            # Desbloqueado entre a leitura do desktop e o pedido: o agente captura sozinho. Se o
            # desktop voltou a ser o seguro nesse meio-tempo, a captura local falha: tenta de novo.
            try:
                return (local or _capture_local)(request, previous_crc)
            except OSError as exc:
                local_error = exc
                _log.info(
                    "captura local falhou após o ajudante apontar o desktop do usuário (%s)",
                    type(exc).__name__,
                )
        except secure_desktop_client.BrokerBusyError:
            pass
        except secure_desktop_client.BrokerUnlockRequiredError:
            if clock() >= started + UNLOCK_PATIENCE_SECONDS:
                raise DesktopUnlockRequiredError from None
            pause(UNLOCK_RETRY_SECONDS)
            deadline = clock() + patience  # liberada, uma recusa passageira ainda tem a folga dela
            continue
        if clock() >= deadline:
            # A última falha da captura local fica como causa: o log não é o único rastro dela.
            raise DesktopLockedError from local_error
        pause(SECURE_CAPTURE_RETRY_SECONDS)
    if shot is None:
        raise DesktopLockedError
    width, height, pixels = shot
    image = Image.frombytes("RGB", (width, height), pixels)
    return encode_frame(image, request, previous_crc)
