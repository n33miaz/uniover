r"""Montagem do serviço do desktop seguro (ADR 0036) e dos comandos que o instalam e tiram.

- `desktop-service`: o serviço `UniOverDesktop` (LocalSystem). Só mantém um ajudante vivo na sessão
  do console; não abre rede, não lê a pasta do usuário, não recebe comandos. Com o acesso antes do
  logon ligado (ADR 0046) e a certeza de que ninguém entrou (`PrelogonWatch`), o ajudante é o da
  tela de entrada.
- `desktop-helper`: o ajudante, lançado pelo serviço na sessão do console, no desktop seguro. Atende
  o pipe local do usuário daquela sessão e só age quando o desktop de entrada não é o dele. Com o
  `--user-sid` da peça de rede (`PRELOGON_SID`), atende só ela, sempre com a trava, e sai assim que
  alguém entra no Windows.
- `secure-desktop install | uninstall | status`: rodam como o usuário; instalar e tirar pedem UAC
  uma vez. Recusado o UAC, nada muda. Tirar usa a cópia protegida do script.
- `python -m uniover_agent.composition.secure_desktop` (`plan`): só o instalador automático usa.
  Confere e prepara o mesmo passo, sem pedir nada: o instalador o leva no único UAC dele.
- `secure-desktop lock-on | lock-off`: liga (ou atualiza) e desliga a trava da tela de bloqueio
  (ADR 0042), com um pedido de UAC, pela cópia protegida do script.
- `secure-desktop prelogon-on | prelogon-off`: em `secure_desktop_prelogon`.
- `lock_watch`: enquanto o agente serve, confere se o que o ajudante fixou ainda vale na API e se a
  cópia instalada é a deste agente, e deixa as diferenças para o ícone da bandeja avisar (e mostrar
  o item da trava). Nunca muda a trava, não reinstala nem pede elevação.

Registro de auditoria: `%ProgramData%\UniOver\desktop\logs` (lançamentos, conexões aceitas e
recusadas com o pid, contagens por minuto e nomes de desktop; nunca teclas nem imagens).
"""

import asyncio
import contextlib
import ctypes
import json
import logging
import math
import os
import stat
import sys
import threading
import time
from base64 import b64decode
from collections.abc import Awaitable, Callable, Iterator, Mapping, Sequence
from pathlib import Path
from typing import Any, Final, Literal

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from uniover_agent.adapters import bitlocker, elevated_inputs, prelogon_state
from uniover_agent.adapters.installed_helper import (
    HELPER_CHANGE_FILE,
    HelperChange,
    helper_change,
)
from uniover_agent.adapters.unlock_candidates import (
    UnlockCandidatesError,
    UnlockSettings,
    load_candidates,
)
from uniover_agent.composition.secure_desktop_lock_state import (
    LoadCandidates,
    _leave_change,
    _tell_tray,
)
from uniover_agent.composition.secure_desktop_lock_state import check_lock as check_lock  # noqa: PLC0414 - reexport
from uniover_agent.composition.system import EXIT_FAILURE, EXIT_OK
from uniover_agent.config import agent_source_dir
from uniover_agent.core.pc.prelogon import (
    PRELOGON_SERVICE,
    PRELOGON_SID,
    Blocker,
    LockFile,
    SignInScreen,
    StartLog,
    blockers,
    describe,
    signed_in,
)
from uniover_agent.core.pc.secure_desktop import (
    ERROR_UNLOCK_REQUIRED,
    NO_SESSION,
    AuditCounters,
    BrokerLimits,
    BrokerSession,
    DesktopTracker,
    HelperSupervisor,
    Launch,
    ProtocolError,
    RateLimiter,
    Stop,
    SupervisorTimings,
    admit_peer,
    encode_message,
    read_message,
    service_refusal,
)
from uniover_agent.core.pc.unlock_gate import (
    MAX_HOLDERS,
    PRELOGON_DOMAIN,
    PROOF_DOMAIN,
    Challenges,
    DesktopWatch,
    SessionNotices,
    SignedProofs,
    UnlockGate,
    key_id,
)
from uniover_agent.core.presence_service import ElevatedStep
from uniover_agent.ports.file_guard import FileGuard
from uniover_agent.ports.presence import ElevationResult, Elevator

_log = logging.getLogger(__name__)

