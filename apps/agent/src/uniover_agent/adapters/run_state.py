r"""Rastro das execuções do agente: como a anterior terminou e por que a atual ainda existe.

Duas marcas em `runtime\`:

- `run-state.json`: gravada ao subir (`running`, com o PID e a versão) e ao sair de forma ordenada
  (`stopped`, com o motivo). Se ao subir a anterior ainda está `running`, ela não terminou de forma
  ordenada: foi morta, travou ou o PC desligou.
- `stop-reason.txt`: escrita pelo supervisor do Windows (um script) antes de encerrar o agente de
  propósito (reinício pedido, atualização, volta à versão anterior, agente travado). O agente a lê e
  apaga ao subir; sem ela, uma execução `running` que sumiu é uma queda de verdade.

Mais de uma execução pode gravar ao mesmo tempo (passagem sem queda, repetição ainda pendente):
`run-state.owner` guarda a última que começou (e quando), só ela grava, e conferir e trocar o
arquivo acontece sob uma trava entre processos.

Nada aqui levanta erro: é rastro, e rastro não pode impedir o agente de subir.
"""

import hashlib
import json
import logging
import os
import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Final

from uniover_agent.adapters.absence_diary import windows_uptime_seconds
from uniover_agent.adapters.update_lock import named_lock

_log = logging.getLogger(__name__)

STATE_FILE: Final = "run-state.json"
OWNER_FILE: Final = "run-state.owner"
LOCK_FILE: Final = "run-state.lock"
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
# é repetida em segundo plano, sem segurar o laço do agente. Enquanto a execução roda ela não é
# descartada: passados 60 s, as tentativas só ficam mais espaçadas.
RETRY_PAUSE_SECONDS: Final = 0.25
RETRY_SECONDS: Final = 60.0
SLOW_RETRY_PAUSE_SECONDS: Final = 1.0
# Depois do `end()` a thread da repetição segura o processo (e a pasta) até desistir. O supervisor
# pede a saída 4 s depois da versão nova conectar e derruba a antiga 10 s depois do pedido
# (`run-agent.ps1`); o `end()` vem no fim do encerramento, então sobra pouco desse prazo.
EXIT_RETRY_SECONDS: Final = 2.0


@dataclass(frozen=True, slots=True)
class PreviousRun:
    """O que se sabe de como a execução anterior terminou."""

    outcome: str
    detail: str


def _now() -> datetime:
    return datetime.now(UTC)


def _is_transient(exc: OSError) -> bool:
    return isinstance(exc, PermissionError) or getattr(exc, "winerror", None) in _SHARING_ERRORS


def _attempts(seconds: float) -> int:
    return max(1, round(seconds / RETRY_PAUSE_SECONDS))


def _identity(record: dict[str, Any]) -> tuple[object, object, object]:
    return record.get("run"), record.get("pid"), record.get("startedAt")


