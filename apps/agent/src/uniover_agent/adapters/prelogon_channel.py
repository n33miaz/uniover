r"""Os dois lados com que a peça de rede do acesso antes do logon (ADR 0046) fala dentro de casa: a
API, pelo WebSocket próprio, e o ajudante da tela de entrada, pelo pipe local. E o arquivo dela.

`%ProgramData%\UniOver\prelogon\prelogon.json` traz tudo o que ela lê: `api_url`, `agent_id`,
`credential` (a credencial própria, cifrada com o DPAPI de máquina e em base64, como o token da
presença) e, se preciso, `extra_ranges` (as faixas de uma VPN roteada). Quem o escreve é o passo com
elevação. Ele só vale se apenas o SYSTEM e os Administradores podem alterá-lo e se, além deles, só
este serviço o lê; é lido de novo a cada tentativa, então uma credencial nova entra sozinha.
"""

import binascii
import json
import os
import re
import stat
import threading
import time
from base64 import b64decode
from collections.abc import AsyncIterator, Callable, Mapping, Sequence
from pathlib import Path
from typing import Any, Final, Protocol
from urllib.parse import urlsplit, urlunsplit

from uniover_agent.adapters.api_reach import ApiReach
from uniover_agent.adapters.presence_files import PresenceConfigError, parse_config, unseal
from uniover_agent.adapters.transport_ws import WebSocketTransport
from uniover_agent.core.net_status import NetworkPresence, OpenFailure
from uniover_agent.core.pc.lan import ExtraRanges, parse_extra_range
from uniover_agent.core.pc.prelogon import PRELOGON_SID, MonitorRow, SessionReading, signed_in
from uniover_agent.core.pc.secure_desktop import (
    ERROR_FAILED,
    ERROR_NO_DESKTOP,
    ERROR_RATE,
    ERROR_SIGNED_IN,
    MAX_BODY_BYTES,
    MAX_EVENTS,
    InputEvent,
    ProtocolError,
    capture_message,
    challenge_message,
    encode_message,
    hello_message,
    input_message,
    read_message,
    unlock_message,
)
from uniover_agent.core.prelogon_service import (
    ApiRefused,
    ClosedReason,
    HelperGone,
    PrelogonSettings,
    SendOutcome,
    SettingsUnavailable,
)
from uniover_agent.ports.file_guard import FileGuard
from uniover_agent.ports.transport import CredentialRejected, TransportError

SETTINGS_FILE: Final = "prelogon.json"
MAX_SETTINGS_BYTES: Final = 16 * 1024
MAX_EXTRA_RANGES: Final = 8
PIPE_TIMEOUT_MS: Final = 500
_CREDENTIAL: Final = re.compile(r"[A-Za-z0-9_-]{32,256}")
_CODE: Final = re.compile(r"[0-9a-f]{64}")
_KEY_ID: Final = re.compile(r"[0-9a-f]{16}")
_MAX_KEYS: Final = 4
# FILE_READ_DATA, GENERIC_READ e GENERIC_ALL.
_READ_RIGHTS: Final = 0x1 | 0x80000000 | 0x10000000
_ROW_FIELDS: Final = 6
# Quanto uma recusa passageira do ajudante é tolerada antes de dizer que a tela não responde.
PATIENCE_SECONDS: Final = 3.0
# Recusas do ajudante que passam sozinhas (limite por segundo, troca de desktop, captura falha).
_PASSING: Final = frozenset({ERROR_RATE, ERROR_FAILED, ERROR_NO_DESKTOP})


def default_data_dir() -> Path:
    base = os.environ.get("PROGRAMDATA") or r"C:\ProgramData"
    return Path(base) / "UniOver" / "prelogon"


# ---------------------------------------------------------------------------------------------
# O arquivo
# ---------------------------------------------------------------------------------------------


class SettingsGuard:
    """Implementa `FileGuard`: ninguém além do SYSTEM e dos Administradores altera o arquivo, e só
    eles e este serviço o leem."""

    def refusal(self, path: Path) -> str | None:
        from uniover_agent.adapters import presence_elevation as acl  # noqa: PLC0415
        from uniover_agent.adapters.file_guard_windows import AdminFileGuard  # noqa: PLC0415

        refusal = AdminFileGuard().refusal(path)
        if refusal is not None:
            return refusal
        owners = frozenset({acl._SYSTEM, acl._ADMINS, acl._TRUSTED_INSTALLER})
        readers = acl.PathRule(owners | {PRELOGON_SID}, _READ_RIGHTS)
        if acl.path_refusal(path, (readers, acl.PathRule(owners, 0))) is not None:
            return "outras contas podem lê-lo"
        return None


