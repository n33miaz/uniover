r"""Rastro das execuções do agente: como a anterior terminou e por que a atual ainda existe.

Duas marcas em `runtime\`:

- `run-state.json`: gravada ao subir (`running`, com o PID e a versão) e ao sair de forma ordenada
  (`stopped`, com o motivo). Se ao subir a anterior ainda está `running`, ela não terminou de forma
  ordenada: foi morta, travou ou o PC desligou.
- `stop-reason.txt`: escrita pelo supervisor do Windows (um script) antes de encerrar o agente de
  propósito (reinício pedido, atualização, volta à versão anterior, agente travado). O agente a lê e
  apaga ao subir; sem ela, uma execução `running` que sumiu é uma queda de verdade.

Nada aqui levanta erro: é rastro, e rastro não pode impedir o agente de subir.
"""

import json
import logging
import os
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Final

from uniover_agent.adapters.absence_diary import windows_uptime_seconds

_log = logging.getLogger(__name__)

STATE_FILE: Final = "run-state.json"
STOP_REASON_FILE: Final = "stop-reason.txt"
# O que o supervisor escreve (`stop-reason.txt`) e o que isto sabe explicar em português.
SUPERVISOR_REASONS: Final = {
    "restart": "reinício pedido",
    "update": "atualização para uma versão nova",
    "rollback": "volta para a versão anterior",
    "unresponsive": "o agente parou de dar sinal de vida e foi reiniciado",
}
_MAX_BYTES: Final = 4096
# ERROR_SHARING_VIOLATION e ERROR_LOCK_VIOLATION: o arquivo está aberto por outro processo.
_SHARING_ERRORS: Final = frozenset({32, 33})
# Troca recusada porque alguém lê o arquivo (a bandeja, um antivírus): a gravação fica retida e
# é repetida em segundo plano, sem segurar o laço do agente, por até 60 s.
RETRY_PAUSE_SECONDS: Final = 0.25
RETRY_ATTEMPTS: Final = 240


@dataclass(frozen=True, slots=True)
class PreviousRun:
    """O que se sabe de como a execução anterior terminou."""

    outcome: str
    detail: str


def _now() -> datetime:
    return datetime.now(UTC)


def _is_transient(exc: OSError) -> bool:
    return isinstance(exc, PermissionError) or getattr(exc, "winerror", None) in _SHARING_ERRORS