class RunState:
    def __init__(  # noqa: PLR0913 - relógio, uptime, troca, pausa e prazos são injetáveis
        self,
        runtime: Path,
        *,
        pid: int | None = None,
        now: Callable[[], datetime] = _now,
        uptime: Callable[[], float | None] = windows_uptime_seconds,
        replace: Callable[[Path, Path], None] = os.replace,
        sleep: Callable[[float], None] = time.sleep,
        retry_seconds: float = RETRY_SECONDS,
        exit_retry_seconds: float = EXIT_RETRY_SECONDS,
        slow_pause_seconds: float = SLOW_RETRY_PAUSE_SECONDS,
    ) -> None:
        self._path = runtime / STATE_FILE
        self._stop_reason = runtime / STOP_REASON_FILE
        self._owner = runtime / OWNER_FILE
        self._lock_file = runtime / LOCK_FILE
        key = hashlib.sha256(str(runtime).lower().encode("utf-8")).hexdigest()[:16]
        self._lock_name = f"Local\\UniOver-RunState-{key}"
        # A posse é tomada uma vez só: uma repetição antiga não a recupera depois.
        self._claimed = False
        self._pid = pid if pid is not None else os.getpid()
        # Identifica o registro deste escopo: o mesmo processo abre outro quando a TV muda de
        # endereço, com o mesmo PID e às vezes no mesmo segundo.
        self._run = uuid.uuid4().hex
        self._now = now
        # Ordem de partida entre execuções; o `begin()` a atualiza.
        self._started = now().timestamp()
        self._uptime = uptime
        self._ended = False
        self._replace = replace
        self._sleep = sleep
        self._retry_attempts = _attempts(retry_seconds)
        self._exit_attempts = _attempts(exit_retry_seconds)
        self._slow_pause = slow_pause_seconds
        # O registro que este escopo encontrou ao subir: o da execução anterior, que ele substitui.
        # Leitura recusada ao subir: a anterior é desconhecida e vale a primeira leitura que der.
        self._displaced: tuple[object, object, object] | None = None
        self._displaced_known = True
        self._lock = threading.Lock()
        self._unsaved: dict[str, Any] | None = None
        # Há um dono da gravação (a chamada em curso ou a thread da repetição): só ele grava, e
        # sempre o estado mais novo. Muda só sob `_lock`, junto com a decisão de gravar ou sair.
        self._writing = False
        self._attempts_left = 0
        self._retrier: threading.Thread | None = None

    def _on_disk(self) -> dict[str, Any]:
        """O registro no arquivo; ausente ou ilegível é `{}`. Leitura recusada levanta `OSError`."""
        try:
            if self._path.stat().st_size > _MAX_BYTES:
                return {}
            data = json.loads(self._path.read_text(encoding="utf-8-sig"))
        except FileNotFoundError, ValueError:
            return {}
        return data if isinstance(data, dict) else {}

    def _load(self) -> dict[str, Any]:
        with self._lock:
            if self._unsaved is not None:
                # O que ainda não entrou no arquivo é a verdade desta execução.
                return dict(self._unsaved)
        try:
            return self._on_disk()
        except OSError:
            return {}

    def _may_replace(self, current: dict[str, Any]) -> bool:
        """O que a dona pode substituir: o próprio registro, o encontrado ao subir ou um `claimed`.

        Registro `claimed` é de quem toma a posse: se esta é a dona, ele é de uma execução mais
        antiga. Um sem a marca, que não estava ali ao subir, é de um agente que não a conhece.
        """
        if not current or current.get("run") == self._run or current.get("claimed"):
            return True
        if not self._displaced_known:
            self._displaced = _identity(current)
            self._displaced_known = True
        return _identity(current) == self._displaced

    def _store(self, data: dict[str, Any]) -> None:
        temporary = self._path.with_name(f"{self._path.name}.{self._run}.tmp")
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

    def _newer_owner(self) -> bool:
        """A dona registrada começou depois desta? Chamar só sob a trava."""
        try:
            text = self._owner.read_text(encoding="ascii", errors="replace")
            started = float(text.split()[1])
        except FileNotFoundError, IndexError, ValueError:
            return False
        # Partida no futuro: o relógio voltou, e a marca não diz quem é mais nova.
        return self._started < started <= self._now().timestamp()

    def _store_if_latest(self, data: dict[str, Any]) -> bool:
        """Confere e grava sob a trava. `False`: a trava está com outra gravação."""
        self._path.parent.mkdir(parents=True, exist_ok=True)
        with named_lock(self._lock_name, self._lock_file) as held:
            if not held:
                return False
            if not self._claimed:
                if not self._newer_owner():
                    self._owner.write_text(f"{self._run} {self._started}", encoding="ascii")
                self._claimed = True
            owner = self._owner.read_text(encoding="ascii", errors="replace")
            latest = owner.partition(" ")[0] == self._run
            if latest and self._may_replace(self._on_disk()):
                self._store(data)
            else:
                _log.info("outra execução já assumiu o rastro; o desta não é gravado")
        return True

    def _write(self, data: dict[str, Any]) -> None:
        with self._lock:
            self._unsaved = data
            if self._writing:
                # Quem está gravando grava este em seguida.
                return
            self._writing = True
        if self._save_pending():
            return
        with self._lock:
            self._attempts_left = self._exit_attempts if self._ended else self._retry_attempts
        self._retrier = threading.Thread(
            target=self._retry_unsaved, name="run-state-retry", daemon=False
        )
        self._retrier.start()

    def _save_pending(self) -> bool:
        """Grava o estado retido até não sobrar nenhum.

        `False`: troca recusada por quem lê o arquivo, ou trava ocupada; o estado segue retido e
        este segue o dono.
        """
        while True:
            with self._lock:
                data = self._unsaved
                if data is None:
                    self._writing = False
                    return True
            try:
                if not self._store_if_latest(data):
                    return False
            except OSError as exc:
                if _is_transient(exc):
                    return False
                _log.warning("não consegui gravar o rastro da execução", exc_info=True)
            with self._lock:
                if self._unsaved is data:
                    self._unsaved = None
            # Se chegou um estado mais novo enquanto este era gravado, a volta seguinte o grava.

    def _retry_unsaved(self) -> None:
        slowed = False
        while True:
            # Sem a thread principal o processo está saindo, com ou sem `end()`: esta thread não é
            # daemon e não pode segurá-lo além do prazo de saída.
            leaving = not threading.main_thread().is_alive()
            with self._lock:
                if leaving:
                    self._attempts_left = min(self._attempts_left, self._exit_attempts)
                slow = self._attempts_left <= 0
                if slow and (leaving or self._ended):
                    self._unsaved = None
                    self._writing = False
                    break
                if not slow:
                    self._attempts_left -= 1
            if slow and not slowed:
                slowed = True
                _log.warning("rastro da execução ainda preso por outro processo; sigo tentando")
            self._sleep(self._slow_pause if slow else RETRY_PAUSE_SECONDS)
            if self._save_pending():
                return
        _log.warning("não consegui gravar o rastro da execução: arquivo preso por outro processo")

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
        try:
            previous = self._on_disk()
        except OSError:
            previous = {}
            self._displaced_known = False
        else:
            self._displaced = _identity(previous) if previous else None
        reason = self._read_stop_reason()
        started = self._now()
        self._started = started.timestamp()
        self._write(
            {
                "state": "running",
                "run": self._run,
                "claimed": True,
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

    def previous_left_running(self) -> bool:
        """A anterior não saiu de forma ordenada? Só vale antes do `begin()` desta."""
        return self._load().get("state") == "running"

    def end(self, reason: str) -> None:
        """Marca esta execução como encerrada de forma ordenada. Só a primeira chamada vale."""
        if self._ended:
            return
        with self._lock:
            self._ended = True
            # Vale também para a repetição que já passou da janela e ficou sem contagem.
            self._attempts_left = self._exit_attempts
        data = self._load()
        if data and data.get("run") != self._run:
            # O registro é de outra execução (ou o desta nunca chegou ao arquivo): não cabe a esta
            # dizer que ela terminou.
            return
        data.update(state="stopped", reason=reason[:60])
        self._write(data)
