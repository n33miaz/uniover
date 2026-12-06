"""Consulta do hotspot móvel do Windows (`NetworkOperatorTetheringManager`), só leitura.

Nenhuma biblioteca a mais: um `powershell.exe` do sistema, com um script fixo (nada vindo da rede
entra nele), lê a conexão de internet atual, o que o Windows permite nela e o estado do hotspot, e
devolve um JSON. Roda sem elevação. O script nunca chama `GetCurrentAccessPointConfiguration`
(que devolve o nome da rede e a senha) nem nada que ligue, desligue ou configure o hotspot.
A leitura faz o próprio Windows iniciar o serviço do hotspot (`icssvc`, início por gatilho); o
hotspot continua como estava. Por isso a consulta roda só sob pedido, nunca em varredura.

O executor do script fica atrás de `Runner`: os testes entregam a saída pronta e nunca iniciam o
PowerShell. Fora do Windows tudo recusa com `PcUnsupported`.
"""

import base64
import json
import os
import subprocess
import sys
from collections.abc import Callable
from typing import Final

from uniover_agent.adapters.process import run_hidden
from uniover_agent.ports.pc import PcUnsupported
from uniover_agent.ports.pc_hotspot import (
    CAPABILITY_EDITION,
    CAPABILITY_ENABLED,
    CAPABILITY_GROUP_POLICY,
    CAPABILITY_HARDWARE,
    CAPABILITY_NO_UPLINK,
    CAPABILITY_OPERATOR,
    CAPABILITY_REQUIRED_APP,
    CAPABILITY_SYSTEM,
    CAPABILITY_UNKNOWN,
    MAX_HOTSPOT_CLIENTS,
    STATE_IN_TRANSITION,
    STATE_OFF,
    STATE_ON,
    STATE_UNKNOWN,
    UPLINK_CELLULAR,
    UPLINK_OTHER,
    UPLINK_WIFI,
    HotspotStatus,
)

_UNSUPPORTED: Final = "o hotspot móvel só existe no Windows"
_TIMEOUT_SECONDS: Final = 8

# Os nomes do Windows (`TetheringCapability`, `TetheringOperationalState`) nos deste agente.
_CAPABILITY: Final = {
    "Enabled": CAPABILITY_ENABLED,
    "DisabledByGroupPolicy": CAPABILITY_GROUP_POLICY,
    "DisabledByHardwareLimitation": CAPABILITY_HARDWARE,
    "DisabledByOperator": CAPABILITY_OPERATOR,
    "DisabledBySku": CAPABILITY_EDITION,
    "DisabledByRequiredAppNotInstalled": CAPABILITY_REQUIRED_APP,
    "DisabledBySystemCapability": CAPABILITY_SYSTEM,
    "DisabledDueToUnknownCause": CAPABILITY_UNKNOWN,
    "NoUplink": CAPABILITY_NO_UPLINK,
}
_STATE: Final = {
    "On": STATE_ON,
    "Off": STATE_OFF,
    "InTransition": STATE_IN_TRANSITION,
    "Unknown": STATE_UNKNOWN,
}
# `NetworkCostType` que gasta franquia.
_METERED_COSTS: Final = frozenset({"Fixed", "Variable"})

# `CreateFromConnectionProfile` só com a capacidade `Enabled`: nas outras ele pode falhar.
_SCRIPT: Final = r"""
$ErrorActionPreference = 'Stop'
[void][Windows.Networking.Connectivity.NetworkInformation, @CONNECTIVITY]
[void][Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager, @OPERATORS]
$connection = [Windows.Networking.Connectivity.NetworkInformation]::GetInternetConnectionProfile()
if ($null -eq $connection) { $result = @{ capability = 'NoUplink' } }
else {
  $tethering = [Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager]
  $capability = $tethering::GetTetheringCapabilityFromConnectionProfile($connection).ToString()
  $cost = $connection.GetConnectionCost()
  $result = @{
    capability = $capability
    wlan = [bool]$connection.IsWlanConnectionProfile
    wwan = [bool]$connection.IsWwanConnectionProfile
    cost = $cost.NetworkCostType.ToString()
    roaming = [bool]$cost.Roaming
  }
  if ($capability -eq 'Enabled') {
    $manager = $tethering::CreateFromConnectionProfile($connection)
    $result.state = $manager.TetheringOperationalState.ToString()
    $result.clients = [int]$manager.ClientCount
    $result.maxClients = [int]$manager.MaxClientCount
  }
}
$result | ConvertTo-Json -Compress
""".replace(
    "@CONNECTIVITY", "Windows.Networking.Connectivity, ContentType = WindowsRuntime"
).replace("@OPERATORS", "Windows.Networking.NetworkOperators, ContentType = WindowsRuntime")

# O que o executor devolve: código de saída e o que o script escreveu.
Runner = Callable[[], tuple[int, str]]

_MALFORMED: Final = "o Windows não devolveu o estado do hotspot"


def _powershell() -> str:
    return os.path.join(
        os.environ["SystemRoot"], "System32", "WindowsPowerShell", "v1.0", "powershell.exe"
    )


def _run_script() -> tuple[int, str]:
    if sys.platform != "win32":
        raise PcUnsupported(_UNSUPPORTED)
    encoded = base64.b64encode(_SCRIPT.encode("utf-16-le")).decode("ascii")
    try:
        done = run_hidden(
            [
                _powershell(),
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-EncodedCommand",
                encoded,
            ],
            capture_output=True,
            text=True,
            timeout=_TIMEOUT_SECONDS,
        )
    except subprocess.TimeoutExpired as exc:
        # A porta promete `OSError` para "o Windows não respondeu"; o prazo estourado é isso.
        raise OSError("a consulta do hotspot passou do prazo") from exc
    return done.returncode, done.stdout or ""


def _count(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        return 0
    return max(0, min(value, MAX_HOTSPOT_CLIENTS))


def parse_hotspot_status(output: str) -> HotspotStatus:
    """Lê a saída do script. JSON fora do formato é `OSError`; um nome que o Windows venha a
    acrescentar vira `unknown`, nunca uma capacidade inventada."""
    try:
        data = json.loads(output.strip())
    except ValueError as exc:
        raise OSError(_MALFORMED) from exc
    if not isinstance(data, dict) or not isinstance(data.get("capability"), str):
        raise OSError(_MALFORMED)
    capability = _CAPABILITY.get(data["capability"], CAPABILITY_UNKNOWN)
    if capability == CAPABILITY_NO_UPLINK:
        return HotspotStatus(CAPABILITY_NO_UPLINK)
    raw_state = data.get("state")
    if data.get("wlan") is True:
        uplink = UPLINK_WIFI
    elif data.get("wwan") is True:
        uplink = UPLINK_CELLULAR
    else:
        uplink = UPLINK_OTHER
    return HotspotStatus(
        capability,
        state=_STATE.get(raw_state, STATE_UNKNOWN) if isinstance(raw_state, str) else STATE_UNKNOWN,
        uplink=uplink,
        metered=data.get("cost") in _METERED_COSTS or data.get("roaming") is True,
        clients=_count(data.get("clients")),
        max_clients=_count(data.get("maxClients")),
    )


class WindowsHotspotProbe:
    """A consulta do hotspot móvel. `run` é trocável: os testes nunca iniciam o PowerShell."""

    def __init__(self, run: Runner | None = None) -> None:
        self._run = run or _run_script

    def read(self) -> HotspotStatus:
        code, output = self._run()
        if code != 0:
            raise OSError(f"a consulta do hotspot falhou (código {code})")
        return parse_hotspot_status(output)
