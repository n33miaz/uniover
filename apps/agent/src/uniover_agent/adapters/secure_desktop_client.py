"""O lado do agente do usuário na ponte do desktop seguro (ADR 0036).

Só entra em ação quando o Windows recusa a entrada ou a captura porque o desktop de entrada não é o
do usuário. Sem o serviço (não instalado, parado, outra versão) tudo segue como antes: a recusa
volta para quem chamou e a tela mostra "bloqueado".

`UNIOVER_SECURE_DESKTOP_HELPER=0` (ou `secure_desktop_helper = false` na configuração, que o agente
repassa ao processo da tela) desliga o uso da ponte neste usuário.
"""

import asyncio
import logging
import os
import re
import threading
import time
from collections.abc import Callable, Sequence
from typing import Any, Final, Protocol

from uniover_agent.core.pc.secure_desktop import (
    ERROR_FAILED,
    ERROR_NO_DESKTOP,
    ERROR_PROTOCOL,
    ERROR_RATE,
    ERROR_UNLOCK_REQUIRED,
    ERROR_USER_DESKTOP,
    MAX_BODY_BYTES,
    PROTOCOL_VERSION,
    USER_DESKTOP,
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
from uniover_agent.core.pc.unlock_exchange import MAX_CODES, proof_code
from uniover_agent.ports.pc import CAUSE_SESSION_LOCKED, CAUSE_UNLOCK_REQUIRED

_log = logging.getLogger(__name__)

ENV_FLAG: Final = "UNIOVER_SECURE_DESKTOP_HELPER"
RETRY_SECONDS: Final = 5.0
STATE_CACHE_SECONDS: Final = 1.0
CONNECT_TIMEOUT_MS: Final = 500
# Uma conexão parada há mais que isto é trocada antes do próximo pedido: menos que o limite do
# ajudante (`IDLE_SECONDS`), mais que a vida de um código ou de uma liberação (120 s).
RENEW_SECONDS: Final = 240.0
TRANSIENT_ERRORS: Final = frozenset({ERROR_RATE, ERROR_FAILED, ERROR_NO_DESKTOP})
# Janela, em segundos, de recusas seguidas (a troca de desktop em andamento) tolerada antes de
# desistir; em tempo, não em contagem, porque o intervalo entre leituras varia.
STATE_PATIENCE_SECONDS: Final = 2.0
UNSETTLED_DESKTOP: Final = ""
# `challenge`, `unlock` e `state` dividem um limite do ajudante: esperas antes de tentar de novo.
UNLOCK_BACKOFF_SECONDS: Final = (0.2, 0.4, 0.8)
_KEY_ID: Final = re.compile(r"[0-9a-f]{16}")  # `keyIds` do contrato


class BrokerBusyError(RuntimeError):
    """O ajudante respondeu, mas recusou este pedido por ora (limite de taxa ou captura falha)."""


class BrokerUnlockRequiredError(RuntimeError):
    """O ajudante está de pé, mas a trava espera a confirmação do dono (ADR 0041)."""

    def __init__(self, sent: int = 0) -> None:
        super().__init__(ERROR_UNLOCK_REQUIRED)
        self.sent = sent


class BrokerUserDesktopError(RuntimeError):
    """O ajudante viu o desktop do usuário: o PC acabou de ser desbloqueado."""


def enabled(environ: dict[str, str] | None = None) -> bool:
    value = (environ if environ is not None else os.environ).get(ENV_FLAG, "1")
    return value.strip().lower() not in {"0", "false", "no", "off"}


class Channel(Protocol):
    def read_exact(self, size: int) -> bytes: ...

    def write(self, data: bytes) -> None: ...

    def close(self) -> None: ...


Opener = Callable[[], tuple[Channel, bytes]]


def _win32_opener(session: int | None = None, timeout_ms: int = CONNECT_TIMEOUT_MS) -> Opener:
    def open_channel() -> tuple[Channel, bytes]:
        from uniover_agent.adapters import secure_desktop_windows as win  # noqa: PLC0415

        current = win.own_session() if session is None else session
        secret = win.read_secret(current)
        return win.open_client(current, timeout_ms), secret

    return open_channel


class _Link:
    """Uma conexão preguiçosa com o ajudante: um pedido por vez. Falhou, fica `retry_seconds` sem
    tentar (o caminho sem serviço não paga uma tentativa de pipe por evento)."""

    def __init__(
        self,
        opener: Opener,
        retry_seconds: float,
        monotonic: Callable[[], float],
        pause: Callable[[float], None] = time.sleep,
        on_session: Callable[[], None] = lambda: None,
    ) -> None:
        self._opener = opener
        self._retry = retry_seconds
        self._monotonic = monotonic
        self._pause = pause
        self._lock = threading.Lock()
        self._channel: Channel | None = None
        self._blocked_until = 0.0
        self._used_at = 0.0  # a última resposta do ajudante nesta conexão
        self._warned = False
        # Chamado, sob a tranca, quando uma conexão abre ou cai.
        self._on_session = on_session
        # O código aberto que esta conexão pediu; cai com ela. Nunca vai para o registro.
        self._code: str | None = None
        # As chaves que o ajudante desta conexão carregou; caem com ela.
        self.key_ids: tuple[str, ...] = ()

    def _connect(self) -> Channel | None:
        """A conexão em uso, ou uma nova. Parada há `RENEW_SECONDS`, ela só sai depois que a nova
        respondeu ao `hello`: sem a nova (chave ilegível, ajudante sem vaga), segue a que há."""
        now = self._monotonic()
        current = self._channel
        if current is not None and now - self._used_at < RENEW_SECONDS:
            return current
        if now < self._blocked_until:
            return current
        channel = self._open()
        if channel is None:
            return current
        if current is not None:
            current.close()
        self._on_session()
        return channel

    def _open(self) -> Channel | None:
        """Abre e cumprimenta; só com a resposta a conexão nova toma o lugar da anterior."""
        try:
            channel, secret = self._opener()
        except Exception as exc:
            self._fail(f"sem ajudante do desktop seguro ({type(exc).__name__})")
            return None
        try:
            channel.write(encode_message(hello_message(secret)))
            reply, _body = read_message(channel.read_exact)
        except Exception as exc:
            channel.close()
            self._fail(f"ajudante do desktop seguro não respondeu ({type(exc).__name__})")
            return None
        if not reply.get("ok"):
            channel.close()
            self._fail(
                f"ajudante do desktop seguro recusou ({reply.get('error')}, versão "
                f"{reply.get('v', '?')}; esta {PROTOCOL_VERSION})"
            )
            return None
        self._channel = channel
        self._used_at = self._monotonic()
        self._warned = False
        self._code = None  # um código só vale na conexão que o pediu
        self.key_ids = _loaded_keys(reply)
        return channel

    def _fail(self, message: str) -> None:
        self._blocked_until = self._monotonic() + self._retry
        if not self._warned:
            _log.info(message)
            self._warned = True

    def _drop(self, retry: float | None = None) -> None:
        self._code = None
        self.key_ids = ()
        if self._channel is not None:
            self._channel.close()
            self._channel = None
        self._blocked_until = self._monotonic() + (self._retry if retry is None else retry)

    def close(self) -> None:
        with self._lock:
            self._drop()

    def greet(self) -> tuple[str, ...]:
        """Conecta, se preciso, e diz as chaves que o ajudante carregou."""
        with self._lock:
            self._connect()
            return self.key_ids

    def ask(self, message: dict[str, Any]) -> tuple[dict[str, Any], bytes] | None:
        with self._lock:
            return self._ask(message)

    def _ask(
        self, message: dict[str, Any], retry: float | None = None
    ) -> tuple[dict[str, Any], bytes] | None:
        """Sob a tranca. `retry`: a espera antes de reconectar se a conexão cair."""
        channel = self._connect()
        if channel is None:
            return None
        try:
            channel.write(encode_message(message))
            # Só a resposta de `capture` traz corpo (os pixels), dentro do teto do protocolo.
            reply, body = read_message(channel.read_exact, max_body=MAX_BODY_BYTES)
        except (EOFError, OSError, ProtocolError) as exc:
            _log.info("conexão com o ajudante caiu (%s)", type(exc).__name__)
            self._drop(retry)
            self._on_session()
            return None
        self._used_at = self._monotonic()
        if reply.get("error") == ERROR_USER_DESKTOP or reply.get("desktop") == USER_DESKTOP:
            self._code = None  # desbloqueado: o ajudante descartou os códigos
        return reply, body

    def challenge(self) -> str | None:
        """Um código novo desta conexão, no lugar do anterior: o ajudante descarta os abertos sem
        avisar (desbloqueio, aviso de sessão), então um guardado aqui pode já não valer. Um ajudante
        anterior à trava fecha a conexão: fica sem código, e a próxima entrada reconecta na hora."""
        for pause in UNLOCK_BACKOFF_SECONDS:
            with self._lock:
                self._code = None
                reused = self._channel is not None
                answer = self._ask(challenge_message(), retry=0)
                reply = answer[0] if answer is not None else {}
                if reply.get("ok"):
                    self._code = str(reply.get("nonce"))
                    return self._code
                if reply.get("error") == ERROR_PROTOCOL:
                    self._drop(0)
            # Um pipe que já estava aberto pode ser o de um ajudante que saiu: mais uma tentativa.
            if reply.get("error") != ERROR_RATE and not (answer is None and reused):
                return None
            self._pause(pause)
        return None

    def present(self, proof: str) -> bool:
        """Entrega a prova só se ela responde ao código aberto desta mesma conexão."""
        for pause in UNLOCK_BACKOFF_SECONDS:
            with self._lock:
                if self._code is None or proof_code(proof) != self._code:
                    return False
                answer = self._ask(unlock_message(bytes.fromhex(proof)), retry=0)
                if answer is None or answer[0].get("error") != ERROR_RATE:
                    self._code = None  # aceita ou recusada, este código não serve a outra aprovação
                    return answer is not None and bool(answer[0].get("ok"))
            self._pause(pause)
        return False


class BrokerClient:
    """O cliente do ajudante, compartilhado e thread-safe: a entrada e a tela podem chamar de
    threads diferentes. A captura tem conexão própria: ela ocupa a dela até o último pixel chegar,
    e o estado (lido no loop da tela) e a entrada não podem esperar por isso."""

    def __init__(
        self,
        opener: Opener | None = None,
        *,
        retry_seconds: float = RETRY_SECONDS,
        state_cache_seconds: float = STATE_CACHE_SECONDS,
        monotonic: Callable[[], float] = time.monotonic,
        pause: Callable[[float], None] = time.sleep,
    ) -> None:
        chosen = opener or _win32_opener()
        # A conexão da entrada abriu ou caiu: o ajudante pode ser outro (`UnlockSupport.refresh`).
        self.on_session: Callable[[], None] = lambda: None
        self._control = _Link(chosen, retry_seconds, monotonic, pause, self._session_changed)
        self._frames = _Link(chosen, retry_seconds, monotonic, pause)
        self._state_rate_until = 0.0
        self._state_cache = state_cache_seconds
        self._monotonic = monotonic
        self._state: tuple[float, str | None] | None = None
        # A primeira e a última recusa passageira da sequência em curso.
        self._state_misses: tuple[float, float] | None = None

    def _session_changed(self) -> None:
        self.on_session()  # lido na hora: quem monta o agente o liga depois

    def close(self) -> None:
        self._control.close()
        self._frames.close()

    @property
    def key_ids(self) -> tuple[str, ...]:
        """As chaves carregadas pelo ajudante da conexão da entrada; vazio sem conexão."""
        return self._control.key_ids

    def unlock_codes(self, *, frames: bool) -> list[str]:
        """Um código por conexão, pedido só quando a API pede a liberação. `frames`: também o da
        captura (o processo da tela)."""
        links = (self._control, self._frames) if frames else (self._control,)
        return [code for link in links if (code := link.challenge()) is not None]

    def unlock_present(self, proofs: Sequence[str]) -> list[bool]:
        """Cada prova na conexão que pediu o código dela; `False` se ela não existe mais."""
        return [self._control.present(proof) or self._frames.present(proof) for proof in proofs]

    def desktop(self) -> str | None:
        """O desktop de entrada visto pelo ajudante (`None`: sem ajudante; vazio: o ajudante
        respondeu, mas o desktop está trocando)."""
        now = self._monotonic()
        if self._state is not None and now - self._state[0] < self._state_cache:
            return self._state[1]
        if now < self._state_rate_until:
            return UNSETTLED_DESKTOP
        answer = self._control.ask({"op": "state"})
        # Recusa passageira (desktop trocando, limite de taxa, leitura falha): não vale como "sem
        # ajudante", que fecharia a tela no celular por um instante de folga.
        if answer and answer[0].get("error") in TRANSIENT_ERRORS:
            since, last = self._state_misses or (now, now)
            # Com o PC desbloqueado ninguém pergunta, e a sequência ficaria aberta até o bloqueio
            # seguinte: um intervalo maior que o de perguntas seguidas começa outra.
            if now - last > self._state_cache + STATE_PATIENCE_SECONDS:
                since = now
            self._state_misses = (since, now)
            if answer[0].get("error") == ERROR_RATE:
                self._state_rate_until = now + self._state_cache / 2
            if now - since < STATE_PATIENCE_SECONDS:
                return UNSETTLED_DESKTOP
        else:
            self._state_misses = None
        name = answer[0].get("desktop") if answer and answer[0].get("ok") else None
        value = name if isinstance(name, str) else None
        self._state = (now, value)
        return value

    def send(self, events: Sequence[InputEvent]) -> int | None:
        """Quantos eventos o ajudante enviou; `None` quando não há ajudante ou ele recusou.
        `BrokerUnlockRequiredError`: a trava espera a confirmação do dono."""
        total = 0
        for start in range(0, len(events), 256):
            answer = self._control.ask(input_message(events[start : start + 256]))
            if answer is not None and answer[0].get("error") == ERROR_UNLOCK_REQUIRED:
                raise BrokerUnlockRequiredError(total)
            if answer is None or not answer[0].get("ok"):
                return None if total == 0 else total
            sent = answer[0].get("sent")
            if not isinstance(sent, int):
                return None if total == 0 else total
            total += sent
            if sent != len(events[start : start + 256]):
                break
        return total

    def capture(self, bbox: tuple[int, int, int, int]) -> tuple[int, int, bytes] | None:
        answer = self._frames.ask(capture_message(bbox))
        if answer is None:
            return None
        if not answer[0].get("ok"):
            if answer[0].get("error") in TRANSIENT_ERRORS:
                raise BrokerBusyError(str(answer[0].get("error")))
            if answer[0].get("error") == ERROR_USER_DESKTOP:
                raise BrokerUserDesktopError
            if answer[0].get("error") == ERROR_UNLOCK_REQUIRED:
                raise BrokerUnlockRequiredError
            return None
        width, height = answer[0].get("w"), answer[0].get("h")
        if not isinstance(width, int) or not isinstance(height, int):
            return None
        if len(answer[1]) != width * height * 3:
            return None
        return width, height, answer[1]


_shared: BrokerClient | None = None
_shared_lock = threading.Lock()


def shared_client() -> BrokerClient | None:
    """O cliente do processo (um por processo), ou `None` se a ponte está desligada."""
    global _shared  # noqa: PLW0603 - um cliente por processo
    if not enabled():
        return None
    with _shared_lock:
        if _shared is None:
            _shared = BrokerClient()
        return _shared


class OwnConnection:
    """A conexão da entrada, no processo do agente, para a liberação (`UnlockSource`)."""

    def __init__(self, client: Callable[[], BrokerClient | None]) -> None:
        self._client = client

    async def unlock_codes(self) -> list[str]:
        client = self._client()
        return await asyncio.to_thread(client.unlock_codes, frames=False) if client else []

    async def unlock_present(self, proofs: Sequence[str]) -> list[bool]:
        client = self._client()
        return await asyncio.to_thread(client.unlock_present, proofs) if client else []


def _loaded_keys(reply: dict[str, Any]) -> tuple[str, ...]:
    """As chaves que o ajudante diz ter carregado; vazio sem trava, com trava que recusa tudo, num
    ajudante anterior a este campo ou fora do formato."""
    keys = reply.get("keyIds")
    if not isinstance(keys, list):
        return ()
    if not all(isinstance(key, str) and _KEY_ID.fullmatch(key) for key in keys):
        return ()
    return tuple(dict.fromkeys(keys))[:MAX_CODES]


def helper_supports_unlock(opener: Opener | None = None) -> bool:
    """O ajudante no ar carregou chaves que podem abrir a trava? Só o `hello` de uma conexão à
    parte: não abre nada nem gasta código, e vale com o PC bloqueado ou não."""
    link = _Link(opener or _win32_opener(), 0, time.monotonic)
    try:
        return bool(link.greet())
    finally:
        link.close()


def _in_background(job: Callable[[], None]) -> None:
    threading.Thread(target=job, name="unlock-probe", daemon=True).start()


class UnlockSupport:
    """Declarar `pc.unlock.v1`? Só com a resposta afirmativa do ajudante no ar. A pergunta corre em
    segundo plano; quando a resposta difere do que o último `hello` declarou, `on_change` avisa."""

    def __init__(
        self,
        probe: Callable[[], bool] = helper_supports_unlock,
        start: Callable[[Callable[[], None]], None] = _in_background,
    ) -> None:
        self._probe = probe
        self._start = start
        self._lock = threading.Lock()
        self._asked = False
        self._declared = False
        self._supported = False
        self._probing = False
        self._again = False
        # Chamado na thread da pergunta; quem monta o agente o leva ao laço dele.
        self.on_change: Callable[[], None] = lambda: None

    def __call__(self) -> bool:
        with self._lock:
            self._asked = True
            declared = self._declared = self._supported
        self._ask_soon()
        return declared

    def refresh(self) -> None:
        """A conexão com o ajudante ou com a API é outra: a resposta anterior pode não valer. Antes
        do primeiro `hello` que a pede (API que não a lista), o ajudante não é procurado."""
        if self._asked:
            self._ask_soon(again=True)

    def _ask_soon(self, *, again: bool = False) -> None:
        with self._lock:
            if self._probing:
                self._again |= again  # a pergunta em curso pode ser de antes da troca
                return
            self._probing = True
        self._start(self._ask)

    def _ask(self) -> None:
        while True:
            try:
                supported = self._probe()
            except Exception as exc:
                _log.info("ajudante sem resposta sobre a liberação (%s)", type(exc).__name__)
                supported = False
            with self._lock:
                if self._again:
                    self._again = False
                    continue
                self._supported, self._probing = supported, False
                changed = supported != self._declared
            if changed:
                self.on_change()
            return


def to_event(raw: Any) -> InputEvent:
    return InputEvent(raw.kind, raw.flags, raw.dx, raw.dy, raw.data, raw.vk, raw.scan)


def brokered_sender(
    primary: Callable[[Sequence[Any]], None], client: Callable[[], BrokerClient | None]
) -> Callable[[Sequence[Any]], None]:
    """Envia pelo próprio processo; se o Windows recusar porque o desktop de entrada é o seguro,
    entrega o que faltou ao ajudante. Sem ajudante, a recusa original volta intacta (o
    comportamento de antes, com a mesma causa e o mesmo `sent`)."""
    from uniover_agent.adapters.pc_windows import PartialSendError  # noqa: PLC0415

    def send(inputs: Sequence[Any]) -> None:
        try:
            primary(inputs)
            return
        except PartialSendError as exc:
            if exc.cause != CAUSE_SESSION_LOCKED:
                raise
            broker = client()
            rest = inputs[exc.sent :]
            try:
                sent = broker.send([to_event(raw) for raw in rest]) if broker else None
            except BrokerUnlockRequiredError as gated:
                raise PartialSendError(
                    exc.sent + gated.sent,
                    len(inputs),
                    CAUSE_UNLOCK_REQUIRED,
                    "a tela de bloqueio espera a confirmação do dono",
                ) from exc
            if sent is None:
                raise
            if sent != len(rest):
                raise PartialSendError(
                    exc.sent + sent,
                    len(inputs),
                    CAUSE_SESSION_LOCKED,
                    "o ajudante do desktop seguro aceitou só parte",
                ) from exc

    return send


def user_desktop_only(
    elevated_at: Callable[[int, int], bool], input_desktop: Callable[[], str | None]
) -> Callable[[int, int], bool]:
    """A medida de "janela de administrador sob o toque" só vale no desktop do usuário: na tela de
    bloqueio ela olharia janelas escondidas atrás dela e recusaria o toque à toa."""
    from uniover_agent.adapters.pc_windows import USER_DESKTOP  # noqa: PLC0415

    def check(x: int, y: int) -> bool:
        name = input_desktop()
        if name is None or name.lower() != USER_DESKTOP:
            return False
        return elevated_at(x, y)

    return check
