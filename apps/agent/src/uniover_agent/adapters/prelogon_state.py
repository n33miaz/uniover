"""O estado do acesso antes do logon (ADR 0046) neste PC, lido sem privilégio: a partida do serviço
dele, no registro, e se ele está no ar. O campo do `unlock.json` só administradores leem."""

import sys
from typing import Final, Literal

from uniover_agent.adapters.windows_service import query_state

PrelogonState = Literal["on", "stopped", "off", "not_installed", "unknown"]

_SERVICE: Final = "UniOverPrelogon"
_KEY: Final = rf"SYSTEM\CurrentControlSet\Services\{_SERVICE}"
_DISABLED: Final = 4  # SERVICE_DISABLED
_TEXTS: Final[dict[PrelogonState, str]] = {
    "on": "ligado",
    "stopped": "ligado, mas o serviço está parado",
    "off": "desligado",
    "not_installed": "não instalado",
    "unknown": "estado desconhecido",
}


def prelogon_state() -> PrelogonState:
    """`off` só com o serviço parado e a partida desativada."""
    if sys.platform != "win32":
        return "not_installed"
    import winreg  # noqa: PLC0415 - só existe no Windows

    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, _KEY) as key:
            disabled = winreg.QueryValueEx(key, "Start")[0] == _DISABLED
    except FileNotFoundError:
        return "not_installed"
    except OSError:
        return "unknown"
    service = query_state(_SERVICE)
    if service == "stopped":
        return "off" if disabled else "stopped"
    return "on" if service in {"running", "starting"} and not disabled else "unknown"


def describe(state: PrelogonState) -> str:
    return f"Acesso antes de entrar no Windows: {_TEXTS[state]}."