EXIT_DECLINED: Final = 9
SCRIPT_NAME: Final = "install-desktop.ps1"
# Os que sobem com elevação, como `$ProtectedScripts` no `install-desktop.ps1`: cada um carrega o
# seguinte, e a instalação copia todos para a pasta protegida.
LOCK_SCRIPTS: Final = ("unlock-trust.ps1", SCRIPT_NAME, "install-presence.ps1")
# Uma cópia protegida antiga não tem este; a trava dela funciona sem ele.
ELEVATED_SCRIPTS: Final = (*LOCK_SCRIPTS, "install-prelogon.ps1")
# A remoção só carrega o da presença: não depende do script da trava.
UNINSTALL_SCRIPTS: Final = (SCRIPT_NAME, "install-presence.ps1")
# A linha que `plan` deixa para o `install-windows.ps1`.
PLAN_PREFIX: Final = "UNIOVER-DESKTOP="
# Pede a `plan` também a credencial do acesso antes do logon (ADR 0046).
PRELOGON_SWITCH: Final = "--prelogon"
SERVICE_NAME: Final = "UniOverDesktop"
# `unlock-trust.ps1`: a pessoa desistiu ou errou o código, e nada mudou.
LOCK_GAVE_UP: Final = 2
AUDIT_SECONDS: Final = 60.0
# O primeiro pedido inteiro: o agente o manda assim que abre o pipe.
HELLO_SECONDS: Final = 5.0
# A resposta e o pedido seguinte. Mais que os 120 s de um código ou de uma liberação, que caem com a
# conexão; o agente troca a dele antes (`RENEW_SECONDS`), então uma sessão parada não perde nada.
IDLE_SECONDS: Final = 300.0
# De quanto em quanto tempo os dois limites acima são conferidos.
WATCH_SECONDS: Final = 0.5
# De quanto em quanto tempo o ajudante da tela de entrada olha se alguém entrou, com ou sem pedido.
SIGN_IN_SECONDS: Final = 0.25
# Os erros do `CreateNamedPipeW` quando o nome já existe e não é deste processo.
PIPE_NAME_TAKEN: Final = frozenset({5, 231})  # ERROR_ACCESS_DENIED, ERROR_PIPE_BUSY
# Na pasta do ajudante (só administradores e SYSTEM escrevem): o PC e as chaves de quem confirma.
UNLOCK_FILE: Final = "unlock.json"
# O campo dele que liga o acesso antes do logon (ADR 0046). Sem ele, o modo fica desligado.
PRELOGON_FIELD: Final = "prelogon"
MAX_UNLOCK_FILE_BYTES: Final = 64 * 1024
_NETWORK_SERVICE_KEY: Final = rf"SYSTEM\CurrentControlSet\Services\{PRELOGON_SERVICE}"
_STARTS_ENABLED: Final = frozenset({2, 3})  # SERVICE_AUTO_START, SERVICE_DEMAND_START
# O serviço só precisa disto (o instalador restringe o token do serviço a esta lista).
SERVICE_PRIVILEGES: Final = (
    "SeTcbPrivilege",
    "SeAssignPrimaryTokenPrivilege",
    "SeIncreaseQuotaPrivilege",
)
_WINDOWS_ONLY: Final = "O serviço do desktop seguro só existe no Windows."
_HELPER_LATE: Final = (
    "O controle na tela de bloqueio foi instalado, mas ainda não confirmou que está pronto. "
    "Se ele não funcionar, reinicie o PC."
)
_PRELOGON_FAILED: Final = (
    "O controle na tela de bloqueio foi instalado. A parte que atende antes de entrar no Windows "
    "não foi, e segue desligada; veja prelogon-install.log em ProgramData\\UniOver."
)
_PRELOGON_CLOSED: Final = (
    "A instalação desligou o acesso antes de entrar no Windows. Para ligá-lo de novo: "
    "`uniover-agent secure-desktop prelogon-on`."
)
_DECLINED: Final = "Permissão recusada. Nada mudou neste PC."
UPDATE_FIRST: Final = "instale ou atualize antes o serviço (`uniover-agent secure-desktop install`)"


def _logging(name: str) -> None:
    from uniover_agent.adapters import secure_desktop_windows as win  # noqa: PLC0415
    from uniover_agent.composition import system  # noqa: PLC0415

    system.configure_logging("INFO", str(win.data_dir() / win.LOG_DIR / name))


# ---------------------------------------------------------------------------------------------
# O serviço
# ---------------------------------------------------------------------------------------------


def run_service(*, console: bool = False, timings: SupervisorTimings | None = None) -> int:
    from uniover_agent.adapters import secure_desktop_windows as win  # noqa: PLC0415

    _logging(win.SERVICE_LOG)

    def body(stop: threading.Event) -> int:
        win.enable_privileges(SERVICE_PRIVILEGES)
        _log.info("serviço do desktop seguro iniciado")
        worker = threading.Thread(target=bitlocker.monitor, args=(stop,), daemon=True)
        worker.start()
        try:
            supervise(stop, timings or SupervisorTimings())
        finally:
            stop.set()
            # A reading in progress does not hold the service back.
            worker.join(timeout=1)
        _log.info("serviço do desktop seguro parado")
        return EXIT_OK

    if console:
        stop = threading.Event()
        try:
            return body(stop)
        except KeyboardInterrupt:
            stop.set()
            return EXIT_OK
    from uniover_agent.adapters.windows_service import run_as_service  # noqa: PLC0415

    return run_as_service(win.SERVICE_NAME, body)


def supervise(stop: threading.Event, timings: SupervisorTimings) -> None:
    from uniover_agent.adapters import secure_desktop_windows as win  # noqa: PLC0415

    supervisor = HelperSupervisor(timings)
    helper: win.HelperProcess | None = None
    prelogon = PrelogonWatch(win)
    start = StartLog(win.uptime_seconds)
    python = win.helper_python()
    try:
        while not stop.is_set():
            now = time.monotonic()
            session = win.active_console_session()
            user = win.session_user_sid(session) if session != NO_SESSION else None
            if prelogon.poll() and user is None:
                user = PRELOGON_SID  # o ajudante da tela de entrada, só para a peça de rede
            alive = helper.alive() if helper is not None else False
            action = supervisor.decide(session, user, alive, now)
            if isinstance(action, Stop) and helper is not None:
                _log.info("ajudante pid %s sai: %s", helper.pid, action.reason)
                helper.stop()
                helper = None
                running = supervisor.running
                sign_in = running is not None and running.user_sid == PRELOGON_SID
                # O da tela de entrada sai sozinho quando alguém entra: não é queda, e o da tela de
                # bloqueio entra já, sem esperar outra volta.
                left = sign_in and user != PRELOGON_SID
                supervisor.stopped(now, crashed=not alive and not left)
                if left:
                    continue
            elif isinstance(action, Launch):
                helper = _launch(win, supervisor, action, python, now)
                if helper is not None and action.user_sid == PRELOGON_SID:
                    start.step("ajudante da tela de entrada lançado")
            stop.wait(timings.poll_seconds)
    finally:
        if helper is not None:
            helper.stop()
        _forget_secrets(win.data_dir())


