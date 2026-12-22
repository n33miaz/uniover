"""Host visual Windows da bandeja; o controlador Python continua dono das acoes.

O PowerShell do sistema cria o icone e o menu WinForms no mesmo processo STA. Estado sem
segredos atravessa um arquivo atomico; pelo stdout voltam somente nomes de acoes e a confirmacao
do estado aplicado no icone (`APPLIED`, com a visualizacao mostrada). Se o host nao iniciar ou
cair, o chamador usa o menu nativo pystray.
"""

import json
import logging
import os
import queue
import subprocess
import threading
import time
from collections.abc import Callable
from pathlib import Path

from uniover_agent.adapters import pc_screen_presence
from uniover_agent.adapters.pc_screen_presence import (
    TrayBeat,
    acknowledge_viewing,
    close_tray_handle,
    create_tray_wake_event,
    wait_tray_wake,
    wake_tray,
)
from uniover_agent.adapters.process import popen_hidden
from uniover_agent.adapters.tray_controller import TrayController, promote_in_background
from uniover_agent.adapters.tray_registry import FilePromotionMarker, WindowsNotifyIconSettings
from uniover_agent.adapters.tray_win32 import own_image_path
from uniover_agent.adapters.update_basics import DRILL_ENV
from uniover_agent.core.tray_model import (
    FADE_FRAME_MS,
    LOCK_LABELS,
    MENU,
    SPIN_TICK_MS,
    MenuEntry,
    TrayView,
    fade_in_files,
    fade_out_files,
    spin_schedule,
)
from uniover_agent.core.tray_promotion import find_entry
from uniover_agent.ports.diagnostics import Severity

_log = logging.getLogger(__name__)
_READY_TIMEOUT = 8.0
_REFRESH_SECONDS = 2.0
# Até 3,15 s entre as tentativas de trocar o arquivo de estado, que pode estar aberto no host
# ou preso por um antivírus. Esse total entra no prazo de confirmação da visualização.
_REPLACE_DELAYS = (0.05, 0.1, 0.2, 0.4, 0.8, 1.6)
# Quantas trocas do arquivo de estado são tentadas antes de gravar no próprio arquivo.
_REPLACE_ATTEMPTS = 3
# Contadores do processo (lidos por `state_write_stats`): trocas negadas que acabaram em gravação
# direta e gravações que falharam de vez.
_stats_lock = threading.Lock()
_stats = {"fallbacks": 0, "failures": 0}
# ERROR_SHARING_VIOLATION e ERROR_LOCK_VIOLATION: o arquivo está aberto por outro processo.
_SHARING_ERRORS = frozenset({32, 33})
# Tentativas de entregar o `exit_host`: cada uma já repete a troca por vários segundos.
_EXIT_ATTEMPTS = 3
_WARN_EVERY_SECONDS = 60.0
_last_warning = float("-inf")
Record = Callable[[str, Severity, str], None]


def host_script() -> Path:
    return Path(__file__).resolve().parents[3] / "tools" / "tray-host.ps1"


class _HostStoppedError(Exception):
    pass


def _promote_host(
    base: Path,
    executable: str,
    record: Record,
    stopping: threading.Event,
) -> None:
    if os.environ.get(DRILL_ENV) == "1":
        return
    if stopping.is_set():
        return
    settings = WindowsNotifyIconSettings()
    marker = FilePromotionMarker(base / "runtime" / "tray-promoted.json")
    old_path = own_image_path()
    if marker.done(old_path):
        old_entry = find_entry(settings.entries(), old_path)
        if old_entry is None or settings.promoted(old_entry.key) is not True:
            # O icone antigo foi escondido, ou o Windows nao guardou a escolha.
            # A versao nova nao deve torna-lo visivel contra essa preferencia.
            marker.mark(executable)
            return

    def wait_or_stop(seconds: float) -> None:
        if stopping.wait(seconds):
            raise _HostStoppedError

    try:
        promote_in_background(settings, marker, executable, record, sleep=wait_or_stop)
    except _HostStoppedError:
        return


