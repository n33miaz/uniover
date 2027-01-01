"""Pareamento do agente com a API e o comando `status`."""

import logging
import platform
import re
import socket
import sys
from collections.abc import Callable
from pathlib import Path
from urllib.parse import quote

from uniover_agent.adapters.absence_diary import windows_uptime_seconds
from uniover_agent.adapters.local_config import save_agent_config
from uniover_agent.adapters.local_networks import WakeTarget, local_wake_target
from uniover_agent.adapters.pairing_http import HttpPairingClient, probe_api
from uniover_agent.adapters.pairing_page import (
    can_open_browser,
    open_connection_page,
    open_site,
    write_connected_page,
    write_failed_page,
    write_pairing_page,
    write_progress_page,
)
from uniover_agent.adapters.qr_terminal import render_ascii, render_for
from uniover_agent.adapters.site_link import SiteLink
from uniover_agent.adapters.system_clock import SystemClock
from uniover_agent.composition.pc_files_access import reset_after_pairing
from uniover_agent.composition.system import _NOT_PAIRED, EXIT_FAILURE, EXIT_OK, agent_version
from uniover_agent.config import Settings, config_path, connection_page_path, require_api_url
from uniover_agent.core import PairAgent, PairedAgent
from uniover_agent.ports import (
    PairingDenied,
    PairingError,
    PairingExpired,
    PairingInfo,
    PairingTicket,
    SecretStore,
)

_log = logging.getLogger("uniover_agent")

# Quantas vezes a instalação troca sozinha um código vencido (cada um vale 10 min).
_RENEWALS = 11


def _sanitize(text: str, pattern: str, limit: int, fallback: str) -> str:
    cleaned = re.sub(pattern, "-", text).strip(" ._-()")[:limit].strip()
    return cleaned or fallback


def pairing_info(name: str | None) -> PairingInfo:
    """Nome, plataforma e versão no alfabeto e tamanho que a API aceita."""
    host = name or socket.gethostname()
    return PairingInfo(
        agent_name=_sanitize(host, r"[^\w ._()-]", 60, "agente"),
        platform=_sanitize(
            f"{platform.system()} {platform.release()}", r"[^A-Za-z0-9._ -]", 30, "pc"
        ),
        agent_version=_sanitize(agent_version(), r"[^A-Za-z0-9.+_-]", 30, "0.0.0"),
    )


StoreFactory = Callable[[], SecretStore]


def approval_link(api_url: str, user_code: str) -> str:
    """Link que abre a aprovação do dispositivo já com o código preenchido."""
    return f"{api_url}/ajustes/dispositivos?codigo={quote(user_code)}"


def print_qr(link: str) -> None:
    """Imprime o QR do link; falha de desenho é só um aviso (o código escrito basta)."""
    try:
        try:
            print(render_for(link))
        except UnicodeEncodeError:
            print(render_ascii(link))
    except Exception:
        _log.warning("não consegui desenhar o QR; use o código escrito")


def _update_page(write: Callable[[Path], None]) -> None:
    """Reescreve a página do QR; falha de disco é só um aviso."""
    try:
        write(connection_page_path())
    except OSError as exc:
        _log.warning("não consegui atualizar a página do QR (%s)", type(exc).__name__)


async def _pair_renewing(
    use_case: PairAgent, info: PairingInfo, show: Callable[[PairingTicket], None], renewals: int
) -> PairedAgent:
    """Código vencido na instalação: pede outro e o mostra no lugar, sem a pessoa fazer nada."""
    for _ in range(renewals):
        try:
            return await use_case(info, show)
        except PairingExpired:
            _log.info("o código venceu; mostrando um novo")
    return await use_case(info, show)


def _leave_old_files_grant(settings: Settings, api_url: str, agent_id: str) -> None:
    """A permissão dos arquivos era do pareamento de antes, talvez de outra conta: sai antes de o
    novo valer, e sem isso ele falha."""
    try:
        reset_after_pairing(settings, api_url, agent_id)
    except OSError as exc:
        raise PairingError(
            f"não consegui retirar a permissão antiga dos arquivos ({type(exc).__name__}). "
            "Rode `uniover-agent pair` de novo."
        ) from exc


async def _open_site_link(api_url: str, use_case: PairAgent) -> SiteLink | None:
    """Abre a página já com a conta aberta neste PC para ligá-lo sem QR; sem ela, o QR serve."""
    if not can_open_browser():
        return None
    link = SiteLink(api_url, use_case.claim)
    try:
        url = await link.open()
        if url is not None:
            open_site(url)
    except OSError as exc:
        _log.warning("não consegui abrir a página de conectar (%s)", type(exc).__name__)
    return link