class RunState:
    def __init__(  # noqa: PLR0913 - relógio, uptime, troca e pausa são injetáveis nos testes
        self,
        runtime: Path,
        *,
        pid: int | None = None,
        now: Callable[[], datetime] = _now,
        uptime: Callable[[], float | None] = windows_uptime_seconds,
        replace: Callable[[Path, Path], None] = os.replace,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._path = runtime / STATE_FILE
        self._stop_reason = runtime / STOP_REASON_FILE
        self._pid = pid if pid is not None else os.getpid()
        self._now = now
        self._uptime = uptime
        self._ended = False
        self._replace = replace
        self._sleep = sleep
        self._lock = threading.Lock()
        self._unsaved: dict[str, Any] | None = None
        self._retrier: threading.Thread | None = None

    def _load(self) -> dict[str, Any]:
        with self._lock:
            if self._unsaved is not None:
                # O que ainda não entrou no arquivo é a verdade desta execução.
                return dict(self._unsaved)
        try:
            if self._path.stat().st_size > _MAX_BYTES:
                return {}
            data = json.loads(self._path.read_text(encoding="utf-8-sig"))
        except OSError, ValueError:
            return {}
        return data if isinstance(data, dict) else {}

    def _store(self, data: dict[str, Any]) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self._path.with_name(self._path.name + ".tmp")
        try:
            temporary.write_text(
                json.dumps(data, ensure_ascii=True, sort_keys=True), encoding="utf-8"
            )
            self._replace(temporary, self._path)
        except OSError:
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                pass
            raise

    def _write(self, data: dict[str, Any]) -> None:
        with self._lock:
            self._unsaved = data
        try:
            self._store(data)
        except OSError as exc:
            if _is_transient(exc):
                self._retry_in_background()
                return
            with self._lock:
                self._unsaved = None
            _log.warning("não consegui gravar o rastro da execução", exc_info=True)
            return
        with self._lock:
            if self._unsaved is data:
                self._unsaved = None

    def _retry_in_background(self) -> None:
        with self._lock:
            if self._retrier is not None and self._retrier.is_alive():
                return
            self._retrier = threading.Thread(
                target=self._retry_unsaved, name="run-state-retry", daemon=False
            )
            self._retrier.start()

    def _retry_unsaved(self) -> None:
        for _ in range(RETRY_ATTEMPTS):
            self._sleep(RETRY_PAUSE_SECONDS)
            with self._lock:
                data = self._unsaved
            if data is None:
                return
            try:
                self._store(data)
            except OSError as exc:
                if _is_transient(exc):
                    continue
                _log.warning("não consegui gravar o rastro da execução", exc_info=True)
                break
            with self._lock:
                if self._unsaved is data:
                    self._unsaved = None
                    return
            # Chegou um estado mais novo enquanto este era gravado: o laço grava o novo também.
        else:
            _log.warning(
                "não consegui gravar o rastro da execução: arquivo preso por outro processo"
            )
        with self._lock:
            self._unsaved = None

    def flush(self, timeout: float | None = None) -> None:
        """Espera a gravação retida (se houver) terminar."""
        retrier = self._retrier
        if retrier is not None:
            retrier.join(timeout)

    def _read_stop_reason(self) -> str | None:
        try:
            text = self._stop_reason.read_text(encoding="utf-8-sig").strip().lower()
            self._stop_reason.unlink(missing_ok=True)
        except OSError:
            return None
        return text if text in SUPERVISOR_REASONS else None

    def begin(self, version: str) -> PreviousRun | None:
        """Marca esta execução como em andamento e diz como a anterior terminou.

        `None`: não há rastro de execução anterior.
        """
        previous = self._load()
        reason = self._read_stop_reason()
        started = self._now()
        self._write(
            {
                "state": "running",
                "pid": self._pid,
                "version": version,
                "startedAt": started.isoformat(timespec="seconds").replace("+00:00", "Z"),
            }
        )
        if not previous:
            return None
        if previous.get("state") == "stopped":
            return PreviousRun(
                "clean", f"saiu de forma ordenada ({previous.get('reason', 'sem motivo')})"
            )
        if reason is not None:
            return PreviousRun(
                "supervisor", f"encerrado de propósito: {SUPERVISOR_REASONS[reason]}"
            )
        return PreviousRun("abrupt", self._explain_abrupt(previous, started))

    def _explain_abrupt(self, previous: dict[str, Any], started: datetime) -> str:
        """Sem aviso do supervisor, a anterior sumiu: o PC reiniciou ou o processo morreu."""
        uptime = self._uptime()
        try:
            before = datetime.fromisoformat(str(previous.get("startedAt")))
            gap = (started - before).total_seconds()
        except ValueError:
            gap = None
        if uptime is not None and gap is not None and uptime < gap:
            return (
                f"o PC foi ligado ou reiniciado há {uptime / 60:.0f} min; "
                "a execução anterior não se despediu"
            )
        return (
            "a execução anterior terminou sem se despedir "
            "(processo encerrado à força, travado ou sem energia)"
        )

    def end(self, reason: str) -> None:
        """Marca esta execução como encerrada de forma ordenada. Só a primeira chamada vale."""
        if self._ended:
            return
        self._ended = True
        data = self._load()
        if data.get("pid") not in (None, self._pid):
            # Outra execução já assumiu o arquivo: não cabe a esta dizer que ela terminou.
            return
        data.update(state="stopped", reason=reason[:60])
        self._write(data)