class PrelogonWatch:
    """Consulta a regra do acesso antes do logon a cada volta e registra só quando a resposta
    muda."""

    def __init__(self, win: Any, guard: FileGuard | None = None) -> None:
        self._win = win
        self._guard = guard
        self._last: tuple[Blocker, ...] | None = None

    def poll(self) -> bool:
        """O modo está aberto agora?"""
        answer = self._answer()
        if answer != self._last:
            self._last = answer
            _log.info("%s", describe(answer))
        return not answer

    def _answer(self) -> tuple[Blocker, ...]:
        file, enabled = LockFile.INVALID, False
        try:
            file, enabled = _prelogon_lock(self._win.data_dir(), self._guard)
            enabled = enabled and _network_service_enabled()
            someone = signed_in(self._win.read_sessions())  # por último: a leitura mais nova
        except Exception:  # sem leitura: fechado, e o serviço segue
            someone = None
        return blockers(enabled=enabled, lock=file, signed_in=someone)


def _network_service_enabled() -> bool:
    """A partida da peça de rede está ligada? Uma reinstalação a desativa e deixa o `unlock.json`
    como estava. Sem o serviço ou sem leitura: não."""
    if sys.platform != "win32":
        return False
    import winreg  # noqa: PLC0415 - só existe no Windows

    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, _NETWORK_SERVICE_KEY) as key:
            return winreg.QueryValueEx(key, "Start")[0] in _STARTS_ENABLED
    except OSError:
        return False


def _launch(win: Any, supervisor: HelperSupervisor, action: Launch, python: str, now: float) -> Any:
    try:
        command = win.helper_command(python, action.session, action.user_sid)
        helper = win.launch_helper(action.session, command)
    except (OSError, ValueError) as exc:
        _log.warning("ajudante não subiu na sessão %s: %s", action.session, exc)
        supervisor.launch_failed(now)
        return None
    _log.info("ajudante pid %s na sessão %s", helper.pid, action.session)
    supervisor.launched(action, now)
    return helper


def _forget_secrets(folder: Path) -> None:
    with contextlib.suppress(OSError):
        for path in folder.glob("session-*.key"):
            with contextlib.suppress(OSError):
                path.unlink()


# ---------------------------------------------------------------------------------------------
# O ajudante
# ---------------------------------------------------------------------------------------------


def run_helper(
    session: int,
    user_sid: str,
    *,
    limits: BrokerLimits | None = None,
    gate: UnlockGate | None = None,
) -> int:
    """Sem `gate`, a trava vem de `unlock.json` (`_pinned_gate`); sem o arquivo, é o ADR 0036."""
    from uniover_agent.adapters import secure_desktop_windows as win  # noqa: PLC0415

    _logging(win.HELPER_LOG)
    if win.own_session() != session:
        _log.error("ajudante fora da sessão pedida (%s); saindo", session)
        return EXIT_FAILURE
    with contextlib.suppress(Exception):
        # Pixels físicos: o recorte pedido pelo agente já vem em pixels físicos.
        ctypes.windll.user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
    # O serviço já lança o ajudante sem privilégios; aqui ele confere no próprio token (segunda
    # linha) e não sobe se algum ficou.
    try:
        win.drop_privileges()
    except OSError as exc:
        _log.error("privilégios ainda no token do ajudante (%s); saindo", exc)
        return EXIT_FAILURE
    sign_in: SignInScreen | None = None
    if user_sid == PRELOGON_SID:
        sign_in = SignInScreen(_alone(win), win.monitor_rows)
        gate = _sign_in_gate(win, session, sign_in)
        if gate is None:
            return EXIT_FAILURE
    elif gate is None:
        gate = _pinned_gate(win.data_dir(), session, max_holders=win.PIPE_INSTANCES)
    try:
        secret = win.write_secret(session, user_sid)
    except OSError as exc:
        _log.error("segredo da conexão não gravado (%s); saindo", exc)
        return EXIT_FAILURE
    worker = win.DesktopWorker(
        DesktopTracker(win.Win32DesktopApi()),
        win.send_events,
        win.grab_rgb,
        capture_tracker=DesktopTracker(win.Win32DesktopApi()),
        recheck=sign_in is not None,
    )
    if gate is not None:
        _watch_unlock(worker, gate, _session_notices)
        _watch_sign_in(sign_in, gate, _leave_now)
    audit = AuditCounters()
    shared = threading.Lock()
    events, captures, states = _limiters(limits or BrokerLimits())
    _start_audit(audit, shared)
    slots = threading.BoundedSemaphore(win.PIPE_INSTANCES)
    try:
        listening = win.create_pipe(session, user_sid, first=True)
    except OSError as exc:
        # Alguém criou o pipe antes (o primeiro precisa ser este processo): sai, e o serviço tenta
        # de novo com espera.
        taken = exc.errno in PIPE_NAME_TAKEN
        reason = "outro programa já usa o nome do pipe" if taken else "pipe recusado"
        _log.error("%s (%s); saindo, e o serviço tenta de novo", reason, exc)
        return EXIT_FAILURE
    # O `install-desktop.ps1` espera esta linha: só com o pipe criado há quem atenda.
    _log.info("ajudante no ar na sessão %s", session)
    _note_ready(win, sign_in)
    while True:
        try:
            win.accept(listening)
        except OSError:
            broken = listening
            listening = win.create_pipe(session, user_sid, first=False)
            win.PipeChannel(broken).close()
            continue
        accepted = listening
        # A próxima instância nasce antes de qualquer outra fechar: o nome do pipe nunca fica livre
        # para outro processo criá-lo.
        listening = win.create_pipe(session, user_sid, first=False)
        _admit(
            win,
            accepted,
            session,
            user_sid,
            audit,
            shared,
            slots,
            (secret, worker, events, captures, states),
            gate=gate,
            sign_in=sign_in,
        )


def _limiters(limits: BrokerLimits) -> tuple[RateLimiter, RateLimiter, RateLimiter]:
    return (
        RateLimiter(limits.events_per_second, limits.events_burst, time.monotonic),
        RateLimiter(limits.captures_per_second, limits.captures_burst, time.monotonic),
        RateLimiter(limits.states_per_second, limits.states_burst, time.monotonic),
    )


