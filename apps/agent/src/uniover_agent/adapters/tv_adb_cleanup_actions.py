"""O que a limpeza muda na TV pelo ADB: ajustes de animação, apps em segundo plano e processos.

Todos são comandos fixos (o único dado variável, o pacote, é validado e vai entre aspas). Um por
vez, na mesma trava dos demais: a limpeza não segura o canal entre um passo e outro. A trava, a
conexão e a execução são de quem herda (`AdbTv`), por `_locked_shell`.
"""

import re
from abc import ABC, abstractmethod
from typing import Final

from uniover_agent.adapters.tv_adb_parsing import (
    AdbOutput,
    command_succeeded,
    is_valid_package,
    parse_setting_value,
    quote_for_device_shell,
)
from uniover_agent.ports import AdbCommandFailed

_GLOBAL_SETTINGS: Final = frozenset(
    {"window_animation_scale", "transition_animation_scale", "animator_duration_scale"}
)
# Decimal sem sinal nem expoente: o que o Android guarda nas escalas de animação.
_DECIMAL: Final = re.compile(r"\d{1,6}(?:\.\d{1,6})?")
_SHORT_ANIMATION_SCALE: Final = "0.5"
_APP_BACKGROUND_MODES: Final = frozenset({"allow", "ignore", "default"})


class AdbCleanupActions(ABC):
    """As operações de `TvAdbCleanup` que alteram a TV, sobre o canal de quem herda."""

    @abstractmethod
    async def _locked_shell(self, command: str) -> AdbOutput:
        """Um comando fixo no shell da TV, com a trava e a conexão garantidas."""

    @staticmethod
    def _require_success(output: AdbOutput, message: str) -> None:
        if not command_succeeded(output):
            raise AdbCommandFailed(message)

    async def global_setting(self, name: str) -> str | None:
        if name not in _GLOBAL_SETTINGS:
            raise ValueError("configuração global inválida")
        output = await self._locked_shell(f"settings get global {name}")
        self._require_success(output, "a TV não informou a configuração")
        value = parse_setting_value(output.text)
        if value is not None and _DECIMAL.fullmatch(value) is None:
            # Um original que não se sabe devolver não pode ser guardado: nada é alterado.
            raise AdbCommandFailed("a TV informou um valor de animação que não é decimal")
        return value

    async def put_global_setting(self, name: str, value: str) -> None:
        """Aplica o ajuste leve: só a escala curta, nunca texto livre."""
        if name not in _GLOBAL_SETTINGS or value != _SHORT_ANIMATION_SCALE:
            raise ValueError("configuração global inválida")
        output = await self._locked_shell(f"settings put global {name} {value}")
        self._require_success(output, "a TV não conseguiu mudar a configuração")

    async def restore_global_setting(self, name: str, original: str | None) -> None:
        """Devolve o que `global_setting` leu (qualquer decimal) ou apaga o que não existia."""
        if name not in _GLOBAL_SETTINGS or (
            original is not None and _DECIMAL.fullmatch(original) is None
        ):
            raise ValueError("configuração global inválida")
        command = (
            f"settings delete global {name}"
            if original is None
            else f"settings put global {name} {original}"
        )
        output = await self._locked_shell(command)
        self._require_success(output, "a TV não conseguiu restaurar a configuração")

    async def app_background_mode(self, package: str) -> str | None:
        if not is_valid_package(package):
            raise ValueError("nome de pacote inválido")
        output = await self._locked_shell(
            f"cmd appops get {quote_for_device_shell(package)} RUN_ANY_IN_BACKGROUND"
        )
        self._require_success(output, "a TV não informou a permissão do app")
        match = re.search(r"RUN_ANY_IN_BACKGROUND:\s*(allow|ignore|default)\b", output.text)
        if match is not None:
            return match.group(1)
        if "RUN_ANY_IN_BACKGROUND" in output.text:
            raise AdbCommandFailed("a TV informou uma permissão de app ambígua")
        return None

    async def set_app_background_mode(self, package: str, mode: str) -> None:
        if not is_valid_package(package) or mode not in _APP_BACKGROUND_MODES:
            raise ValueError("configuração de app inválida")
        output = await self._locked_shell(
            f"cmd appops set {quote_for_device_shell(package)} RUN_ANY_IN_BACKGROUND {mode}"
        )
        self._require_success(output, "a TV não conseguiu mudar a permissão do app")

    async def go_home(self) -> None:
        output = await self._locked_shell("input keyevent KEYCODE_HOME")
        self._require_success(output, "a TV não foi para a tela inicial")

    async def kill_background(self) -> None:
        output = await self._locked_shell("am kill-all")
        self._require_success(output, "a TV não encerrou os processos de fundo")

    async def force_stop(self, package: str) -> None:
        if not is_valid_package(package):
            raise ValueError("nome de pacote inválido")
        output = await self._locked_shell(f"am force-stop {quote_for_device_shell(package)}")
        self._require_success(output, "a TV não fechou o app")

    async def trim_memory(self, package: str) -> None:
        if not is_valid_package(package):
            raise ValueError("nome de pacote inválido")
        output = await self._locked_shell(
            f"am send-trim-memory {quote_for_device_shell(package)} RUNNING_CRITICAL"
        )
        self._require_success(output, "a TV não reduziu a memória do app")
