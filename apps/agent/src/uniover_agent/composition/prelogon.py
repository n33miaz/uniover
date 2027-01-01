r"""Montagem da peça de rede do acesso antes do logon (ADR 0046): `uniover-agent prelogon-service`.

É o serviço `UniOverPrelogon`, iniciado pelo Windows como `LocalService`, com identidade própria (é
por ela que o ajudante da tela de entrada o reconhece). Lê só `%ProgramData%\UniOver\prelogon` e não
carrega nada de arquivos, comandos, TV, área de transferência nem som. Ele não liga o modo: sem o
ajudante, que só existe com o modo ligado e ninguém no Windows, nenhum celular é aceito.

O registro (`logs\prelogon.log`) traz cada passo da partida com o tempo desde que o PC ligou.
"""

import argparse
import asyncio
import contextlib
import logging
import os
import threading
from collections.abc import Sequence
from functools import partial
from pathlib import Path
from typing import Final

from uniover_agent.adapters import secure_desktop_windows as win
from uniover_agent.adapters.pc_direct_aiortc import warm_up_aiortc
from uniover_agent.adapters.prelogon_channel import (
    HelperClient,
    PrelogonTransport,
    default_data_dir,
    load_settings,
)
from uniover_agent.adapters.prelogon_direct import PrelogonPeer
from uniover_agent.adapters.secure_desktop_windows import uptime_seconds
from uniover_agent.adapters.system_clock import SystemClock
from uniover_agent.composition import system
from uniover_agent.core.envelope_gate import EnvelopeGate
from uniover_agent.core.pc.prelogon import PRELOGON_SERVICE, PRELOGON_SID, StartLog
from uniover_agent.core.pc.secure_desktop import service_refusal
from uniover_agent.core.prelogon_service import (
    ApiLink,
    PhoneSession,
    PrelogonEnvelopes,
    PrelogonService,
    PrelogonSettings,
)

_log = logging.getLogger(__name__)

LOG_DIR: Final = "logs"
LOG_FILE: Final = "prelogon.log"
# Como em `secure_desktop.py`, que este serviço não carrega.
LOCK_FILE: Final = "unlock.json"


def main(argv: Sequence[str]) -> int:
    parser = argparse.ArgumentParser(prog="uniover-agent prelogon-service")
    parser.add_argument("--console", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--data-dir", type=Path, default=None, help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    return run_service(console=args.console, data_dir=args.data_dir)


def run_service(*, console: bool = False, data_dir: Path | None = None) -> int:
    """`console`: em primeiro plano, sem o Gerenciador de Serviços (diagnóstico); Ctrl+C para."""
    data = data_dir or default_data_dir()
    system.configure_logging("INFO", str(data / LOG_DIR / LOG_FILE))
    start = StartLog(uptime_seconds)
    start.step("peça de rede iniciada")

    def body(stop: threading.Event) -> int:
        reason = _identity_refusal()
        if reason is not None:
            _log.error("peça de rede fora da identidade do serviço (%s); saindo", reason)
            return system.EXIT_FAILURE
        asyncio.run(_serve(data, stop, start))
        _log.info("peça de rede da tela de entrada parada")
        return system.EXIT_OK

    if console:
        with contextlib.suppress(KeyboardInterrupt):
            return body(threading.Event())
        return system.EXIT_OK
    from uniover_agent.adapters.windows_service import run_as_service  # noqa: PLC0415

    return run_as_service(PRELOGON_SERVICE, body)


def _identity_refusal() -> str | None:
    """Antes da credencial e da rede: este processo é mesmo o serviço, na conta e na sessão dele?
    Registrado sem conta, o Windows o abriria como `LocalSystem`. Na dúvida, recusa."""
    try:
        return service_refusal(win.own_facts(PRELOGON_SID))
    except Exception as exc:
        return f"identidade ilegível: {type(exc).__name__}"


class _Links:
    """O canal com a API de cada configuração. Os esquemas do contrato são lidos uma vez por PC."""

    def __init__(self) -> None:
        self._gate: tuple[str, EnvelopeGate] | None = None

    def __call__(self, settings: PrelogonSettings) -> ApiLink:
        agent = settings.agent_id
        if self._gate is None or self._gate[0] != agent:
            self._gate = (agent, EnvelopeGate(agent))
        gate = self._gate[1]

        def peer(phone: PhoneSession) -> PrelogonPeer:
            return PrelogonPeer(phone, gate, agent, settings.extra_ranges)

        envelopes = PrelogonEnvelopes(agent, gate, SystemClock())
        return ApiLink(PrelogonTransport(settings), envelopes, gate, peer)


def lock_missing() -> bool:
    """A trava foi desligada? O serviço só vê se o arquivo existe: o conteúdo é dos administradores
    e do SYSTEM, então um arquivo presente e inválido não aparece aqui."""
    try:
        os.lstat(win.data_dir() / LOCK_FILE)
    except FileNotFoundError:
        return True
    except OSError:
        return False
    return False


def _version() -> str:
    from uniover_agent.composition.presence import service_version  # noqa: PLC0415

    return service_version()


async def _serve(data: Path, stop_signal: threading.Event, start: StartLog) -> None:
    loop = asyncio.get_running_loop()
    stop = asyncio.Event()

    def forward() -> None:
        # A parada chega numa thread do Gerenciador de Serviços; o laço a vê pelo `Event` dele.
        stop_signal.wait()
        with contextlib.suppress(RuntimeError):  # o laço já terminou
            loop.call_soon_threadsafe(stop.set)

    threading.Thread(target=forward, name="prelogon-stop", daemon=True).start()
    warm_up = asyncio.create_task(warm_up_aiortc())  # a primeira oferta não espera a carga
    service = PrelogonService(
        load=partial(load_settings, data),
        connect=_Links(),
        helper=HelperClient(
            on_ready=partial(start.step, "ajudante da tela de entrada encontrado"),
            lock_missing=lock_missing,
        ),
        version=_version(),
        start=start,
    )
    try:
        await service.run(stop)
    finally:
        warm_up.cancel()
