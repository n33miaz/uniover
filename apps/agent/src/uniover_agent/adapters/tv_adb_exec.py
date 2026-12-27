"""Execução do `adb` do PC: um comando por chamada e o reinício do servidor travado."""

import logging
from collections.abc import Callable
from pathlib import Path
from typing import Final

from uniover_agent.adapters.adb_authorization import AdbAuthorization
from uniover_agent.adapters.tv_adb_parsing import AdbOutput
from uniover_agent.adapters.tv_adb_process import Runner
from uniover_agent.core.tv.adb_permission import AdbFailures
from uniover_agent.ports import AdbTimeout, AdbUnavailable

_log = logging.getLogger(__name__)

# Quantos tempos esgotados seguidos fazem conferir se o servidor do `adb` está travado.
KILL_SERVER_AFTER_TIMEOUTS: Final = 3


class AdbExec:
    """Roda o `adb` para quem herda (`AdbTv`), que define o estado usado aqui."""

    _adb_source: Path | Callable[[], Path | None]
    _authorization: AdbAuthorization
    _run: Runner
    _timeout: float
    _connected: bool
    _failures: AdbFailures
    _monotonic: Callable[[], float]
    _kill_server: bool
    _kill_server_cooldown: float
    _last_kill_server_at: float | None

    def _adb_executable(self) -> str:
        """O `adb` de agora; sem ele (ainda sendo baixado, por exemplo), `AdbUnavailable`."""
        source = self._adb_source
        path = source() if callable(source) else source
        if path is None:
            raise AdbUnavailable("o adb ainda não está disponível neste PC")
        return str(path)

    async def _exec(
        self,
        *args: str,
        timeout: float | None = None,  # noqa: ASYNC109
        before_send: Callable[[], None] | None = None,
    ) -> AdbOutput:
        adb = self._adb_executable()
        # Antes de qualquer `adb`: se o `adbkey` sumiu, ele gera outro e a TV pergunta de novo.
        self._authorization.prepare()
        if before_send is not None:
            before_send()
        try:
            output = await self._run([adb, *args], timeout or self._timeout)
        except TimeoutError:
            # Pode ter executado ou não: ao reconectar no próximo pedido o canal se refaz. Cópia
            # lenta de APK não prova que o canal caiu: ela só falha, sem derrubar os comandos.
            if timeout is None:
                self._connected = False
            await self._restart_server_after_timeouts()
            raise AdbTimeout("a TV demorou demais para responder ao ADB") from None
        except FileNotFoundError:
            raise AdbUnavailable("o adb não foi encontrado neste PC") from None
        except OSError as exc:
            _log.warning("não foi possível executar o adb (%s)", type(exc).__name__)
            raise AdbUnavailable(
                "não foi possível executar o adb neste PC", transient=True
            ) from None
        # Só timeouts seguidos contam: qualquer resposta do `adb` prova que o servidor atende.
        self._failures.timeouts = 0
        _log.debug(
            "adb %s -> código %d, %d caracteres", args[0], output.returncode, len(output.text)
        )
        return output

    async def _restart_server_after_timeouts(self) -> None:
        if not self._kill_server:
            return
        self._failures.timeouts += 1
        now = self._monotonic()
        if self._failures.timeouts < KILL_SERVER_AFTER_TIMEOUTS or (
            self._last_kill_server_at is not None
            and now - self._last_kill_server_at < self._kill_server_cooldown
        ):
            return
        self._failures.timeouts = 0
        # TV desligada ou lenta também esgota o tempo: só o servidor mudo (nem `devices`, que
        # não fala com a TV, responde) justifica derrubá-lo.
        try:
            await self._run([self._adb_executable(), "devices"], self._timeout)
        except TimeoutError:
            hung = True
        except Exception:
            hung = False
        else:
            hung = False
        if not hung:
            return
        self._last_kill_server_at = now
        # O servidor novo não conhece a TV: o próximo pedido reconecta.
        self._connected = False
        try:
            await self._run([self._adb_executable(), "kill-server"], self._timeout)
        except Exception as exc:
            _log.info("adb kill-server não concluiu (%s)", type(exc).__name__)