def _note_ready(win: Any, sign_in: SignInScreen | None) -> None:
    if sign_in is not None:
        StartLog(win.uptime_seconds).step("ajudante da tela de entrada pronto")


def _sign_in_gate(win: Any, session: int, sign_in: SignInScreen) -> UnlockGate | None:
    gate = _prelogon_gate(win.data_dir(), session, max_holders=win.PIPE_INSTANCES)
    if gate is None or not sign_in.alone():
        _log.error("a tela de entrada não pode ser atendida agora; saindo")
        return None
    return gate


def _alone(win: Any) -> Callable[[], bool]:
    """É certo que ninguém entrou no Windows, lido na hora; dúvida ou falha: não."""

    def alone() -> bool:
        try:
            return signed_in(win.read_sessions()) is False
        except Exception:
            return False

    return alone


def _watch_sign_in(
    sign_in: SignInScreen | None,
    gate: UnlockGate,
    leave: Callable[[], None],
    *,
    pause: float = SIGN_IN_SECONDS,
) -> threading.Event | None:
    """Quando alguém entra (ou não dá mais para ter certeza), fecha a trava e o ajudante sai: todas
    as conexões caem, com pedido em curso ou não. Na tela de bloqueio (`None`) não há o que
    vigiar. O evento devolvido encerra a vigia sem fechar a trava nem sair."""
    if sign_in is None:
        return None
    stop = threading.Event()

    def keep() -> None:
        while sign_in.alone():
            if stop.wait(pause):
                return
        gate.revoke()
        _log.info("alguém entrou no Windows, ou não deu para saber; o ajudante sai")
        leave()

    threading.Thread(target=keep, name="sign-in-watch", daemon=True).start()
    return stop


def _leave_now() -> None:
    """Termina o processo: a thread principal fica presa à espera do pipe. A trava já fechou."""
    logging.shutdown()
    os._exit(EXIT_OK)


def _pinned_gate(
    folder: Path,
    session: int,
    *,
    monotonic: Callable[[], float] = time.monotonic,
    max_holders: int = MAX_HOLDERS,
    guard: FileGuard | None = None,
) -> UnlockGate | None:
    """A trava montada de `unlock.json`: `{"device": "<PC>", "keys": ["<Ed25519, 32 bytes em
    base64>", ...]}`, escrito pelo passo com elevação. Sem o arquivo, `None` (ADR 0036, recurso
    desligado). Link (nele ou numa pasta acima, mesmo sem destino), ilegível, fora do formato ou que
    outra conta possa alterar (`guard`): trava que recusa toda prova, nunca ponte sem trava."""
    challenges = Challenges(monotonic)
    try:
        pinned = _load_pinned(folder, session, challenges, guard, _log.error)
    except Exception:  # fora do formato: fechada
        _log.error("%s fora do formato; toda prova será recusada", UNLOCK_FILE)
        return UnlockGate(_refuse_proof, monotonic, max_holders=max_holders, challenges=challenges)
    return None if pinned is None else _build_gate(pinned[0], monotonic, max_holders, challenges)


def _prelogon_gate(
    folder: Path, session: int, *, max_holders: int = MAX_HOLDERS, guard: FileGuard | None = None
) -> UnlockGate | None:
    """A trava da tela de entrada; `None` se o `unlock.json` não liga o modo ou não é confiável.
    Aqui ela nunca é opcional. O modo e as chaves saem da mesma leitura: um arquivo trocado no meio
    não liga o modo de um com as chaves do outro."""
    challenges = Challenges(time.monotonic)
    try:
        pinned = _load_pinned(folder, session, challenges, guard, _log.error, PRELOGON_DOMAIN)
    except Exception:
        _log.error("%s fora do formato; a tela de entrada fica fechada", UNLOCK_FILE)
        return None
    if pinned is None or pinned[1].get(PRELOGON_FIELD) is not True:
        return None
    return _build_gate(pinned[0], time.monotonic, max_holders, challenges)


def _build_gate(
    verify: SignedProofs,
    monotonic: Callable[[], float],
    max_holders: int,
    challenges: Challenges,
) -> UnlockGate:
    key_ids = tuple(dict.fromkeys(key_id(key) for key in verify.keys))
    return UnlockGate(
        verify, monotonic, max_holders=max_holders, challenges=challenges, key_ids=key_ids
    )


def _prelogon_lock(folder: Path, guard: FileGuard | None) -> tuple[LockFile, bool]:
    """A trava, conferida como a do ajudante, e se ela liga o acesso antes do logon: só com
    `"prelogon": true` no `unlock.json`. Ligar ou desligar a trava reescreve o arquivo sem o campo,
    então o modo nunca volta sozinho. Sem log: o serviço lê a cada volta."""
    try:
        pinned = _load_pinned(folder, 0, Challenges(time.monotonic), guard, lambda *_: None)
    except Exception:
        return LockFile.INVALID, False
    if pinned is None:
        return LockFile.MISSING, False
    return LockFile.VALID, pinned[1].get(PRELOGON_FIELD) is True


def _load_pinned(  # noqa: PLR0913, PLR0917 - o arquivo, a conexão e quem confere
    folder: Path,
    session: int,
    challenges: Challenges,
    guard: FileGuard | None,
    report: Callable[..., None],
    domain: bytes = PROOF_DOMAIN,
) -> tuple[SignedProofs, dict[str, Any]] | None:
    """O conferente das provas e o documento de `unlock.json`; `None` sem o arquivo. Levanta erro se
    ele não é confiável ou está fora do formato; `report` recebe o motivo da recusa."""
    from uniover_agent.adapters.presence_elevation import first_link  # noqa: PLC0415

    path = folder / UNLOCK_FILE
    try:
        link = first_link(path)
    except FileNotFoundError:
        return None
    if link is not None:
        report("%s recusado: '%s' é um link", UNLOCK_FILE, link)
        raise ValueError("link no caminho")
    raw = _read_pinned(path, guard, report)
    data = json.loads(raw)
    encoded = data["keys"]
    if not isinstance(encoded, list) or not encoded or len(raw) > MAX_UNLOCK_FILE_BYTES:
        raise ValueError("chaves fora do formato")
    keys = [Ed25519PublicKey.from_public_bytes(b64decode(key, validate=True)) for key in encoded]
    return SignedProofs(keys, data["device"], session, challenges, domain=domain), data