def load_settings(
    folder: Path,
    guard: FileGuard | None = None,
    decrypt: Callable[[bytes], str] = unseal,
) -> PrelogonSettings:
    """O arquivo inteiro, ou `SettingsUnavailable` com o motivo (nunca um valor dele)."""
    raw = _read_trusted(folder / SETTINGS_FILE, guard or SettingsGuard())
    try:
        data = json.loads(raw)
    except ValueError, RecursionError:
        raise SettingsUnavailable(f"{SETTINGS_FILE} fora do formato") from None
    if not isinstance(data, dict):
        raise SettingsUnavailable(f"{SETTINGS_FILE} fora do formato")
    try:  # o endereço e o PC: as mesmas regras do serviço de presença
        where = parse_config({key: data.get(key) for key in ("api_url", "agent_id")})
    except PresenceConfigError as exc:
        raise SettingsUnavailable(str(exc)) from None
    return PrelogonSettings(
        where.api_url,
        where.agent_id,
        _credential(data.get("credential"), decrypt),
        _ranges(data.get("extra_ranges", [])),
    )


def _credential(value: object, decrypt: Callable[[bytes], str]) -> str:
    try:
        text = decrypt(b64decode(value, validate=True)) if isinstance(value, str) else ""
    except OSError, ValueError, binascii.Error:
        text = ""
    if _CREDENTIAL.fullmatch(text) is None:
        raise SettingsUnavailable("falta uma credencial válida")
    return text


def _ranges(value: object) -> ExtraRanges:
    if not isinstance(value, list) or len(value) > MAX_EXTRA_RANGES:
        raise SettingsUnavailable("extra_ranges fora do formato")
    found = tuple(parse_extra_range(item) if isinstance(item, str) else None for item in value)
    ranges = tuple(item for item in found if item is not None)
    if len(ranges) != len(found):
        raise SettingsUnavailable("extra_ranges com uma faixa recusada")
    return ranges


def _read_trusted(path: Path, guard: FileGuard) -> bytes:
    """Conferido antes de abrir e de novo aberto: o que se lê é o arquivo que foi conferido."""
    try:
        if not stat.S_ISREG(os.lstat(path).st_mode):
            raise SettingsUnavailable(f"{SETTINGS_FILE} não é um arquivo comum")
        _require_trusted(path, guard)
        with path.open("rb") as file:
            if not os.path.samestat(os.fstat(file.fileno()), os.lstat(path)):
                raise SettingsUnavailable(f"{SETTINGS_FILE} trocado durante a leitura")
            _require_trusted(path, guard)
            raw = file.read(MAX_SETTINGS_BYTES + 1)
    except FileNotFoundError:
        raise SettingsUnavailable(f"falta o {SETTINGS_FILE}") from None
    except OSError as exc:
        raise SettingsUnavailable(f"{SETTINGS_FILE} ilegível ({type(exc).__name__})") from None
    if len(raw) > MAX_SETTINGS_BYTES:
        raise SettingsUnavailable(f"{SETTINGS_FILE} grande demais")
    return raw


def _require_trusted(path: Path, guard: FileGuard) -> None:
    refusal = guard.refusal(path)
    if refusal is not None:
        raise SettingsUnavailable(f"{SETTINGS_FILE} recusado: {refusal}")


# ---------------------------------------------------------------------------------------------
# A API
# ---------------------------------------------------------------------------------------------


def build_prelogon_url(api_url: str, agent_id: str) -> str:
    parts = urlsplit(api_url)
    scheme = "wss" if parts.scheme == "https" else "ws"
    path = f"{parts.path.rstrip('/')}/api/v1/devices/agents/{agent_id}/prelogon"
    return urlunsplit((scheme, parts.netloc, path, "", ""))