def _write_state(  # noqa: PLR0913 - estado, destino e opções da gravação
    path: Path,
    view: TrayView,
    assets: Path,
    *,
    balloon: dict[str, str] | None = None,
    exit_host: bool = False,
    revision: int = 0,
    record: Record | None = None,
    replace_attempts: int = _REPLACE_ATTEMPTS,
) -> bool:
    """Grava o estado que o host mostra; `False` se não deu (o host segue com o anterior)."""
    data = {
        "icon": str(assets / view.icon_file),
        # Só enquanto atualiza: o host toca `spin_in` (o recorte abrindo) e repete `spin`, um
        # quadro a cada `spin_ms`; ao sair, toca `spin_out` e fica em `icon`.
        "spin": [str(assets / name) for name in spin_schedule()] if view.spinning else [],
        "spin_in": [str(assets / name) for name in fade_in_files()],
        "spin_out": [str(assets / name) for name in fade_out_files()],
        "spin_ms": SPIN_TICK_MS,
        "fade_ms": FADE_FRAME_MS,
        "title": view.title,
        "status": view.status_text + (" · Atenção" if view.attention else ""),
        # Codigo ASCII do estado: o host o compara no lugar do texto acentuado (`tray-host.ps1`).
        "code": view.state,
        # A linha curta sob o estado (vazia esconde o item no menu).
        "detail": view.detail,
        # A visualização da tela em curso (nulo esconde o item de parar).
        "viewing": view.screen_session,
        # O que o item da trava faz e o texto dele (nulo esconde o item).
        "lock": {"step": view.lock, "label": LOCK_LABELS[view.lock]} if view.lock else None,
        "menu": [
            None if entry is None else {"action": entry.action, "label": entry.label}
            for entry in MENU
        ],
        "balloon": balloon,
        "exit": exit_host,
        # Numera cada gravação: o host a devolve em `APPLIED`, e só a confirmação da gravação
        # esperada vale (a de uma visualização igual, anterior, não).
        "rev": revision,
    }
    # Temporário com o número do processo: dois ícones (um antigo que ainda não saiu e o novo)
    # nunca disputam o mesmo arquivo de troca, que era o "arquivo em uso" / "Acesso negado".
    temporary = path.with_name(f"{path.name}.{os.getpid()}.new")
    text = json.dumps(data, ensure_ascii=False)
    try:
        temporary.write_text(text, encoding="utf-8")
        _replace_with_retry(temporary, path, replace_attempts)
    except OSError as exc:
        try:
            temporary.unlink(missing_ok=True)
        except OSError:
            pass
        if not _is_transient(exc):
            return _state_failed(exc, record)
        # A troca segue negada: grava no próprio arquivo (não é atômico, mas o host relê no ciclo).
        try:
            path.write_text(text, encoding="utf-8")
        except OSError as inner:
            return _state_failed(inner, record)
        _bump("fallbacks")
        if record is not None:
            record("tray.state_write_fallback", "warn", type(exc).__name__)
    return True


def _bump(name: str) -> None:
    with _stats_lock:
        _stats[name] += 1


def state_write_stats() -> dict[str, int]:
    """Contadores da gravação do estado: `fallbacks` e `failures`."""
    with _stats_lock:
        return dict(_stats)


def _state_failed(exc: OSError, record: Record | None) -> bool:
    # Não derruba o laço da bandeja: a próxima atualização (a cada poucos segundos) regrava.
    _bump("failures")
    _warn_state_not_written(exc, record)
    return False


def _replace_with_retry(temporary: Path, path: Path, attempts: int | None = None) -> None:
    # O host WinForms (ou um antivírus) pode estar lendo o destino; no Windows isso impede a troca.
    delays = _REPLACE_DELAYS if attempts is None else _REPLACE_DELAYS[: max(attempts - 1, 0)]
    for delay in delays:
        try:
            os.replace(temporary, path)
            return
        except OSError as exc:
            if not _is_transient(exc):
                raise
            time.sleep(delay)
    os.replace(temporary, path)


def _is_transient(exc: OSError) -> bool:
    """Acesso negado ou arquivo em uso por outro processo: passa sozinho, vale tentar de novo."""
    return isinstance(exc, PermissionError) or getattr(exc, "winerror", None) in _SHARING_ERRORS