async def pair(  # noqa: PLR0913 - o instalador soma uma opção a cada passo
    settings: Settings,
    open_store: StoreFactory,
    name: str | None,
    *,
    if_needed: bool = False,
    no_browser: bool = False,
    installing: bool = False,
    site: bool = True,
) -> int:
    api_url = require_api_url(settings)
    store = open_store()
    if if_needed and settings.agent_id and store.get(settings.agent_id) is not None:
        print("Este PC já está pareado com o UniOver.")
        return EXIT_OK
    use_case = PairAgent(HttpPairingClient(api_url), store, SystemClock())

    site_link: SiteLink | None = None

    def show(ticket: PairingTicket) -> None:
        link = approval_link(api_url, ticket.user_code)
        print(f"\nCódigo de pareamento: {ticket.user_code}")
        print("\nEscaneie com o celular de quem administra o UniOver:\n")
        print_qr(link)
        try:
            page = connection_page_path()
            write_pairing_page(page, link, ticket.user_code, installing=installing)
            if not no_browser and can_open_browser():
                open_connection_page(page)
        except OSError as exc:
            _log.warning("não consegui preparar a página do QR (%s)", type(exc).__name__)
        print(
            f"\nOu abra o app ({api_url}) e aprove este código "
            f"em até {ticket.expires_in // 60} minutos."
        )
        print("Aguardando a aprovação...")

    try:
        if installing and site:
            site_link = await _open_site_link(api_url, use_case)
        paired = await _pair_renewing(
            use_case, pairing_info(name), show, _RENEWALS if installing else 0
        )
        _leave_old_files_grant(settings, api_url, paired.agent_id)
    except PairingExpired:
        _update_page(write_failed_page)
        print("O código venceu. Rode `uniover-agent pair` de novo.", file=sys.stderr)
        return EXIT_FAILURE
    except PairingDenied:
        _update_page(write_failed_page)
        print("O pareamento foi recusado no app.", file=sys.stderr)
        return EXIT_FAILURE
    except PairingError as exc:
        if connection_page_path().exists():
            _update_page(write_failed_page)
        print(f"Falha no pareamento: {exc}", file=sys.stderr)
        return EXIT_FAILURE
    finally:
        if site_link is not None:
            await site_link.close()

    if installing:
        # O instalador ainda tem a TV e a tarefa pela frente e é ele quem escreve o "Pronto".
        _update_page(
            lambda page: write_progress_page(
                page,
                "Este PC já está na sua conta. Agora procurando a TV…",
                "tv",
                f"{paired.name or socket.gethostname()} conectado",
            )
        )
    else:
        _update_page(write_connected_page)

    # O token já está no cofre; agora o `agentId` vai para a configuração local do usuário.
    try:
        save_agent_config(config_path(), api_url=api_url, agent_id=paired.agent_id)
    except OSError as exc:
        print(
            f"Pareado, mas não consegui gravar a configuração ({type(exc).__name__}). "
            f"Defina UNIOVER_AGENT_ID={paired.agent_id} e UNIOVER_API_URL.",
            file=sys.stderr,
        )
        return EXIT_FAILURE
    print(f"Pareado como '{paired.agent_id}'. Token guardado no cofre de credenciais.")
    print("Agora rode `uniover-agent run`.")
    return EXIT_OK


async def status(settings: Settings, open_store: StoreFactory) -> int:
    agent_id = settings.agent_id
    if not agent_id or open_store().get(agent_id) is None:
        print(_NOT_PAIRED)
        return EXIT_OK
    api_url = require_api_url(settings)
    print(f"Pareado como '{agent_id}'; token no cofre de credenciais.")
    # Não abre o canal do agente: uma segunda conexão derrubaria a do agente em execução.
    reachable = await probe_api(api_url)
    print(f"API {'alcançável' if reachable else 'sem resposta (pode estar acordando)'}: {api_url}")
    for line in recovery_lines(windows_uptime_seconds(), local_wake_target()):
        print(line)
    return EXIT_OK


def recovery_lines(uptime_seconds: float | None, target: WakeTarget | None) -> list[str]:
    """Há quanto tempo o PC está ligado (volta de uma queda) e o MAC para acordá-lo pela rede.

    Só lê o próprio PC: nada sai pela rede e nenhum ajuste da máquina muda."""
    lines: list[str] = []
    if uptime_seconds is not None:
        hours, minutes = divmod(int(uptime_seconds) // 60, 60)
        lines.append(
            f"Ligado há {hours} h {minutes} min." if hours else f"Ligado há {minutes} min."
        )
    if target is not None:
        note = "" if target.wired else " (Wi-Fi: o Wake-on-LAN costuma exigir cabo)"
        lines.append(f"MAC para o Wake-on-LAN: {target.mac}{note}")
    return lines
