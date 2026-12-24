"""O que se lê da TV pelo ADB sem mudar nada nela: memória, pacotes em uso, mídia e volume.

Todos são comandos fixos, sem dado externo. Um por vez, na mesma trava dos demais: quem lê não
segura o canal entre um passo e outro. A trava, a conexão e a execução são de quem herda (`AdbTv`),
por `_locked_shell`.
"""

from abc import ABC, abstractmethod
from typing import Final

from uniover_agent.adapters.tv_adb_parsing import (
    AdbOutput,
    command_succeeded,
    parse_component_packages,
    parse_dumpsys_music_volume,
    parse_launchable,
    parse_media_session_volume,
    parse_mem_available_mb,
    parse_playback_sessions,
    parse_running_packages,
    parse_setting_value,
)
from uniover_agent.ports import AdbCommandFailed

_HOME: Final = "android.intent.category.HOME"
# Estados de `PlaybackState` que a leitura de mídia entende (none, stopped, paused, playing, error);
# qualquer outro número é leitura ambígua. 3 é "tocando".
_PLAYBACK_STATES: Final = frozenset({0, 1, 2, 3, 7})
_PLAYBACK_PLAYING: Final = 3


class AdbReadings(ABC):
    """As leituras da TV por comando fixo, sobre o canal de quem herda."""

    @abstractmethod
    async def _locked_shell(self, command: str) -> AdbOutput:
        """Um comando fixo no shell da TV, com a trava e a conexão garantidas."""

    @staticmethod
    @abstractmethod
    def _require_success(output: AdbOutput, message: str) -> None:
        """Levanta `AdbCommandFailed` com a mensagem fixa quando o comando falhou."""

    async def memory_available_mb(self) -> int | None:
        return parse_mem_available_mb(
            (await self._locked_shell("grep MemAvailable /proc/meminfo")).text
        )

    async def home_packages(self) -> frozenset[str]:
        output = await self._locked_shell(
            f"cmd package query-activities --brief -a android.intent.action.MAIN -c {_HOME}"
        )
        packages = frozenset(app.package for app in parse_launchable(output.text))
        if not packages:
            # Sem saber quem é o lançador a limpeza não pode decidir o que poupar.
            raise AdbCommandFailed("a TV não informou qual é a tela inicial")
        return packages

    async def input_method_package(self) -> str | None:
        output = await self._locked_shell("settings get secure default_input_method")
        self._require_success(output, "a TV não informou o teclado em uso")
        packages = parse_component_packages(parse_setting_value(output.text))
        return next(iter(packages), None)

    async def accessibility_packages(self) -> frozenset[str]:
        output = await self._locked_shell("settings get secure enabled_accessibility_services")
        self._require_success(output, "a TV não informou os serviços de acessibilidade")
        return parse_component_packages(parse_setting_value(output.text))

    async def running_packages(self) -> frozenset[str]:
        output = await self._locked_shell("ps -A")
        self._require_success(output, "a TV não informou os processos")
        packages = parse_running_packages(output.text)
        if not packages:
            # Uma TV ligada sempre tem processo de app: lista vazia é leitura que não deu certo.
            raise AdbCommandFailed("a TV não informou os processos")
        return packages

    async def _playback_sessions(self) -> list[tuple[str | None, int]]:
        """As sessões de mídia da TV; uma saída incompleta nunca vale como silêncio."""
        output = await self._locked_shell("dumpsys media_session")
        self._require_success(output, "a TV não informou a sessão de mídia")
        sessions = parse_playback_sessions(output.text)
        if not sessions or any(state not in _PLAYBACK_STATES for _, state in sessions):
            raise AdbCommandFailed("a TV informou uma sessão de mídia ambígua")
        return sessions

    async def media_playing(self) -> bool:
        """Há alguma sessão tocando, de qualquer app?"""
        return any(state == _PLAYBACK_PLAYING for _, state in await self._playback_sessions())

    async def playing_media_packages(self) -> frozenset[str]:
        """Os apps donos de uma sessão tocando; sessão tocando sem dono é leitura ambígua."""
        owners: set[str] = set()
        for package, state in await self._playback_sessions():
            if state != _PLAYBACK_PLAYING:
                continue
            if package is None:
                raise AdbCommandFailed("a TV informou uma sessão de mídia sem dono")
            owners.add(package)
        return frozenset(owners)

    async def read_volume(self) -> int | None:
        """O volume de música (0 a 100) pelo shell da TV; `None` se nenhum comando o informa.

        Reserva para a Android TV cujo canal remoto não empurra o nível (soundbar por HDMI-ARC/CEC,
        firmware que não manda). Só lê. Nunca levanta por saída que não entende: "não sei".
        """
        for command, parse in (
            ("cmd media_session volume --stream 3 --get", parse_media_session_volume),
            ("dumpsys audio", parse_dumpsys_music_volume),
        ):
            output = await self._locked_shell(command)
            if not command_succeeded(output):
                continue
            level = parse(output.text)
            if level is not None:
                return level
        return None

    async def diagnose_volume(self) -> list[tuple[str, bool, str]]:
        """Cada comando de leitura de volume e o que ele devolveu: (nome, deu nível, detalhe)."""
        found: list[tuple[str, bool, str]] = []
        for name, command, parse in (
            (
                "media_session",
                "cmd media_session volume --stream 3 --get",
                parse_media_session_volume,
            ),
            ("dumpsys-audio", "dumpsys audio", parse_dumpsys_music_volume),
        ):
            output = await self._locked_shell(command)
            if not command_succeeded(output):
                found.append((name, False, "o comando falhou ou não existe nesta TV"))
                continue
            level = parse(output.text)
            found.append(
                (
                    name,
                    level is not None,
                    "nível não encontrado na saída" if level is None else f"nível {level}",
                )
            )
        return found