def _warn_state_not_written(exc: OSError, record: Record | None) -> None:
    """No máximo um aviso por minuto, sem traceback."""
    global _last_warning  # noqa: PLW0603 - limite de frequência do processo
    now = time.monotonic()
    if now - _last_warning >= _WARN_EVERY_SECONDS:
        _last_warning = now
        _log.warning("nao consegui gravar o estado da bandeja (%s); tento de novo", exc)
        if record is not None:
            record("tray.state_write_failed", "warn", type(exc).__name__)


def _confirm_applied(
    applied: tuple[str, int | None, int],
    awaited: tuple[str, int] | None,
    indicator: TrayBeat | None,
) -> None:
    """Renova a prova de vida só quando o host diz que aplicou no ícone o estado esperado.

    `awaited` é a visualização e a gravação do último estado gravado (visualização vazia sem ninguém
    vendo); `None` quando a gravação falhou e nenhuma confirmação vale."""
    viewing, revision, received_tick = applied
    if (
        indicator is None
        or awaited is None
        or (viewing, revision) != awaited
        or not pc_screen_presence.fresh_tray_tick(received_tick)
    ):
        return
    indicator.beat(received_tick)
    if viewing:
        acknowledge_viewing(viewing)


def run_host(  # noqa: PLR0912, PLR0913, PLR0917, PLR0915 - integra processo e comandos
    base: Path,
    assets: Path,
    first: TrayView,
    controller: TrayController,
    set_stop: Callable[[Callable[[], None]], None],
    set_notify: Callable[[Callable[[str, str], bool] | None], None],
    record: Record,
    indicator: TrayBeat | None = None,
) -> bool:
    """Retorna True apos Sair; False quando o host falha e o pystray deve assumir.

    `indicator` recebe a prova de vida enquanto o host confirma que aplica o estado no ícone."""
    script = host_script()
    if not script.is_file():
        return False
    runtime = base / "runtime"
    runtime.mkdir(parents=True, exist_ok=True)
    state = runtime / "tray-host-state.json"
    revision = 1
    written = _write_state(state, first, assets, revision=revision, record=record)
    events: queue.Queue[str] = queue.Queue()
    applied_lock = threading.Lock()
    latest_applied: tuple[str, int | None, int] | None = None
    pending: queue.Queue[dict[str, str]] = queue.Queue()
    stopping = threading.Event()
    executable = (
        Path(os.environ.get("SystemRoot", r"C:\Windows"))
        / "System32"
        / "WindowsPowerShell"
        / "v1.0"
        / "powershell.exe"
    )
    log_path = base / "logs" / "tray-host.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with log_path.open("ab") as errors:
        try:
            process = popen_hidden(
                [
                    str(executable),
                    "-NoProfile",
                    "-Sta",
                    "-WindowStyle",
                    "Hidden",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                    str(script),
                    "-StatePath",
                    str(state),
                    # O host sai sozinho quando este processo some (morto por fora): nunca
                    # fica um ícone órfão segurando o arquivo de estado do próximo.
                    "-ParentPid",
                    str(os.getpid()),
                ],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=errors,
                text=True,
                encoding="utf-8",
                errors="replace",
            )
        except OSError as exc:
            record("tray.host_failed", "warn", f"host visual indisponível: {type(exc).__name__}")
            state.unlink(missing_ok=True)
            return False
        stdout = process.stdout
        if stdout is None:
            process.terminate()
            record("tray.host_failed", "warn", "host visual sem canal de comandos")
            return False

        def read_actions() -> None:
            nonlocal latest_applied
            try:
                for line in stdout:
                    command = line.strip()
                    kind, _, rest = command.partition(" ")
                    if kind != "APPLIED":
                        events.put(command)
                        continue
                    viewing, _, raw_revision = rest.partition(" ")
                    revision = int(raw_revision) if raw_revision.isdecimal() else None
                    received_tick = pc_screen_presence.tray_tick()
                    # Um só aviso na fila aponta para a confirmação mais recente. As ações de
                    # menu continuam na fila, na ordem em que chegaram.
                    with applied_lock:
                        if latest_applied is None:
                            events.put("APPLIED")
                        latest_applied = viewing, revision, received_tick
            finally:
                events.put("EXIT")

        threading.Thread(target=read_actions, name="tray-host-actions", daemon=True).start()
        try:
            ready = events.get(timeout=_READY_TIMEOUT)
        except queue.Empty:
            ready = ""
        if ready != "READY":
            process.terminate()
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                process.kill()
            record("tray.host_failed", "warn", "host visual nao iniciou; menu nativo mantido")
            state.unlink(missing_ok=True)
            return False

        def notify(message: str, title: str) -> bool:
            if process.poll() is not None:
                return False
            pending.put({"message": message, "title": title})
            return True

        set_stop(stopping.set)
        set_notify(notify)
        threading.Thread(
            target=_promote_host,
            args=(base, str(executable), record, stopping),
            name="tray-host-promotion",
            daemon=True,
        ).start()

        def watch_wake() -> None:
            wake = create_tray_wake_event()
            if not wake:
                return
            try:
                while not stopping.is_set():
                    if wait_tray_wake(wake, 0.5) and not stopping.is_set():
                        events.put("WAKE")
            finally:
                close_tray_handle(wake)

        threading.Thread(target=watch_wake, name="tray-host-wake", daemon=True).start()
        view = first
        # Balão já retirado da fila cuja gravação falhou: volta na próxima atualização.
        held_balloon: dict[str, str] | None = None
        # `READY` não conta como prova de vida: ela espera a primeira confirmação do estado.
        awaited = (first.screen_session or "", revision) if written else None
        next_refresh = time.monotonic() + _REFRESH_SECONDS
        try:
            while not stopping.is_set():
                try:
                    line = events.get(timeout=max(0.0, next_refresh - time.monotonic()))
                except queue.Empty:
                    line = ""
                if line == "EXIT" or process.poll() is not None:
                    stopping.set()
                    record("tray.host_failed", "warn", "host visual fechou; menu nativo restaurado")
                    return False
                if line == "APPLIED":
                    with applied_lock:
                        applied, latest_applied = latest_applied, None
                    if applied is not None:
                        _confirm_applied(applied, awaited, indicator)
                    # As confirmações chegam sem parar: não regravam o estado antes da hora, nem
                    # adiam a próxima atualização.
                    if time.monotonic() < next_refresh:
                        continue
                elif line.startswith("ACTION "):
                    # "Parar de mostrar a tela" traz junto a visualização que o menu mostrava, e o
                    # item da trava, o que ele dizia fazer.
                    action, _, shown = line[7:].partition(" ")
                    if any(
                        isinstance(entry, MenuEntry) and entry.action == action for entry in MENU
                    ):
                        controller.handle(action, shown or None)
                if stopping.is_set():
                    break
                try:
                    awaited = None
                    view = controller.refresh()
                    balloon = held_balloon
                    if balloon is None and not pending.empty():
                        balloon = pending.get_nowait()
                    # Guardado antes de gravar: se a gravação lançar, o balão também não se perde.
                    held_balloon = balloon
                    revision += 1
                    if _write_state(
                        state, view, assets, balloon=balloon, revision=revision, record=record
                    ):
                        held_balloon = None
                        awaited = (view.screen_session or "", revision)
                except Exception as exc:
                    _log.warning("nao consegui atualizar o painel da bandeja", exc_info=True)
                    record("tray.refresh_failed", "error", type(exc).__name__)
                next_refresh = time.monotonic() + _REFRESH_SECONDS
            for _ in range(_EXIT_ATTEMPTS):
                revision += 1
                if _write_state(
                    state, view, assets, exit_host=True, revision=revision, record=record
                ):
                    break
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                process.terminate()
            return True
        finally:
            # Antes de esperar o processo: daqui em diante não há ícone garantido.
            if indicator is not None:
                indicator.suspend()
            stopping.set()
            wake_tray()
            set_notify(None)
            stdout.close()
            if process.poll() is None:
                process.terminate()
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                process.kill()
            state.unlink(missing_ok=True)