def _read_pinned(path: Path, guard: FileGuard | None, report: Callable[..., None]) -> bytes:
    """O conteúdo, ou vazio se não é um arquivo comum, não é confiável ou não abre. Conferido antes
    de abrir (o recusado nunca é aberto) e de novo aberto, quando o Windows não deixa trocá-lo: se o
    aberto é o do caminho, o conferido é o lido."""
    try:
        if not stat.S_ISREG(os.lstat(path).st_mode) or not _only_admins_write(path, guard, report):
            return b""
        with path.open("rb") as file:
            if not os.path.samestat(os.fstat(file.fileno()), os.lstat(path)):
                return b""
            if not _only_admins_write(path, guard, report):
                return b""
            return file.read(MAX_UNLOCK_FILE_BYTES + 1)
    except OSError:  # inclusive se sumiu depois de visto
        return b""


def _only_admins_write(path: Path, guard: FileGuard | None, report: Callable[..., None]) -> bool:
    try:
        refusal = (guard or _default_file_guard()).refusal(path)
    except Exception as exc:  # sem ler as permissões: não confia
        refusal = f"permissões ilegíveis ({exc})"
    if refusal is not None:
        report("%s recusado: %s", path.name, refusal)
    return refusal is None


def _default_file_guard() -> FileGuard:
    from uniover_agent.adapters.file_guard_windows import AdminFileGuard  # noqa: PLC0415

    return AdminFileGuard()


def _refuse_proof(_proof: bytes) -> float | None:
    return None


def _session_notices() -> SessionNotices:
    from uniover_agent.adapters import session_notices_windows as notices  # noqa: PLC0415

    return notices.WtsSessionNotices(notices.Win32NoticeApi())


def _watch_unlock(
    worker: Any, gate: UnlockGate, notices: Callable[[], SessionNotices], *, pause: float = 5.0
) -> threading.Event:
    """A vigia sobe antes do pipe e lê o desktop por `worker.current`, a thread que age. Se parar,
    a trava já fechou; depois de `pause`, outra vigia com avisos novos (eles valem uma vez)."""
    stop = threading.Event()

    def keep() -> None:
        while not stop.is_set():
            try:
                DesktopWatch(gate, worker.current, worker.secure_desktops, notices()).run(stop)
            except Exception:  # a trava fica desarmada até a próxima vigia
                _log.exception("vigia do desbloqueio parou")
            stop.wait(pause)

    threading.Thread(target=keep, name="unlock-watch", daemon=True).start()
    return stop


def _admit(  # noqa: PLR0913, PLR0917 - as partes do ajudante, montadas em `run_helper`
    win: Any,
    handle: int,
    session: int,
    user_sid: str,
    audit: AuditCounters,
    shared: threading.Lock,
    slots: threading.BoundedSemaphore,
    parts: tuple[bytes, Any, RateLimiter, RateLimiter, RateLimiter],
    *,
    gate: UnlockGate | None = None,
    sign_in: SignInScreen | None = None,
) -> None:
    channel = win.PipeChannel(handle)
    facts = win.client_facts(handle) if sign_in is None else win.client_facts(handle, PRELOGON_SID)
    reason = admit_peer(
        channel,
        facts,
        session=session,
        user_sid=user_sid,
        slots=slots,
        audit=audit,
        shared=shared,
        refusal=None if sign_in is None else service_refusal,
    )
    if reason is not None:
        _log.warning("cliente pid %s recusado: %s", facts.pid, reason)
        return
    _log.info("cliente pid %s conectado", facts.pid)
    secret, worker, events, captures, states = parts
    # Uma lista só: o pedido e a thread do desktop conferem a mesma.
    broker = BrokerSession(
        secret,
        worker,
        audit,
        events,
        captures,
        states,
        secure_desktops=worker.secure_desktops,
        gate=gate,
        sign_in=sign_in,
        lock=shared,
    )
    if sign_in is not None:
        broker.connected = channel.connected
    serving = (channel, broker, shared, slots)
    try:
        threading.Thread(target=_serve, args=serving, daemon=True).start()
    except RuntimeError as exc:  # sem thread, ninguém mais devolveria a vaga
        _log.error("cliente pid %s sem atendimento (%s)", facts.pid, exc)
        channel.close()
        slots.release()


class _Patience:
    """O prazo da conexão: vencido, a leitura ou a escrita em curso é cancelada. Repete a cada
    volta, porque o cancelamento só alcança o que já começou."""

    def __init__(self, channel: Any) -> None:
        self._channel = channel
        self._due = time.monotonic() + HELLO_SECONDS
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._watch, name="pipe-patience", daemon=True)

    def __enter__(self) -> _Patience:
        self._thread.start()
        return self

    def __exit__(self, *_: object) -> None:
        # Espera a thread: depois de fechado, o número do canal pode ser de outro.
        self._stop.set()
        self._thread.join()

    def give(self, seconds: float) -> None:
        self._due = time.monotonic() + seconds

    def _watch(self) -> None:
        warned = False
        while not self._stop.wait(WATCH_SECONDS):
            if time.monotonic() < self._due:
                continue
            if not warned:
                _log.warning("conexão sem pedido dentro do prazo; fechando")
                warned = True
            self._channel.cancel()


