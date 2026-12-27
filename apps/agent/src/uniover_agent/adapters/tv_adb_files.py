"""Arquivos e TV Livre pelo ADB: copiar APKs, enviar, instalar e rodar os comandos do núcleo."""

import asyncio
from abc import ABC, abstractmethod
from pathlib import Path
from typing import Final

from uniover_agent.adapters.tv_adb_parsing import (
    AdbOutput,
    DeviceState,
    is_valid_remote_apk_path,
    parse_device_state,
)
from uniover_agent.core.priority_lock import PriorityLock
from uniover_agent.ports import AdbCommandFailed, AdbUnauthorized, AdbUnreachable
from uniover_agent.ports.tv_livre import ShellResult

# Passos administrativos do TV Livre podem fazer o Android reorganizar a Home e demorar mais
# que uma tecla. O limite curto continua valendo para os comandos do controle.
LIVRE_SHELL_TIMEOUT_SECONDS: Final = 15.0
UNAUTHORIZED_MESSAGE: Final = "a TV ainda não autorizou este PC no ADB"


def _is_empty_or_missing(path: Path) -> bool:
    try:
        return path.stat().st_size == 0
    except OSError:
        return True


class AdbFiles(ABC):
    """As cópias e os comandos do TV Livre, sobre o canal de quem herda (`AdbTv`)."""

    _lock: PriorityLock
    _serial: str
    _pull_timeout: float
    _connected: bool

    @abstractmethod
    async def _ensure_connected_locked(self) -> None:
        """Garante a conexão; quem chama já segura a trava."""

    @abstractmethod
    async def _shell(
        self,
        command: str,
        *,
        timeout: float | None = None,  # noqa: ASYNC109
    ) -> AdbOutput:
        """Um comando fixo no shell da TV; quem chama já segura a trava."""

    @abstractmethod
    async def _exec(
        self,
        *args: str,
        timeout: float | None = None,  # noqa: ASYNC109
    ) -> AdbOutput:
        """Um comando do `adb` do PC."""

    @abstractmethod
    def _note_unauthorized(self) -> None:
        """Guarda que a TV recusou a autorização."""

    @abstractmethod
    def _report_refusal(self) -> None:
        """Avisa o app da recusa."""

    @abstractmethod
    async def _drop_lost_transport_locked(self, state: DeviceState) -> None:
        """Desfaz o transporte que a TV recusou ou que caiu."""

    # --- APKs (para os ícones) ----------------------------------------------------------------

    async def pull_apk(self, remote_path: str, local_path: Path) -> None:
        """Copia o APK **sem a trava**: o servidor do `adb` atende um `pull` junto com os `shell`.

        Assim uma tecla ou um texto digitado nunca espera a cópia. Aqui não se reconecta (isso é da
        trilha com trava): sem canal aberto a cópia falha e a lista de ícones é retomada depois.
        """
        if not is_valid_remote_apk_path(remote_path):
            raise ValueError("caminho de APK inválido")
        if not self._connected:
            raise AdbUnreachable("a conexão ADB com a TV não está aberta")
        output = await self._exec(
            "-s", self._serial, "pull", remote_path, str(local_path), timeout=self._pull_timeout
        )
        if output.returncode != 0:
            state = parse_device_state(output.text)
            if state is DeviceState.UNAUTHORIZED:
                self._connected = False
                self._note_unauthorized()
                self._report_refusal()
                await self._drop_lost_transport_locked(state)
                raise AdbUnauthorized(UNAUTHORIZED_MESSAGE)
            if state in (DeviceState.OFFLINE, DeviceState.NOT_FOUND):
                self._connected = False
                await self._drop_lost_transport_locked(state)
                raise AdbUnreachable("a conexão ADB com a TV caiu")
            raise AdbCommandFailed("a TV não entregou o arquivo")
        # O código de saída 0 não garante o arquivo: confere que ele existe e não está vazio.
        if await asyncio.to_thread(_is_empty_or_missing, local_path):
            raise AdbCommandFailed("a TV não entregou o arquivo")

    # --- TV Livre -----------------------------------------------------------------------------
    # O núcleo monta comandos fixos e validados (`core/tv/livre.py`); aqui só se executa, na mesma
    # trava dos demais comandos.

    async def shell(self, command: str) -> ShellResult:
        async with self._lock:
            await self._ensure_connected_locked()
            output = await self._shell(command, timeout=LIVRE_SHELL_TIMEOUT_SECONDS)
        return ShellResult(output.returncode == 0, output.text)

    async def push(self, local: Path, remote: str) -> None:
        async with self._lock:
            await self._ensure_connected_locked()
            output = await self._exec(
                "-s", self._serial, "push", str(local), remote, timeout=self._pull_timeout
            )
        if output.returncode != 0:
            raise AdbCommandFailed("a TV não recebeu o arquivo")

    async def install(self, apk: Path) -> ShellResult:
        async with self._lock:
            await self._ensure_connected_locked()
            output = await self._exec(
                "-s", self._serial, "install", "-r", str(apk), timeout=self._pull_timeout
            )
        return ShellResult(output.returncode == 0, output.text)