class _Answered(ApiReach):
    """Se a última abertura chegou à API: sem rede tenta-se logo de novo; recusado, espera-se."""

    def __init__(self) -> None:
        super().__init__()
        self.answered = False

    def opened(self) -> None:
        super().opened()
        self.answered = True

    def failed(self, failure: OpenFailure, presence: NetworkPresence) -> None:
        super().failed(failure, presence)
        self.answered = failure == "server"


class PrelogonTransport(WebSocketTransport):
    """O canal `/prelogon`, só com a credencial da peça de rede."""

    def __init__(self, settings: PrelogonSettings, *, open_timeout: float = 30.0) -> None:
        self._answer = _Answered()
        super().__init__(
            build_prelogon_url(settings.api_url, settings.agent_id),
            lambda: settings.credential,
            user_agent="uniover-prelogon",
            open_timeout=open_timeout,
            reach=self._answer,
        )

    async def connect(self) -> None:
        self._answer.answered = False
        try:
            await super().connect()
        except CredentialRejected:
            raise
        except TransportError as exc:
            if self._answer.answered:
                raise ApiRefused(str(exc)) from None
            raise

    async def send(self, message: dict[str, Any]) -> None:
        try:
            await super().send(message)
        except TransportError as exc:
            raise self._without_reason(exc) from None

    async def incoming(self) -> AsyncIterator[str | bytes]:
        try:
            async for raw in super().incoming():
                yield raw
        except TransportError as exc:
            raise self._without_reason(exc) from None

    def _without_reason(self, exc: TransportError) -> TransportError:
        """A mesma categoria, só com o código: o motivo é texto do servidor e iria para o log."""
        code = self.last_close_code
        return type(exc)("o canal caiu" if code is None else f"fechado com o código {code}")


# ---------------------------------------------------------------------------------------------
# O ajudante
# ---------------------------------------------------------------------------------------------


class Channel(Protocol):
    def read_exact(self, size: int) -> bytes: ...
    def write(self, data: bytes) -> None: ...
    def cancel(self) -> None: ...
    def close(self) -> None: ...


# A sessão do console, o canal aberto e o segredo da conexão.
Opener = Callable[[], tuple[int, Channel, bytes]]


def open_helper() -> tuple[int, Channel, bytes]:
    from uniover_agent.adapters import secure_desktop_windows as win  # noqa: PLC0415

    session = win.active_console_session()
    secret = win.read_secret(session)
    name = win.prelogon_pipe_name(session)
    return session, win.open_client(session, PIPE_TIMEOUT_MS, name), secret