def _serve(
    channel: Any,
    broker: BrokerSession,
    shared: threading.Lock,
    slots: threading.BoundedSemaphore,
) -> None:
    try:
        with _Patience(channel) as patience:
            while _serve_one(channel, broker, shared, patience):
                pass
    except EOFError, OSError:
        return
    finally:
        try:
            broker.close()  # antes da vaga: quem entra no lugar já encontra a autorização livre
        finally:
            try:
                channel.close()
            finally:
                slots.release()


def _serve_one(
    channel: Any, broker: BrokerSession, shared: threading.Lock, patience: _Patience
) -> bool:
    """Um pedido, e se a conexão continua. Uma chamada por pedido: à espera do próximo, nem o que
    foi digitado nem a imagem do anterior continuam na memória."""
    try:
        # Nenhum pedido tem corpo: um anunciado é recusado sem esperar pelos bytes.
        header, _body = read_message(channel.read_exact, max_body=0)
    except ProtocolError:
        with shared:
            broker.audit.reject("protocol")
        return False
    patience.give(math.inf)  # o trabalho do ajudante não conta
    # Sem o `shared` em volta: a sessão o toma só para contar e limitar.
    reply, body, keep = broker.handle(header)
    verify = broker.gate.verify if broker.gate is not None else None
    if reply.get("keyIds") and isinstance(verify, SignedProofs):
        reply["device"] = verify.device  # o `hello` com a trava ligada
    patience.give(IDLE_SECONDS)
    message = encode_message(reply, body)
    if body and not broker.may_deliver():
        body = b""
        message = encode_message({"ok": False, "error": ERROR_UNLOCK_REQUIRED})
    if body and broker.sign_in is not None:
        # Uma imagem sai em várias partes: revogada no meio, o resto não sai.
        channel.write(message, broker.may_deliver)
    else:
        channel.write(message)
    return keep


def _start_audit(audit: AuditCounters, shared: threading.Lock) -> threading.Event:
    stop = threading.Event()
    serving = (audit, shared, stop)
    threading.Thread(target=_audit_loop, args=serving, name="helper-audit", daemon=True).start()
    return stop


def _audit_loop(audit: AuditCounters, shared: threading.Lock, stop: threading.Event) -> None:
    while not stop.wait(AUDIT_SECONDS):
        with shared:
            if audit.busy():
                _log.info("auditoria: %s", audit.summary())
                audit.reset()


# ---------------------------------------------------------------------------------------------
# Os comandos do usuário
# ---------------------------------------------------------------------------------------------


def _script() -> Path:
    return agent_source_dir() / "tools" / SCRIPT_NAME


def _default_elevator(
    loaded: tuple[str, ...] = ELEVATED_SCRIPTS, *, in_place: bool = False
) -> Elevator:
    from uniover_agent.adapters.presence_elevation import ShellElevator  # noqa: PLC0415

    return ShellElevator(loaded, in_place=in_place)


def _requester_sid() -> str:
    from uniover_agent.adapters import secure_desktop_windows as win  # noqa: PLC0415

    token = win.HANDLE()
    kernel = ctypes.windll.kernel32
    advapi = ctypes.windll.advapi32
    advapi.OpenProcessToken.argtypes = (win.HANDLE, win.DWORD, ctypes.POINTER(win.HANDLE))
    kernel.GetCurrentProcess.restype = win.HANDLE
    if not advapi.OpenProcessToken(kernel.GetCurrentProcess(), 0x8, ctypes.byref(token)):
        raise OSError("OpenProcessToken")
    try:
        return win.token_user_sid(token)
    finally:
        kernel.CloseHandle(token)


async def _elevated(step: ElevatedStep, elevator: Elevator) -> ElevationResult:
    return await asyncio.to_thread(elevator.run, step.script, list(step.arguments))


def _service_state() -> str:
    from uniover_agent.adapters.windows_service import query_state  # noqa: PLC0415

    return query_state(SERVICE_NAME)


async def _first_lock_arguments(load: LoadCandidates) -> tuple[str, ...]:
    """Os candidatos para a janela da primeira instalação; sem eles, instala só o serviço."""
    try:
        candidates = await load()
    except UnlockCandidatesError as exc:
        _log.info("instalação sem a janela da trava: %s", exc)
        return ()
    if candidates is None:
        return ()
    return ("-UnlockDevice", candidates.device, "-UnlockKeys", ",".join(candidates.keys))


def _install_log() -> Path:
    from uniover_agent.adapters import secure_desktop_windows as win  # noqa: PLC0415

    return win.data_dir().parent / "desktop-install.log"


async def _install_step(load: LoadCandidates) -> tuple[ElevatedStep, bool] | None:
    """O passo com elevação e se é a primeira instalação; sem o `uv`, avisa e não há passo."""
    from uniover_agent.composition.presence import _final_path, find_uv  # noqa: PLC0415

    uv = find_uv()
    if uv is None:
        print("Não achei o `uv` deste PC (o instalador do agente o instala).", file=sys.stderr)
        return None
    arguments: tuple[str, ...] = (
        "-Action", "install",
        "-Source", _final_path(agent_source_dir()),
        "-Uv", _final_path(uv),
        "-RequesterSid", _requester_sid(),
    )  # fmt: skip
    first = _service_state() == "not_installed"
    if first:
        arguments += await _first_lock_arguments(load)
    return ElevatedStep(_script(), arguments), first


def _with_digest(step: ElevatedStep) -> ElevatedStep | None:
    """O passo com o resumo do que ele vai instalar; sem conseguir calculá-lo, avisa e não há
    passo."""
    values = dict(zip(step.arguments[::2], step.arguments[1::2], strict=True))
    try:
        digest = elevated_inputs.inputs_digest(values["-Source"], values["-Uv"])
    except (OSError, elevated_inputs.InputsError) as exc:
        print(f"Não pedi a permissão de administrador: {exc}.", file=sys.stderr)
        return None
    return ElevatedStep(step.script, (*step.arguments, "-InputsDigest", digest))


