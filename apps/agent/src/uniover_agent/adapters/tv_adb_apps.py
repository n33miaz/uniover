"""Os apps da TV pelo ADB: lista, abertura de app e de tela, versões e caminhos dos APKs.

A trava, a conexão e a execução são de quem herda (`AdbTv`), por `_ensure_connected_locked` e
`_shell`.
"""

import logging
from abc import ABC, abstractmethod
from dataclasses import replace
from typing import Final

from uniover_agent.adapters.tv_adb_parsing import (
    SETTINGS_ACTIONS,
    AdbOutput,
    am_start_succeeded,
    is_valid_activity,
    is_valid_package,
    monkey_succeeded,
    parse_launchable,
    parse_package_list,
    parse_package_paths,
    parse_package_versions,
    quote_for_device_shell,
)
from uniover_agent.core.priority_lock import PriorityLock
from uniover_agent.ports import AdbCommandFailed, AdbTimeout, LaunchableApp

_log = logging.getLogger(__name__)

_LEANBACK: Final = "android.intent.category.LEANBACK_LAUNCHER"
_LAUNCHER: Final = "android.intent.category.LAUNCHER"


class AdbApps(ABC):
    """As operações sobre os apps da TV, sobre o canal de quem herda."""

    _lock: PriorityLock

    @abstractmethod
    async def _ensure_connected_locked(self) -> None:
        """Garante a conexão; quem chama já segura a trava."""

    @abstractmethod
    async def _shell(self, command: str) -> AdbOutput:
        """Um comando fixo no shell da TV; quem chama já segura a trava."""

    async def list_apps(self) -> list[LaunchableApp]:
        async with self._lock:
            await self._ensure_connected_locked()
            return await self._launchable_locked()

    async def launch_package(self, package: str, activity: str | None = None) -> None:
        if not is_valid_package(package):
            raise ValueError("nome de pacote inválido")
        if activity is not None and not is_valid_activity(activity):
            raise ValueError("nome de atividade inválido")
        async with self._lock.urgent():
            await self._ensure_connected_locked()
            if activity is None:
                for app in await self._launchable_locked():
                    if app.package == package and is_valid_activity(app.activity):
                        activity = app.activity
                        break
            if activity is not None:
                component = quote_for_device_shell(f"{package}/{activity}")
                started = await self._shell(f"am start -n {component}")
                if am_start_succeeded(started.text):
                    return
                _log.info("`am start` não abriu o app; tentando o lançador padrão")
            # Sem atividade conhecida (ou ela falhou): o lançador padrão do pacote.
            monkey = await self._shell(
                f"monkey -p {quote_for_device_shell(package)} -c {_LAUNCHER} 1"
            )
            if not monkey_succeeded(monkey.text):
                raise AdbCommandFailed("a TV não conseguiu abrir o app")

    async def open_settings(self, screen: str) -> None:
        # Lista fechada: a ação do Android sai da tabela, nunca do texto recebido.
        action = SETTINGS_ACTIONS.get(screen)
        if action is None:
            raise ValueError("tela de configurações desconhecida")
        async with self._lock.urgent():
            await self._ensure_connected_locked()
            started = await self._shell(f"am start -a {action}")
            if not am_start_succeeded(started.text):
                raise AdbCommandFailed("a TV não conseguiu abrir a tela")

    async def package_versions(self) -> dict[str, int]:
        """`versionCode` de todos os pacotes numa só consulta curta (com a trava)."""
        async with self._lock:
            await self._ensure_connected_locked()
            output = await self._shell("pm list packages --show-versioncode")
        return parse_package_versions(output.text)

    async def apk_paths(self, package: str) -> list[str]:
        if not is_valid_package(package):
            raise ValueError("nome de pacote inválido")
        async with self._lock:
            await self._ensure_connected_locked()
            output = await self._shell(f"pm path {quote_for_device_shell(package)}")
        return parse_package_paths(output.text)

    async def _launchable_locked(self) -> list[LaunchableApp]:
        for category in (_LEANBACK, _LAUNCHER):
            output = await self._shell(
                f"cmd package query-activities --brief -a android.intent.action.MAIN -c {category}"
            )
            apps = parse_launchable(output.text)
            if apps:
                return await self._mark_user_installed(apps)
        return []

    async def _mark_user_installed(self, apps: list[LaunchableApp]) -> list[LaunchableApp]:
        """Marca os apps que o dono instalou. Sem a resposta, a lista segue sem a marca."""
        try:
            output = await self._shell("pm list packages -3")
        except AdbTimeout:
            return apps
        user = parse_package_list(output.text)
        return [replace(app, user_installed=app.package in user) for app in apps]