class PipeLink:
    """Implementa `HelperLink`: um pedido por vez. Qualquer falha encerra a conexão, e com ela a
    liberação; nunca se reconecta por baixo."""

    def __init__(self, opener: Opener) -> None:
        self._lock = threading.Lock()
        self._closed = self._signed_in = False
        try:
            self.session, self._channel, secret = opener()
        except (OSError, ValueError) as exc:
            raise HelperGone from exc
        try:
            reply, _ = self._ask(hello_message(secret))
            keys = reply.get("keyIds")
            if (
                not isinstance(keys, list)
                or not 0 < len(keys) <= _MAX_KEYS
                or not all(isinstance(key, str) and _KEY_ID.fullmatch(key) for key in keys)
            ):
                raise HelperGone  # sem chaves fixadas nenhuma prova abriria
        except BaseException:
            self.close()
            raise
        self.key_ids: tuple[str, ...] = tuple(keys)

    def _ask(self, message: Mapping[str, Any], max_body: int = 0) -> tuple[dict[str, Any], bytes]:
        with self._lock:
            if self._closed:
                raise HelperGone
            try:
                self._channel.write(encode_message(message))
                reply, body = read_message(self._channel.read_exact, max_body=max_body)
            except EOFError, OSError, ProtocolError:
                # Sem a causa: ela pode carregar o pedido.
                raise HelperGone(signed_in=self._signed_in) from None
            self._signed_in = reply.get("error") == ERROR_SIGNED_IN  # e o ajudante desliga
        if reply.get("error") == ERROR_SIGNED_IN:
            raise HelperGone(signed_in=True)
        return reply, body

    def state(self) -> dict[str, Any]:
        return self._ask({"op": "state"})[0]

    def authorized(self) -> bool | None:
        reply = self.state()
        if reply.get("error") in _PASSING:
            return None
        return reply.get("authorized") is True

    def monitors(self) -> list[MonitorRow]:
        rows = self.state().get("monitors")
        if not isinstance(rows, list):
            return []
        return [
            (*map(int, row[:5]), bool(row[5]))  # type: ignore[misc]
            for row in rows
            if isinstance(row, list) and len(row) == _ROW_FIELDS
        ]

    def challenge(self) -> str | None:
        code = self._ask(challenge_message())[0].get("nonce")
        return code if isinstance(code, str) and _CODE.fullmatch(code) else None

    def present(self, proof: str) -> bool:
        return self._ask(unlock_message(bytes.fromhex(proof)))[0].get("ok") is True

    def send(self, events: Sequence[InputEvent]) -> SendOutcome:
        # Um número par por lote: apertar e soltar ficam juntos.
        for start in range(0, len(events), MAX_EVENTS):
            batch = events[start : start + MAX_EVENTS]
            reply = self._ask(input_message(batch))[0]
            if reply.get("ok") is not True:
                return "rate" if reply.get("error") in _PASSING else "refused"
            if reply.get("sent") != len(batch):
                return "failed"  # o ajudante já soltou o que a parte aceita apertou
        return "ok"

    def capture(self, area: tuple[int, int, int, int]) -> tuple[int, int, bytes] | None:
        reply, pixels = self._ask(capture_message(area), MAX_BODY_BYTES)
        if reply.get("ok") is not True:
            if reply.get("error") in _PASSING:
                return None
            raise HelperGone
        width, height = reply.get("w"), reply.get("h")
        if not isinstance(width, int) or not isinstance(height, int):
            raise HelperGone
        if len(pixels) != width * height * 3:
            raise HelperGone
        return width, height, pixels

    def close(self) -> None:
        """De qualquer thread: um pedido em curso termina antes de o canal fechar."""
        while not self._lock.acquire(timeout=0.05):
            self._channel.cancel()
        try:
            if not self._closed:
                self._closed = True
                self._channel.close()
        finally:
            self._lock.release()


class HelperClient:
    """Implementa `SignInHelper`. O ajudante é a autoridade sobre estar aberto; só sem ele se olha o
    Windows, para dizer à API por quê."""

    def __init__(
        self,
        opener: Opener = open_helper,
        sessions: Callable[[], list[SessionReading] | None] | None = None,
        on_ready: Callable[[], None] = lambda: None,
        monotonic: Callable[[], float] = time.monotonic,
        lock_missing: Callable[[], bool] = lambda: False,
    ) -> None:
        self._opener = opener
        self._lock_missing = lock_missing
        self._sessions = sessions or _read_sessions
        self._on_ready = on_ready
        self._monotonic = monotonic
        self._watch: PipeLink | None = None
        self._ready_at: float | None = None
        self._lock = threading.Lock()  # a vigia e uma oferta podem olhar ao mesmo tempo

    def look(self) -> ClosedReason | None:
        with self._lock:
            return self._look()

    def _look(self) -> ClosedReason | None:
        try:
            if self._watch is None:
                self._watch = PipeLink(self._opener)
            state = self._watch.state()
        except HelperGone as exc:
            self.close()
            self._ready_at = None
            return "signed_in" if exc.signed_in else self._why()
        now = self._monotonic()
        if state.get("ok") is True:  # o ajudante só responde assim na tela de entrada
            self._ready_at = now
            self._on_ready()
            return None
        if state.get("error") in _PASSING and self._ready_at is not None:
            # Uma troca de desktop não derruba o celular; agir ainda depende do ajudante.
            if now - self._ready_at < PATIENCE_SECONDS:
                return None
        return "unavailable"

    def _why(self) -> ClosedReason:
        if self._lock_missing():
            return "lock_invalid"
        try:
            someone = signed_in(self._sessions())
        except OSError:
            someone = None
        if someone is None:
            return "unknown"
        return "signed_in" if someone else "unavailable"

    def open(self) -> PipeLink:
        return PipeLink(self._opener)

    def close(self) -> None:
        watch, self._watch = self._watch, None
        if watch is not None:
            watch.close()


def _read_sessions() -> list[SessionReading] | None:
    from uniover_agent.adapters import secure_desktop_windows as win  # noqa: PLC0415

    return win.read_sessions()