async def plan(*, load: LoadCandidates = load_candidates, prelogon: bool = False) -> int:
    """O passo de `install` para o instalador automático, sem pedir elevação: uma linha com os
    valores em JSON e base64. As conferências de antes do UAC são feitas aqui; recusado, não há
    linha. Só com `prelogon` a API é consultada sobre o acesso antes do logon."""
    if sys.platform != "win32":
        print(_WINDOWS_ONLY, file=sys.stderr)
        return EXIT_FAILURE
    from uniover_agent.adapters.presence_elevation import scripts_refusal  # noqa: PLC0415

    prepared = await _install_step(load)
    if prepared is None:
        return EXIT_FAILURE
    step, _ = prepared
    refusal = scripts_refusal(step.script, ELEVATED_SCRIPTS)
    if refusal is not None:
        print(f"Passo de administrador recusado: {refusal}.", file=sys.stderr)
        return EXIT_FAILURE
    pinned = _with_digest(step)
    if pinned is None:
        return EXIT_FAILURE
    from uniover_agent.adapters.presence_files import TempHandoffStore  # noqa: PLC0415
    from uniover_agent.composition import prelogon_credential  # noqa: PLC0415

    store = TempHandoffStore()
    given = (await prelogon_credential.request(store) if prelogon else ()) or ()
    try:
        data = elevated_inputs.step_data(
            pinned.script, ELEVATED_SCRIPTS, (*pinned.arguments, *given)
        )
    except (OSError, elevated_inputs.InputsError) as exc:
        prelogon_credential.discard(store, given)
        print(f"Passo de administrador recusado: {exc}.", file=sys.stderr)
        return EXIT_FAILURE
    print(PLAN_PREFIX + data)
    return EXIT_OK


async def install(  # noqa: PLR0911 - um retorno por desfecho
    *, elevator: Elevator | None = None, load: LoadCandidates = load_candidates
) -> int:
    """Instala (ou reinstala) o serviço do desktop seguro. Um pedido de UAC; recusado, nada muda.
    A credencial do acesso antes do logon não é pedida aqui: quem o escolhe usa `prelogon-on`, que
    pede uma nova ou, com uma já em uso, segue com a guardada."""
    if sys.platform != "win32":
        print(_WINDOWS_ONLY, file=sys.stderr)
        return EXIT_FAILURE
    prepared = await _install_step(load)
    if prepared is None:
        return EXIT_FAILURE
    first = prepared[1]
    step = _with_digest(prepared[0])
    if step is None:
        return EXIT_FAILURE
    was_on = prelogon_state.prelogon_state() in {"on", "stopped"}
    print("O Windows vai pedir permissão de administrador para o controle na tela de bloqueio.")
    result = await _elevated(step, elevator or _default_elevator())
    if was_on and prelogon_state.prelogon_state() == "off":
        print(_PRELOGON_CLOSED)
    outcome = result.outcome
    if first and outcome == "failed" and result.exit_code is None:
        # Sem código de saída, a espera acabou antes do passo: a janela da trava, que vem depois de
        # o serviço subir, pode seguir aberta.
        outcome = "ok" if _service_state() == "running" else outcome
    if outcome == "ok":
        print("Pronto: o controle e a tela do PC passam a funcionar também na tela de bloqueio.")
        return EXIT_OK
    if outcome == "cancelled":
        print(_DECLINED)
        return EXIT_DECLINED
    if result.exit_code == elevated_inputs.EXIT_HELPER_LATE:
        print(_HELPER_LATE)
        return EXIT_OK
    if result.exit_code == elevated_inputs.EXIT_PRELOGON_FAILED:
        print(_PRELOGON_FAILED)
        return EXIT_OK
    if result.exit_code == elevated_inputs.EXIT_CHANGED:
        print(elevated_inputs.CHANGED_TEXT, file=sys.stderr)
        return EXIT_FAILURE
    print(f"A instalação não terminou. Veja {_install_log()}.", file=sys.stderr)
    return EXIT_FAILURE


async def uninstall(*, elevator: Elevator | None = None) -> int:
    if sys.platform != "win32":
        print(_WINDOWS_ONLY, file=sys.stderr)
        return EXIT_FAILURE
    script = protected_script(
        ("desktop",), UNINSTALL_SCRIPTS, f"{UPDATE_FIRST}, ou use o desinstalador do UniOver"
    )
    if script is None:
        return EXIT_FAILURE
    print("O Windows vai pedir permissão de administrador para tirar o serviço.")
    step = ElevatedStep(script, ("-Action", "uninstall"))
    result = await _elevated(step, elevator or _default_elevator(UNINSTALL_SCRIPTS, in_place=True))
    outcome = result.outcome
    if outcome == "ok":
        print("Serviço do desktop seguro removido.")
        return EXIT_OK
    if outcome == "cancelled":
        print(_DECLINED)
        return EXIT_DECLINED
    print(f"A remoção não terminou. Veja {_install_log()}.", file=sys.stderr)
    return EXIT_FAILURE


def _installed_app(service: str = "desktop", environ: Mapping[str, str] = os.environ) -> Path:
    root = environ.get("ProgramW6432") or environ.get("ProgramFiles") or r"C:\Program Files"
    return Path(root, "UniOver", service, "app")


class ProgramFileGuard:
    """Só os Administradores, o SYSTEM e o TrustedInstaller (dono de `%ProgramFiles%`) podem alterar
    o script ou trocar uma pasta acima. Um `%ProgramFiles%` falso no ambiente cai aqui."""

    def refusal(self, path: Path) -> str | None:
        from uniover_agent.adapters import presence_elevation as acl  # noqa: PLC0415

        trusted = frozenset({acl._SYSTEM, acl._ADMINS, acl._TRUSTED_INSTALLER})
        own = acl.PathRule(trusted, acl._WRITE_RIGHTS)
        return acl.path_refusal(path, (own, own, acl.PathRule(trusted, acl._SWAP_RIGHTS)))


def protected_script(
    services: Sequence[str], scripts: Sequence[str], remedy: str, guard: FileGuard | None = None
) -> Path | None:
    """`scripts[0]` na cópia que a instalação deixou em `%ProgramFiles%`, na primeira pasta de
    `services` em que só administradores alteram todos os `scripts`. Sem nenhuma, diz o motivo e o
    que fazer (`remedy`), e nada sobe com elevação: a pasta do agente nunca serve no lugar."""
    from uniover_agent.adapters.presence_elevation import scripts_refusal  # noqa: PLC0415

    check = (guard or ProgramFileGuard()).refusal
    reason = ""
    for service in services:
        script = _installed_app(service) / "tools" / scripts[0]
        try:
            refusal = scripts_refusal(script, scripts, check)
        except FileNotFoundError:
            continue
        except OSError as exc:
            refusal = f"não consegui ler as permissões do script ({type(exc).__name__})"
        if refusal is None:
            return script
        reason = reason or f"{refusal}; "
    print(f"Não pedi a permissão de administrador: {reason}{remedy}.", file=sys.stderr)
    return None


async def lock(  # noqa: PLR0911 - um retorno por desfecho
    state: Literal["on", "off"],
    *,
    elevator: Elevator | None = None,
    load: LoadCandidates = load_candidates,
    guard: FileGuard | None = None,
) -> int:
    """Liga (ou atualiza) ou desliga a trava, com um pedido de UAC. O código que a pessoa lê no
    celular só entra na janela elevada: este processo não o conhece, não o pede e não o passa."""
    if sys.platform != "win32":
        print(_WINDOWS_ONLY, file=sys.stderr)
        return EXIT_FAILURE
    script = protected_script(("desktop",), LOCK_SCRIPTS, UPDATE_FIRST, guard)
    if script is None:
        return EXIT_FAILURE
    arguments: tuple[str, ...] = ("-Lock", state)
    if state == "on":
        try:
            candidates = await load()
        except UnlockCandidatesError as exc:
            print(f"Nada mudou neste PC: {exc}.", file=sys.stderr)
            return EXIT_FAILURE
        if candidates is None:
            print("Este servidor não oferece a trava da tela de bloqueio.", file=sys.stderr)
            return EXIT_FAILURE
        arguments += ("-Device", candidates.device, "-Keys", ",".join(candidates.keys))
    print("O Windows vai pedir permissão de administrador para a trava da tela de bloqueio.")
    shell = elevator or _default_elevator(LOCK_SCRIPTS, in_place=True)
    result = await _elevated(ElevatedStep(script, arguments), shell)
    if result.outcome == "ok":
        _tell_tray(state)
        print(f"Trava da tela de bloqueio {'ligada' if state == 'on' else 'desligada'}.")
        return EXIT_OK
    if result.outcome == "cancelled":
        print(_DECLINED)
        return EXIT_DECLINED
    if result.exit_code == LOCK_GAVE_UP:
        print("Sem confirmação na janela. Nada mudou neste PC.")
        return EXIT_DECLINED
    if result.exit_code is None:
        print("Não vi o fim deste passo: a janela pode seguir aberta.", file=sys.stderr)
        return EXIT_FAILURE
    log = _install_log().with_name("desktop-unlock.log")
    print(f"A trava não mudou. Veja {log}.", file=sys.stderr)
    return EXIT_FAILURE


def status() -> int:
    texts = {
        "running": "no ar",
        "stopped": "parado",
        "starting": "iniciando",
        "stopping": "parando",
        "not_installed": "não instalado",
        "unknown": "estado desconhecido",
    }
    print(f"Serviço do desktop seguro: {texts[_service_state()]}.")
    print(prelogon_state.describe(prelogon_state.prelogon_state()))
    change = _helper_change()
    if change is not None:
        print(change.message)
    return EXIT_OK


def _helper_change() -> HelperChange | None:
    return helper_change(agent_source_dir(), _installed_app())


async def check_helper(runtime: Path) -> None:
    """Deixa em `HELPER_CHANGE_FILE` a diferença da cópia instalada, ou tira o arquivo."""
    path = runtime / HELPER_CHANGE_FILE
    change = await asyncio.to_thread(_helper_change)
    note = None if change is None else change.note
    known = await asyncio.to_thread(path.read_text, "ascii") if path.exists() else None
    if note == known:
        return
    if change is not None:
        _log.warning("%s", change.message)
    await asyncio.to_thread(_leave_change, path, note)


async def check_desktop(runtime: Path) -> None:
    await check_helper(runtime)
    await check_lock(runtime)


@contextlib.contextmanager
def lock_watch(
    runtime: Path, *, check: Callable[[Path], Awaitable[None]] = check_desktop
) -> Iterator[None]:
    """Confere o ajudante e a trava em segundo plano enquanto o agente serve."""
    stop = threading.Event()

    async def once() -> None:
        await check(runtime)

    def keep() -> None:
        try:
            settings = UnlockSettings()
        except ValueError as exc:  # a mensagem pode citar o arquivo de configuração
            _log.warning("trava sem conferência: configuração inválida (%s)", type(exc).__name__)
            return
        if not settings.secure_desktop_helper:
            return
        pause = settings.unlock_check_start_seconds
        while not stop.wait(pause):
            pause = settings.unlock_check_interval_seconds
            try:
                asyncio.run(once())
            except Exception as exc:  # a próxima conferência tenta de novo
                _log.warning("a conferência da trava falhou (%s)", type(exc).__name__)

    threading.Thread(target=keep, name="unlock-check", daemon=True).start()
    try:
        yield
    finally:
        stop.set()


def main(words: Sequence[str]) -> int:
    return asyncio.run(plan(prelogon=PRELOGON_SWITCH in words))


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
