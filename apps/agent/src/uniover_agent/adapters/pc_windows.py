"""Controle do PC no Windows: `SendInput`, bloqueio, suspensão, desligamento e abrir programas.

Só o Windows tem estas chamadas. Em outro sistema as classes existem (para a configuração e os
testes montarem o agente) e recusam com `PcUnsupported`. Os eventos já chegam prontos de
`pc_inputs.py`.
"""

import logging
import math
import ntpath
import os
import subprocess
import sys
import threading
import time
import uuid
from collections.abc import Callable, Sequence
from functools import partial
from typing import Any, Final, NoReturn, Protocol

from uniover_agent.adapters import pc_inputs
from uniover_agent.adapters.pc_input_guard import GUARD, InputGuard
from uniover_agent.adapters.pc_input_refusal import (
    INTEGRITY_HIGH,
    INTEGRITY_LOW,
    INTEGRITY_MEDIUM,
    INTEGRITY_SYSTEM,
    USER_DESKTOP,
    PartialSendError,
    classify_refusal,
    integrity_name,
)
from uniover_agent.adapters.pc_inputs import RawInput
from uniover_agent.adapters.process import run_hidden
from uniover_agent.core.pc.absolute import AbsoluteTarget, LayoutChanged, MonitorArea, locate
from uniover_agent.core.pc.lid import (
    LidAction,
    LidState,
    apply_lid_action,
    lid_query,
    parse_lid_state,
)
from uniover_agent.ports.pc import (
    CAUSE_ELEVATED_WINDOW,
    CAUSE_UNKNOWN,
    MAX_SCHEDULE_SECONDS,
    PcInputRefused,
    PcUnsupported,
    PowerCountdownMarker,
    PowerNotice,
)

__all__ = [
    "DEAD_MAN_SECONDS",
    "INTEGRITY_HIGH",
    "INTEGRITY_LOW",
    "INTEGRITY_MEDIUM",
    "INTEGRITY_SYSTEM",
    "PER_MONITOR_AWARE_V2",
    "RELEASE_RETRY_SECONDS",
    "USER_DESKTOP",
    "KeyProbe",
    "OutcomeReport",
    "PartialSendError",
    "PowerCountdown",
    "Sender",
    "TimerStarter",
    "WindowsPcForeground",
    "WindowsPcInput",
    "WindowsPcLauncher",
    "WindowsPcLid",
    "WindowsPcPower",
    "classify_refusal",
    "hiber_file_present",
    "integrity_name",
    "lid_present",
    "process_countdown",
    "read_mouse_settings",
    "read_physical_layout",
]

_log = logging.getLogger(__name__)

Sender = Callable[[Sequence[RawInput]], None]

# Sem nenhuma mensagem `pc.*` por este tempo, o que ainda está apertado é solto sozinho: o app
# fechou, a rede caiu ou o telefone dormiu no meio de um arrasto, e o botão não pode ficar preso no
# PC (o mesmo vale para um modificador segurado, como o Alt do Alt+Tab). Um arrasto com o dedo
# quieto por 30 s sem nenhuma chamada ao adaptador é solto. Contam como tráfego as chamadas ao
# adaptador que o Windows aceita (mover, rolar, clicar, tecla, texto, mídia), inclusive o
# movimento vazio (dx = dy = 0) que o app manda a cada 10 s enquanto segura um arrasto. Não
# contam as mensagens que o agente descarta por idade, nem energia e abrir programa, que não
# passam por aqui.
DEAD_MAN_SECONDS: Final = 30.0
RELEASE_RETRY_SECONDS: Final = 0.1
# `SystemParametersInfoW`: só as ações de leitura dos ajustes do mouse.
_SPI_GETMOUSE: Final = 0x0003
_SPI_GETMOUSESPEED: Final = 0x0070
_MAX_MOUSE_SPEED: Final = 20


# `DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2`: com ele a thread lê os retângulos em pixels físicos
# de cada monitor, como a tela ao vivo (que liga o mesmo modo no processo dela) os anuncia.
PER_MONITOR_AWARE_V2: Final = -4


class _MonitorLike(Protocol):
    @property
    def id(self) -> int: ...
    @property
    def left(self) -> int: ...
    @property
    def top(self) -> int: ...
    @property
    def width(self) -> int: ...
    @property
    def height(self) -> int: ...


def read_physical_layout(
    set_context: Callable[[int], int], enumerate_monitors: Callable[[], Sequence[_MonitorLike]]
) -> list[MonitorArea]:
    """Os monitores em pixels físicos: a enumeração roda com a thread no modo de DPI por monitor
    (o processo do agente não liga modo nenhum, e sem isso um monitor a 125 % ou 150 % viria em
    pixels lógicos) e o modo anterior volta no fim. A ordem e os números são os da tela ao vivo."""
    previous = set_context(PER_MONITOR_AWARE_V2)
    try:
        return [
            MonitorArea(item.id, item.left, item.top, item.width, item.height)
            for item in enumerate_monitors()
        ]
    finally:
        if previous:
            set_context(previous)


class _Cancelable(Protocol):
    def cancel(self) -> None: ...


TimerStarter = Callable[[float, Callable[[], None]], _Cancelable]


def _start_timer(delay: float, callback: Callable[[], None]) -> _Cancelable:
    timer = threading.Timer(delay, callback)
    timer.daemon = True  # um temporizador pendente não pode segurar o encerramento do agente
    timer.start()
    return timer


KeyProbe = Callable[[int], bool]
_UNSUPPORTED = "o controle do PC só existe no Windows"


def _refuse_unsupported(*_args: object) -> NoReturn:
    raise PcUnsupported(_UNSUPPORTED)


if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes

    from uniover_agent.adapters.pc_window_probes import (
        ERROR_ACCESS_DENIED,
        PROCESS_QUERY_LIMITED_INFORMATION,
        foreground_integrity,
        input_desktop_name,
        process_integrity,
    )

    # Os nomes que os outros módulos e os testes usam continuam aqui.
    _ERROR_ACCESS_DENIED = ERROR_ACCESS_DENIED
    _PROCESS_QUERY_LIMITED_INFORMATION = PROCESS_QUERY_LIMITED_INFORMATION
    _foreground_integrity = foreground_integrity
    _input_desktop_name = input_desktop_name
    _process_integrity = process_integrity

    class _MouseInput(ctypes.Structure):
        _fields_ = (
            ("dx", wintypes.LONG),
            ("dy", wintypes.LONG),
            ("mouseData", wintypes.DWORD),
            ("dwFlags", wintypes.DWORD),
            ("time", wintypes.DWORD),
            ("dwExtraInfo", ctypes.c_size_t),
        )

    class _KeyboardInput(ctypes.Structure):
        _fields_ = (
            ("wVk", wintypes.WORD),
            ("wScan", wintypes.WORD),
            ("dwFlags", wintypes.DWORD),
            ("time", wintypes.DWORD),
            ("dwExtraInfo", ctypes.c_size_t),
        )

    class _InputUnion(ctypes.Union):
        # `mi` define o tamanho da união (é a maior): sem ela o `sizeof(INPUT)` sai errado.
        _fields_ = (("mi", _MouseInput), ("ki", _KeyboardInput))

    class _Input(ctypes.Structure):
        _fields_ = (("type", wintypes.DWORD), ("union", _InputUnion))

    _INPUT_MOUSE = 0
    _INPUT_KEYBOARD = 1

    def to_native(raw: RawInput) -> _Input:
        """Um evento no formato do Windows (separado do envio, para ser conferido sem enviar)."""
        if raw.kind == "mouse":
            mouse = _MouseInput(raw.dx, raw.dy, raw.data & 0xFFFFFFFF, raw.flags, 0, 0)
            return _Input(_INPUT_MOUSE, _InputUnion(mi=mouse))
        keyboard = _KeyboardInput(raw.vk, raw.scan, raw.flags, 0, 0)
        return _Input(_INPUT_KEYBOARD, _InputUnion(ki=keyboard))

    def native_size() -> int:
        return ctypes.sizeof(_Input)

    # `use_last_error`: o código de erro do Windows é guardado por thread, logo depois da chamada,
    # e lido por `get_last_error` na MESMA thread (a da faixa do PC).
    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _user32.SendInput.argtypes = (wintypes.UINT, ctypes.c_void_p, ctypes.c_int)
    _user32.SendInput.restype = wintypes.UINT
    _user32.GetForegroundWindow.restype = wintypes.HWND
    _user32.GetWindowThreadProcessId.argtypes = (wintypes.HWND, ctypes.POINTER(wintypes.DWORD))
    _kernel32.GetCurrentProcess.restype = wintypes.HANDLE
    _kernel32.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    _kernel32.OpenProcess.restype = wintypes.HANDLE
    _kernel32.CloseHandle.argtypes = (wintypes.HANDLE,)

    _kernel32.QueryFullProcessImageNameW.argtypes = (
        wintypes.HANDLE,
        wintypes.DWORD,
        wintypes.LPWSTR,
        ctypes.POINTER(wintypes.DWORD),
    )

    def _foreground_image() -> str | None:
        """Caminho do executável da janela em primeiro plano (nunca o título dela); `None` se não
        há janela ou o processo não abre (uma janela de administrador)."""
        window = _user32.GetForegroundWindow()
        if not window:
            return None
        pid = wintypes.DWORD(0)
        _user32.GetWindowThreadProcessId(window, ctypes.byref(pid))
        if not pid.value:
            return None
        process = _kernel32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, False, pid.value)
        if not process:
            return None
        try:
            buffer = ctypes.create_unicode_buffer(1024)
            length = wintypes.DWORD(len(buffer))
            if not _kernel32.QueryFullProcessImageNameW(process, 0, buffer, ctypes.byref(length)):
                return None
            return buffer.value or None
        finally:
            _kernel32.CloseHandle(process)

    def diagnose_refusal(last_error: int) -> tuple[str, str]:
        """Depois de um `SendInput` recusado: a causa (código estável) e os fatos medidos.

        Só roda depois da recusa (o caminho feliz não paga nada) e só olha o desktop de entrada e
        a integridade da janela em primeiro plano: nada de título, nome de programa nem endereço.
        """
        desktop = _input_desktop_name()
        foreground = _foreground_integrity()
        own = _process_integrity(_kernel32.GetCurrentProcess())
        cause = classify_refusal(desktop, foreground, own)
        shown = "inacessível" if desktop is None else (desktop or "?")
        detail = (
            f"erro do Windows {last_error}; desktop de entrada {shown}; primeiro plano "
            f"{integrity_name(foreground)}; este processo {integrity_name(own)}"
        )
        return cause, detail

    _user32.SetThreadDpiAwarenessContext.argtypes = (ctypes.c_void_p,)
    _user32.SetThreadDpiAwarenessContext.restype = ctypes.c_void_p
    _user32.WindowFromPoint.argtypes = (wintypes.POINT,)
    _user32.WindowFromPoint.restype = wintypes.HWND
    _user32.GetAncestor.argtypes = (wintypes.HWND, wintypes.UINT)
    _user32.GetAncestor.restype = wintypes.HWND
    _GA_ROOT = 2

    def _set_thread_dpi_context(context: int) -> int:
        return int(_user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(context)) or 0)

    def _read_layout() -> list[MonitorArea]:
        # A mesma enumeração da tela ao vivo (os números de `s.mon`), lida aqui na hora do envio.
        from uniover_agent.adapters.pc_screen_monitors import list_monitors  # noqa: PLC0415

        return read_physical_layout(_set_thread_dpi_context, list_monitors)

    def _elevated_at(x: int, y: int) -> bool:
        """A janela sob o pixel físico `(x, y)` é de um processo com integridade acima da deste (o
        Windows descarta o clique nela de propósito, UIPI). Nunca lê o título nem o programa."""
        previous = _set_thread_dpi_context(PER_MONITOR_AWARE_V2)
        try:
            window = _user32.WindowFromPoint(wintypes.POINT(x, y))
            root = _user32.GetAncestor(window, _GA_ROOT) if window else None
        finally:
            if previous:
                _set_thread_dpi_context(previous)
        if not root:
            return False
        pid = wintypes.DWORD(0)
        _user32.GetWindowThreadProcessId(root, ctypes.byref(pid))
        if not pid.value:
            return False
        process = _kernel32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, False, pid.value)
        if not process:
            target = INTEGRITY_HIGH if ctypes.get_last_error() == _ERROR_ACCESS_DENIED else None
        else:
            try:
                target = _process_integrity(process)
            finally:
                _kernel32.CloseHandle(process)
        own = _process_integrity(_kernel32.GetCurrentProcess())
        return target is not None and own is not None and target > own

    def _send_input(inputs: Sequence[RawInput]) -> None:
        if not inputs:
            return
        array = (_Input * len(inputs))(*(to_native(raw) for raw in inputs))
        sent = _user32.SendInput(len(inputs), array, ctypes.sizeof(_Input))
        if sent != len(inputs):
            # O Windows recusa na tela de bloqueio (desktop seguro) e quando outra janela com mais
            # privilégio (UAC) tem o foco. O erro é lido já, na mesma thread; o resto é medido só
            # agora (o envio que dá certo não paga).
            last_error = ctypes.get_last_error()
            try:
                cause, detail = diagnose_refusal(last_error)
            except Exception as exc:
                cause, detail = CAUSE_UNKNOWN, f"erro do Windows {last_error}; sem medida ({exc})"
            raise PartialSendError(sent, len(inputs), cause, detail)

    def _key_is_down(vk: int) -> bool:
        # O estado "de agora" do teclado e do mouse, inclusive do que outro processo apertou por
        # `SendInput`. O Windows responde sobre o botão físico: com os botões trocados, o esquerdo
        # lógico é o direito físico.
        user32 = ctypes.windll.user32
        if vk in (0x01, 0x02) and user32.GetSystemMetrics(23):  # SM_SWAPBUTTON
            vk = 3 - vk
        return bool(user32.GetAsyncKeyState(vk) & 0x8000)

    def _lock_workstation() -> bool:
        return bool(ctypes.windll.user32.LockWorkStation())

    def _suspend() -> bool:
        # Suspender (não hibernar), sem forçar: um app que recusa o aviso segura a suspensão.
        return bool(ctypes.windll.powrprof.SetSuspendState(False, False, False))

    def _power_capabilities() -> bytes:
        # Só leitura (`GetPwrCapabilities`): preenche uma estrutura e nada mais.
        buffer = ctypes.create_string_buffer(256)
        return buffer.raw if ctypes.windll.powrprof.GetPwrCapabilities(buffer) else b""

    def _hibernation_enabled() -> bool:
        return hiber_file_present(_power_capabilities())

    def _monitor_off() -> bool:
        # `PostMessage` e não `SendMessage` para todas as janelas: um programa travado não segura o
        # agente. 2 é "desligar".
        return bool(ctypes.windll.user32.PostMessageW(0xFFFF, 0x0112, 0xF170, 2))

    def _mouse_parameters() -> tuple[int, int]:
        # Só leitura (`SystemParametersInfoW` com as ações GET; nenhuma ação SET existe aqui): a
        # aceleração (o terceiro dos três inteiros de `SPI_GETMOUSE`) e a velocidade (1 a 20).
        params = (ctypes.c_int * 3)()
        if not _user32.SystemParametersInfoW(_SPI_GETMOUSE, 0, params, 0):
            raise OSError(ctypes.get_last_error(), "SPI_GETMOUSE falhou")
        speed = ctypes.c_int()
        if not _user32.SystemParametersInfoW(_SPI_GETMOUSESPEED, 0, ctypes.byref(speed), 0):
            raise OSError(ctypes.get_last_error(), "SPI_GETMOUSESPEED falhou")
        return params[2], speed.value

else:
    from uniover_agent.adapters.pc_window_probes import input_desktop_name

    _input_desktop_name = input_desktop_name

    def _read_layout() -> list[MonitorArea]:
        raise PcUnsupported(_UNSUPPORTED)

    def _elevated_at(x: int, y: int) -> bool:
        return False

    def _foreground_image() -> str | None:
        return None

    def _send_input(inputs: Sequence[RawInput]) -> None:
        raise PcUnsupported(_UNSUPPORTED)

    def _key_is_down(vk: int) -> bool:
        return False

    def _lock_workstation() -> bool:
        raise PcUnsupported(_UNSUPPORTED)

    def _suspend() -> bool:
        raise PcUnsupported(_UNSUPPORTED)

    def _power_capabilities() -> bytes:
        raise PcUnsupported(_UNSUPPORTED)

    def _hibernation_enabled() -> bool:
        raise PcUnsupported(_UNSUPPORTED)

    def _monitor_off() -> bool:
        raise PcUnsupported(_UNSUPPORTED)

    def _mouse_parameters() -> tuple[int, int]:
        raise PcUnsupported(_UNSUPPORTED)


def read_mouse_settings(
    read: Callable[[], tuple[int, int]] | None = None,
) -> dict[str, Any] | None:
    """Os ajustes do mouse do Windows, como o `hello` os leva (`pcMouse`): `acceleration` (o
    "aprimorar a precisão do ponteiro") e `speed` (1 a 20). Só lê; sem resposta do Windows (ou fora
    dele) devolve `None` e o `hello` segue sem eles."""
    try:
        acceleration, speed = (read or _mouse_parameters)()
    except Exception as exc:
        _log.debug("ajustes do mouse do Windows não lidos: %s", exc)
        return None
    if not 1 <= speed <= _MAX_MOUSE_SPEED:
        return None
    return {"acceleration": acceleration != 0, "speed": speed}


# Posição de `HiberFilePresent` em `SYSTEM_POWER_CAPABILITIES` (depois de oito BOOLEAN de um byte).
_HIBER_FILE_PRESENT = 8


def hiber_file_present(capabilities: bytes) -> bool:
    """O arquivo de hibernação existe (a hibernação está ligada), pela `SYSTEM_POWER_CAPABILITIES`
    que o Windows preencheu. Estrutura curta demais conta como desligada."""
    return len(capabilities) > _HIBER_FILE_PRESENT and bool(capabilities[_HIBER_FILE_PRESENT])


class WindowsPcInput:
    """Mouse e teclado do PC. `send` é trocável: os testes registram, em vez de enviar.

    Guarda quais botões do mouse e quais teclas (um modificador segurado por `DOWN`) estão
    apertados, para poder soltá-los: por `release_all`, depois de um lote que o Windows aceitou só
    em parte, e sozinho quando passam `dead_man_seconds` sem nenhuma chamada a este adaptador (um
    arrasto parado, sem nem o movimento vazio que o app manda para mantê-lo vivo, é solto). Num
    lote parcial também solta as teclas que entraram apertadas (um modificador não pode ficar
    preso). O relógio e o temporizador também são trocáveis. Os comandos chegam pelo laço do
    agente e o temporizador roda em outra thread, daí a trava.
    """

    def __init__(  # noqa: PLR0913 - o envio, o relógio e as leituras do sistema são trocáveis
        self,
        send: Sender | None = None,
        *,
        monotonic: Callable[[], float] = time.monotonic,
        dead_man_seconds: float = DEAD_MAN_SECONDS,
        start_timer: TimerStarter = _start_timer,
        key_probe: KeyProbe | None = None,
        layout: Callable[[], Sequence[MonitorArea]] | None = None,
        elevated_at: Callable[[int, int], bool] | None = None,
        guard: InputGuard = GUARD,
    ) -> None:
        self._guard = guard
        self._send = send or (_send_input if sys.platform == "win32" else _refuse_unsupported)
        self._layout = layout or _read_layout
        self._elevated_at = elevated_at or _elevated_at
        self._key_probe = key_probe or _key_is_down
        self._monotonic = monotonic
        self._dead_man = dead_man_seconds
        self._start_timer = start_timer
        self._lock = threading.RLock()
        self._held: frozenset[str] = frozenset()
        # Teclas apertadas de propósito (`DOWN` sem `UP`): tecla -> evento que a solta, na ordem em
        # que foram apertadas.
        self._held_keys: dict[tuple[int, int, int], RawInput] = {}
        # Soltura de teclas que um lote parcial deixou apertadas e ainda não foi aceita.
        self._stuck: tuple[RawInput, ...] = ()
        self._last_activity = monotonic()
        self._timer: _Cancelable | None = None
        self._retry_timer = False
        # Cada armação ganha um número: um disparo atrasado de um temporizador já trocado se ignora.
        self._generation = 0

    def move(self, dx: int, dy: int) -> None:
        if dx == 0 and dy == 0:
            # Movimento vazio: só prova que o app está vivo (mantém um arrasto), sem evento algum.
            # Também tenta soltar uma tecla pendente, como o início de qualquer envio.
            with self._lock:
                self._last_activity = self._monotonic()
                self._retry_stuck()
                self._sync_timer()
            return
        self._dispatch(pc_inputs.move_inputs(dx, dy))

    def scroll(self, horizontal: int, vertical: int) -> None:
        self._dispatch(pc_inputs.scroll_inputs(horizontal, vertical))

    def zoom(self, steps: int) -> None:
        """Ctrl apertado, a roda e Ctrl solto num lote só (se o Windows aceitar só parte, o que
        ficou apertado é solto como em qualquer lote). Com o Ctrl já segurado por um `DOWN`, ele
        fica como está."""
        with self._lock:
            held = frozenset(identity[0] for identity in self._held_keys)
            self._dispatch(pc_inputs.zoom_inputs(steps, held))

    def click(self, button: str, action: str, modifiers: Sequence[str] = ()) -> None:
        with self._lock:
            # O que já está segurado (o Alt do Alt+Tab) não é apertado nem solto por este clique.
            held = frozenset(identity[0] for identity in self._held_keys)
            self._dispatch(pc_inputs.click_inputs(button, action, modifiers, held))

    def move_to(self, target: AbsoluteTarget) -> None:
        """O ponteiro no ponto pedido da tela (o arrasto depois de um `tap` com `DOWN`). Conta como
        tráfego para a soltura automática, como o movimento relativo."""
        with self._lock:
            _point, (nx, ny) = locate(self._layout(), target)
            self._dispatch(pc_inputs.abs_move_inputs(nx, ny))

    def tap(
        self, target: AbsoluteTarget, button: str, action: str, modifiers: Sequence[str] = ()
    ) -> None:
        """O ponteiro no ponto e o clique ali, num lote só (a soltura de um lote parcial e a
        automática valem como no `click`). O `UP` sempre solta: com o arranjo mudado (ou ilegível)
        ele sai sem mover, e a janela de administrador não o barra. Para os outros, uma janela de
        administrador sob o ponto recusa o toque antes de enviar (o Windows descartaria o clique
        sem dizer nada)."""
        with self._lock:
            held = frozenset(identity[0] for identity in self._held_keys)
            clicks = pc_inputs.click_inputs(button, action, modifiers, held)
            try:
                point, (nx, ny) = locate(self._layout(), target)
            except LayoutChanged, OSError:
                if action != "UP":
                    raise
                self._dispatch(clicks)
                return
            if action != "UP" and self._point_elevated(*point):
                raise PcInputRefused(
                    "janela de administrador no ponto tocado",
                    CAUSE_ELEVATED_WINDOW,
                    "janela sob o ponto com integridade acima deste processo",
                )
            self._dispatch([*pc_inputs.abs_move_inputs(nx, ny), *clicks])

    def _point_elevated(self, x: int, y: int) -> bool:
        try:
            return self._elevated_at(x, y)
        except Exception as exc:
            # Medir é só para dizer a causa: sem a medida o toque segue (o Windows decide).
            _log.debug("integridade da janela sob o toque não medida: %s", exc)
            return False

    def key(
        self, key: str, modifiers: Sequence[str], *, repeat: int = 1, action: str = "PRESS"
    ) -> None:
        with self._lock:
            # O que já está segurado (o Alt do Alt+Tab) não é apertado nem solto por esta tecla.
            # Se a pessoa soltou o Alt no teclado físico do PC, o agente ainda o dá por segurado e
            # o próximo atalho sai sem ele, até o `UP` do app (ou a soltura automática) limpar o
            # estado; nada fica preso.
            held = frozenset(identity[0] for identity in self._held_keys)
            self._dispatch(pc_inputs.key_inputs(key, modifiers, repeat, action, held))

    def type_text(self, text: str) -> None:
        self._dispatch_text(pc_inputs.text_inputs(text))

    def edit_text(self, erase: int, text: str, key: str | None = None) -> None:
        """Apaga, digita e aperta a tecla final na mesma ordem."""
        self._dispatch_text(pc_inputs.edit_inputs(erase, text, key))

    def _dispatch_text(self, inputs: Sequence[RawInput]) -> None:
        # Limita a quantidade entregue ao Windows de uma vez. Cada par de apertar e soltar
        # fica no mesmo lote, inclusive as duas unidades UTF-16 de um caractere suplementar.
        limit = 256
        low_surrogates = range(0xDC00, 0xE000)
        with self._lock:
            start = 0
            while start < len(inputs):
                end = min(start + limit, len(inputs))
                if end < len(inputs):
                    following = inputs[end]
                    if following.flags & pc_inputs.KEY_UNICODE and following.scan in low_surrogates:
                        end -= 2
                self._dispatch(inputs[start:end])
                start = end

    def media(self, action: str, steps: int) -> None:
        self._dispatch(pc_inputs.media_inputs(action, steps))

    def release_all(self) -> None:
        with self._lock:
            if not self._holding():
                return
            _log.warning("soltando à força o que ficou apertado no mouse e no teclado")
            self._release(self._held, self._pending_key_ups())
            self._sync_timer()

    def release_orphans(self) -> None:
        """Solta os modificadores e os botões do mouse que o Windows dá por apertados e que este
        processo não apertou (os de uma execução anterior do agente, que saiu segurando uma tecla).

        Só manda o que está apertado de verdade: um evento de soltura sem a tecla apertada ativaria
        o menu da janela (Alt) ou o menu de contexto (botão direito). Nunca levanta erro."""
        try:
            with self._lock:
                keys = {vk for vk, _ in pc_inputs.ORPHAN_MODIFIER_KEYS if self._key_probe(vk)}
                buttons = [
                    name for name, vk in pc_inputs.BUTTON_PROBE_KEYS.items() if self._key_probe(vk)
                ]
                events = pc_inputs.orphan_release_inputs(keys, buttons)
                if not events:
                    return
                _log.warning(
                    "soltando o que a execução anterior deixou apertado (%d evento(s))", len(events)
                )
                self._guard.send(lambda: self._send(events), release=True)
                self._held = self._held.difference(buttons)
        except Exception as exc:
            _log.warning("não foi possível soltar o que a execução anterior deixou: %s", exc)

    def _holding(self) -> bool:
        return bool(self._held or self._stuck or self._held_keys)

    def _pending_key_ups(self) -> tuple[RawInput, ...]:
        """A soltura de tudo o que o teclado tem apertado: o que um lote parcial deixou e o que um
        `DOWN` segurou (este na ordem inversa de apertar)."""
        return tuple(dict.fromkeys((*self._stuck, *reversed(self._held_keys.values()))))

    def _retry_stuck(self) -> None:
        if self._stuck:
            # Uma tecla que um lote parcial deixou apertada não espera o temporizador: tenta-se
            # soltar antes do próximo envio (que, sem isso, sairia com ela apertada).
            self._release(frozenset(), self._stuck, quiet=True)

    def _dispatch(self, inputs: Sequence[RawInput]) -> None:
        with self._lock:
            self._retry_stuck()
            before = self._held
            try:
                self._guard.send(lambda: self._send(inputs))
            except OSError as exc:
                # Num lote parcial só os primeiros eventos entraram: o que eles apertaram (botões
                # e teclas) é solto.
                accepted = inputs[: exc.sent if isinstance(exc, PartialSendError) else 0]
                self._held = pc_inputs.held_after(self._held, accepted)
                pressed_now = self._held - before
                keys = tuple(pc_inputs.dangling_key_ups(accepted))
                # O que o lote parcial apertou passa a ser da soltura abaixo (e, se ela falhar, do
                # `_stuck`); o que já estava segurado de antes continua segurado.
                gone = {pc_inputs.key_identity(event) for event in keys}
                self._held_keys = {
                    identity: up
                    for identity, up in pc_inputs.held_keys_after(self._held_keys, accepted).items()
                    if identity not in gone
                }
                # Um `UP` explícito que o Windows recusou (janela elevada) deixa de ser "segurado" e
                # vira soltura pendente, tentada no começo do próximo envio (como no lote parcial).
                refused_ups = tuple(
                    self._held_keys.pop(identity)
                    for event in inputs[len(accepted) :]
                    if event.kind == "keyboard"
                    and event.flags & pc_inputs.KEY_UP
                    and (identity := pc_inputs.key_identity(event)) in self._held_keys
                )
                if refused_ups:
                    self._stuck = tuple(dict.fromkeys((*self._stuck, *refused_ups)))
                if pressed_now or keys:
                    self._release(pressed_now, keys)
                self._sync_timer()
                raise
            # Só um envio que o Windows aceitou conta como tráfego: um recusado (janela elevada) não
            # adia a soltura automática do que está apertado.
            self._last_activity = self._monotonic()
            self._held = pc_inputs.held_after(self._held, inputs)
            self._held_keys = pc_inputs.held_keys_after(self._held_keys, inputs)
            self._sync_timer()

    def _release(
        self, buttons: frozenset[str], keys: tuple[RawInput, ...], *, quiet: bool = False
    ) -> None:
        """Manda a soltura de `buttons` e `keys`. Se o Windows recusar, eles seguem pendentes (o
        temporizador tenta de novo)."""
        try:
            events = [*pc_inputs.release_inputs(buttons), *keys]
            self._guard.send(lambda: self._send(events), release=True)
        except OSError as exc:
            # Na repetição a cada comando o aviso iria ao registro 30 vezes por segundo.
            (_log.debug if quiet else _log.warning)(
                "não foi possível soltar o que ficou apertado: %s", exc
            )
            # O que não soltou vira pendência (deixa de ser "segurado"): a soltura se repete.
            self._stuck = tuple(dict.fromkeys((*self._stuck, *keys)))
            self._held_keys = {i: up for i, up in self._held_keys.items() if up not in keys}
            return
        self._held -= buttons
        self._stuck = tuple(event for event in self._stuck if event not in keys)
        self._held_keys = {i: up for i, up in self._held_keys.items() if up not in keys}

    def _sync_timer(self) -> None:
        if not self._holding():
            self._cancel_timer()
        elif self._stuck and not self._retry_timer:
            self._cancel_timer()
            self._retry_timer = True
            self._arm(RELEASE_RETRY_SECONDS)
        elif self._timer is None:
            self._arm(self._dead_man)

    def _arm(self, delay: float) -> None:
        self._generation += 1
        self._timer = self._start_timer(delay, partial(self._on_timer, self._generation))

    def _cancel_timer(self) -> None:
        self._generation += 1
        self._retry_timer = False
        if self._timer is not None:
            self._timer.cancel()
            self._timer = None

    def _on_timer(self, generation: int) -> None:
        with self._lock:
            if generation != self._generation:
                return
            self._timer = None
            self._retry_timer = False
            if not self._holding():
                return
            idle = self._monotonic() - self._last_activity
            if idle < self._dead_man:
                # Solturas recusadas têm de ser tentadas mesmo durante um arrasto ativo.
                self._retry_stuck()
                if self._stuck:
                    self._sync_timer()
                elif self._holding():
                    self._arm(self._dead_man - idle)
                return
            _log.warning("algo ficou apertado sem mensagens do PC há %.0f s: soltando", idle)
            self._release(self._held, self._pending_key_ups())
            self._sync_timer()


# `ERROR_NO_SHUTDOWN_IN_PROGRESS`: o `shutdown /a` não tinha contagem do Windows para cancelar.
_NO_SHUTDOWN_IN_PROGRESS = 1116
# A ação do contrato de cada opção do `shutdown.exe` (o aviso da tela fala a língua do contrato).
_POWER_ACTIONS: Final = {"/s": "SHUTDOWN", "/r": "RESTART"}


# Posição de `LidPresent` na mesma estrutura (depois dos botões de ligar e de suspender).
_LID_PRESENT = 2


def lid_present(capabilities: bytes) -> bool:
    """O PC tem tampa, pela mesma estrutura. Curta demais conta como sem tampa."""
    return len(capabilities) > _LID_PRESENT and bool(capabilities[_LID_PRESENT])


def _start_power_timer(delay: float, callback: Callable[[], None]) -> _Cancelable:
    """A contagem de desligar ou reiniciar. Separada de `_start_timer` para os testes a trocarem sem
    mexer nos temporizadores da entrada."""
    return _start_timer(delay, callback)


# De quanto em quanto tempo um desligamento agendado confere a hora: o temporizador não anda com o
# PC dormindo, e ao acordar a hora marcada pode já ter passado.
SCHEDULE_CHECK_SECONDS: Final = 30.0
# Atraso além do qual o PC que acordou depois da hora marcada não desliga mais.
SCHEDULE_LATE_SECONDS: Final = 10 * 60.0
# A menor contagem com o aviso na tela.
MIN_COUNTDOWN_SECONDS: Final = 10


def _run_shutdown(arguments: list[str]) -> int:
    """Roda o `shutdown.exe` e devolve o código de saída: quem chama decide o que é falha."""
    if sys.platform != "win32":
        raise PcUnsupported(_UNSUPPORTED)
    # Executável do sistema e argumentos montados aqui (nunca texto vindo da rede).
    return run_hidden(["shutdown", *arguments], capture_output=True, timeout=10).returncode


# O prazo de cada `powercfg`: um pedido roda até quatro (dois lados, reaplicar e reler), e a API
# espera 10 segundos pela resposta inteira.
POWERCFG_TIMEOUT_SECONDS: Final = 2.0


def _run_powercfg(argv: Sequence[str]) -> tuple[int, str]:
    """Roda o `powercfg.exe` e devolve o código de saída e o que ele escreveu (só os números são
    lidos: o texto muda com o idioma e a página de códigos do Windows)."""
    if sys.platform != "win32":
        raise PcUnsupported(_UNSUPPORTED)
    # Executável do sistema e argumentos montados em `core/pc/lid.py` (nunca texto vindo da rede).
    try:
        done = run_hidden(
            list(argv),
            capture_output=True,
            encoding="ascii",
            timeout=POWERCFG_TIMEOUT_SECONDS,
        )
    except subprocess.TimeoutExpired:
        raise OSError("o powercfg não respondeu a tempo") from None
    return done.returncode, done.stdout


class WindowsPcLid:
    """A tampa do notebook: se existe, o que o Windows faz quando ela fecha e a troca disso. As
    primitivas do sistema são trocáveis nos testes."""

    def __init__(
        self,
        run: Callable[[Sequence[str]], tuple[int, str]] | None = None,
        capabilities: Callable[[], bytes] | None = None,
    ) -> None:
        self._run = run or _run_powercfg
        self._capabilities = capabilities or _power_capabilities
        self._powercfg = ntpath.join(
            os.environ.get("SystemRoot", r"C:\Windows"), "System32", "powercfg.exe"
        )

    def present(self) -> bool:
        return lid_present(self._capabilities())

    def read(self) -> LidState | None:
        code, output = self._run(lid_query(self._powercfg))
        return parse_lid_state(output) if code == 0 else None

    def apply(self, ac: LidAction | None, dc: LidAction | None) -> list[str]:
        return apply_lid_action(lambda argv: self._run(argv)[0], self._powercfg, ac, dc)


class PowerCountdown:
    """A contagem de desligar ou reiniciar do processo: uma só, qualquer que seja a montagem.

    O agente recomeça `connection.run` no mesmo processo (a TV mudou de endereço) e monta outro
    `WindowsPcPower`; o temporizador da montagem anterior seguiria vivo e o cancelamento do app
    chegaria ao adaptador novo, que não o conhece. Por isso o estado mora aqui, um por processo: o
    adaptador mais novo vira o `owner` (é ele quem pede ao Windows e avisa a API no fim), e cancelar
    por qualquer montagem atinge a contagem viva."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.pending: _Cancelable | None = None
        # O fim da contagem já pediu ao Windows: daí em diante cancelar não desfaz nada.
        self.requested = False
        # O identificador opaco da contagem (o id do comando que a pediu) e a ação do contrato.
        self.countdown_id: str | None = None
        self.action: str | None = None
        # Quem abriu o aviso desta contagem: só ele o fecha.
        self.notice: PowerNotice | None = None
        self.owner: WindowsPcPower | None = None
        # Só num desligamento agendado: a hora marcada (segundos desde a época), quanto dura a
        # última parte (a do aviso na tela) e quando ela termina, depois de aberta.
        self.due: float | None = None
        self.notice_seconds = 0
        self.ends_at: float | None = None


_PROCESS_COUNTDOWN = PowerCountdown()


def process_countdown() -> PowerCountdown:
    """A contagem única do processo (lida na hora: os testes trocam uma nova a cada teste)."""
    return _PROCESS_COUNTDOWN


# Quem avisa a API do desfecho: id da contagem, ação do contrato, desfecho e código de saída.
OutcomeReport = Callable[[str, str, str, int | None], None]
# Quem avisa a API do agendamento: id da contagem e a hora marcada, ou `None` se ele deixou de
# esperar.
ScheduleReport = Callable[[str, float | None], None]


class WindowsPcPower:
    """Energia do PC: bloquear, suspender, hibernar, desligar ou reiniciar com contagem, cancelar,
    encerrar a sessão e apagar o monitor. Cada primitiva do sistema é trocável: os testes nunca
    executam nenhuma delas de verdade."""

    def __init__(  # noqa: PLR0913 - cada primitiva do sistema é trocável nos testes
        self,
        run: Callable[[list[str]], int] | None = None,
        lock: Callable[[], bool] | None = None,
        suspend: Callable[[], bool] | None = None,
        hibernation: Callable[[], bool] | None = None,
        monitor_off: Callable[[], bool] | None = None,
        *,
        notice: PowerNotice | None = None,
        on_outcome: OutcomeReport | None = None,
        marker: PowerCountdownMarker | None = None,
        countdown: PowerCountdown | None = None,
        on_schedule: ScheduleReport | None = None,
        now: Callable[[], float] = time.time,
    ) -> None:
        self._run = run or _run_shutdown
        # O aviso na tela do PC durante a contagem; sem ele (testes, outro sistema), só o app avisa.
        self._notice = notice
        # Quem avisa a API quando a contagem não termina no pedido (recusada ou cancelada no PC).
        self._on_outcome = on_outcome
        # Quem avisa a API do desligamento agendado, quando ele começa e quando deixa de esperar.
        self._on_schedule = on_schedule
        # A hora do relógio do PC: é ela que vale num agendamento, não a soma dos segundos.
        self._now = now
        # A marca em disco que diz ao próximo agente que esta contagem se perdeu num reinício.
        self._marker = marker
        self._can_schedule = run is not None or sys.platform == "win32"
        self._state = countdown or process_countdown()
        with self._state.lock:
            # A montagem mais nova assume a contagem que estiver viva (ver `PowerCountdown`).
            self._state.owner = self
        windows = sys.platform == "win32"
        self._lock = lock or (_lock_workstation if windows else _refuse_unsupported)
        self._suspend = suspend or (_suspend if windows else _refuse_unsupported)
        self._hibernation = hibernation or (
            _hibernation_enabled if windows else _refuse_unsupported
        )
        self._monitor_off = monitor_off or (_monitor_off if windows else _refuse_unsupported)

    def lock(self) -> None:
        if not self._lock():
            raise OSError("o Windows não conseguiu bloquear a sessão")

    def sleep(self) -> None:
        if not self._suspend():
            raise OSError("o Windows não conseguiu suspender")

    def shutdown(self, delay_seconds: int, countdown_id: str = "") -> None:
        self._schedule("/s", delay_seconds, countdown_id)

    def restart(self, delay_seconds: int, countdown_id: str = "") -> None:
        self._schedule("/r", delay_seconds, countdown_id)

    def _schedule(self, flag: str, delay_seconds: int, countdown_id: str) -> None:
        if not self._can_schedule:
            raise PcUnsupported(_UNSUPPORTED)
        state = self._state
        action = _POWER_ACTIONS[flag]
        identifier = countdown_id or str(uuid.uuid4())
        with state.lock:
            self._replace_schedule_locked()
            seconds = max(MIN_COUNTDOWN_SECONDS, delay_seconds)
            self._arm_locked(seconds, partial(self._request_power, flag, identifier))
            state.countdown_id, state.action = identifier, action
            # Dentro da trava: um cancelamento que chegue junto nunca deixa um aviso órfão aberto.
            self._show_notice(identifier, action, seconds)
            if self._marker is not None:
                self._marker.save(action, identifier)

    def schedule_shutdown(
        self, wait_seconds: int, notice_seconds: int, countdown_id: str = ""
    ) -> None:
        if not self._can_schedule:
            raise PcUnsupported(_UNSUPPORTED)
        identifier = countdown_id or str(uuid.uuid4())
        # O aviso nunca dura mais que a espera pedida: o PC desliga na hora marcada.
        notice = min(max(MIN_COUNTDOWN_SECONDS, notice_seconds), wait_seconds)
        with self._state.lock:
            self._replace_schedule_locked()
            self._wait_until_locked(identifier, self._now() + wait_seconds, notice)

    def resume_schedule(self, notice_seconds: int) -> str | None:
        """Retoma o desligamento agendado que o agente anterior deixou marcado, se a hora ainda está
        por vir. Devolve o id dele."""
        if self._marker is None or not self._can_schedule:
            return None
        with self._state.lock:
            left = self._marker.take_schedule() if self._state.pending is None else None
            if left is None:
                return None
            identifier, due = left
            self._wait_until_locked(identifier, due, max(MIN_COUNTDOWN_SECONDS, notice_seconds))
            return identifier

    def _replace_schedule_locked(self) -> None:
        """Dá lugar a uma contagem nova: o agendamento que espera sai; a contagem imediata que já
        corre, não."""
        state = self._state
        if state.pending is not None:
            if state.due is None:
                raise OSError("já há uma ação de energia agendada")
            self._cancel_locked()
        state.requested = False

    def _wait_until_locked(self, identifier: str, due: float, notice_seconds: int) -> None:
        state = self._state
        state.requested = False
        state.countdown_id, state.action = identifier, "SHUTDOWN"
        state.due, state.notice_seconds, state.ends_at = due, notice_seconds, None
        if self._marker is not None:
            self._marker.save("SHUTDOWN", identifier, due)
        self._announce_schedule(identifier, due)
        self._advance_locked(identifier)

    def _arm_locked(self, delay: float, step: Callable[[_Cancelable], None]) -> None:
        """Arma o próximo passo da contagem. `step` recebe o próprio temporizador, para saber se a
        contagem ainda é a dele."""
        state = self._state

        def fire() -> None:
            with state.lock:  # quem arma segura a trava: daqui em diante `timer` já existe
                armed = timer
            step(armed)

        timer = _start_power_timer(delay, fire)
        state.pending = timer

    def _check_schedule(self, identifier: str, timer: _Cancelable) -> None:
        state = self._state
        with state.lock:
            if state.pending is not timer:
                return
            owner = state.owner or self
            ready = owner._advance_locked(identifier)
            missed = state.pending is None
        if ready:
            owner._request_power("/s", identifier, timer)
        elif missed:
            _log.warning("a hora do desligamento agendado já passou: o PC não vai desligar")
            owner._report(identifier, "SHUTDOWN", "lost", None)

    def _advance_locked(self, identifier: str) -> bool:
        """Confere a hora e arma o próximo passo do agendamento; `True` se é hora de desligar. Tarde
        demais, a contagem sai (`pending` fica `None`)."""
        state = self._state
        now, due, notice = self._now(), state.due or 0.0, state.notice_seconds
        step = partial(self._check_schedule, identifier)
        if state.ends_at is not None:
            if now < state.ends_at:
                self._arm_locked(min(state.ends_at - now, SCHEDULE_CHECK_SECONDS), step)
                return False
            if now - state.ends_at <= notice:
                return True
            # O PC dormiu com o aviso aberto: quem o acordou ganha um aviso inteiro.
            _close_notice(state, identifier)
            state.ends_at = None
        # Muito antes da hora também não vale: só um relógio atrasado de repente chega aqui.
        if not -SCHEDULE_LATE_SECONDS <= due - now <= MAX_SCHEDULE_SECONDS + SCHEDULE_LATE_SECONDS:
            state.pending = None
            self._end_schedule_locked()
            self._clear_marker()
            return False
        if due - now > notice:
            self._arm_locked(min(due - notice - now, SCHEDULE_CHECK_SECONDS), step)
            return False
        state.ends_at = max(due, now + notice)
        self._show_notice(identifier, "SHUTDOWN", math.ceil(state.ends_at - now))
        self._arm_locked(min(state.ends_at - now, SCHEDULE_CHECK_SECONDS), step)
        return False

    def _request_power(self, flag: str, identifier: str, timer: _Cancelable) -> None:
        """O fim da contagem: pede ao Windows, se ela ainda é a de `timer`."""
        state = self._state
        with state.lock:
            if state.pending is not timer:
                return
            state.pending = None
            state.requested = True
            owner = state.owner or self
            owner._end_schedule_locked()
            # Antes de pedir: um desligamento que deu certo nunca parece perdido no logon.
            owner._clear_marker()
            _close_notice(state, identifier)
        try:
            code = owner._run([flag, "/t", "0"])
        except OSError, subprocess.TimeoutExpired:
            code = None
            _log.exception("Falha ao pedir a ação de energia %s ao Windows.", flag)
        if code != 0:
            if code is not None:
                _log.error("O Windows recusou a ação de energia %s (código %d).", flag, code)
            with state.lock:
                state.requested = False
            owner._report(identifier, _POWER_ACTIONS[flag], "refused", code)

    def _end_schedule_locked(self) -> None:
        """O agendamento, se era um, deixou de esperar: a API fica sabendo."""
        state = self._state
        if state.due is None:
            return
        state.due = state.ends_at = None
        if state.countdown_id is not None:
            self._announce_schedule(state.countdown_id, None)

    def _announce_schedule(self, countdown_id: str, due: float | None) -> None:
        if self._on_schedule is None:
            return
        try:
            self._on_schedule(countdown_id, due)
        except Exception:
            _log.warning("não consegui avisar o agendamento à API", exc_info=True)

    def _clear_marker(self) -> None:
        if self._marker is not None:
            self._marker.clear()

    def take_lost_countdowns(self) -> list[tuple[str, str]]:
        """A ação e o id de cada contagem que se perdeu com um agente anterior e cujo aviso a API
        ainda não confirmou. Lida na partida (e a cada remontagem)."""
        return self._marker.take_lost() if self._marker is not None else []

    def _report(self, countdown_id: str, action: str, outcome: str, code: int | None) -> None:
        if self._on_outcome is None:
            return
        try:
            self._on_outcome(countdown_id, action, outcome, code)
        except Exception:
            _log.warning("não consegui avisar o desfecho da contagem à API", exc_info=True)

    def _show_notice(self, countdown_id: str, action: str, seconds: int) -> None:
        notice = self._notice
        self._state.notice = notice
        if notice is None:
            return

        def cancel() -> None:
            self._cancel_from_notice(countdown_id)

        try:
            notice.show(countdown_id, action, seconds, cancel)
        except Exception:
            # O aviso é ajuda a quem está no PC: a contagem segue (e o app ainda cancela) sem ele.
            _log.warning("não consegui abrir o aviso da contagem na tela do PC", exc_info=True)

    def _cancel_from_notice(self, countdown_id: str) -> None:
        """Quem está no PC clicou em Cancelar no aviso: cancela só a contagem daquele aviso, e o
        app fica sabendo (desfecho `cancelled`)."""
        state = self._state
        with state.lock:
            if state.pending is None or state.countdown_id != countdown_id:
                _log.warning("o cancelamento pedido na tela do PC não valeu: a contagem já acabou")
                return
            action = state.action or "SHUTDOWN"
            owner = state.owner or self
            self._cancel_locked()
        _log.warning("contagem cancelada no aviso da tela do PC")
        owner._report(countdown_id, action, "cancelled", None)
        self._abort_windows_countdown()

    def _cancel_locked(self) -> None:
        state = self._state
        if state.pending is not None:
            state.pending.cancel()
            state.pending = None
        elif state.requested:
            # A contagem acabou e o pedido foi ao Windows: "cancelado" seria mentira.
            raise OSError("a contagem já terminou e o Windows já recebeu o pedido")
        owner = state.owner or self
        owner._end_schedule_locked()
        owner._clear_marker()
        if state.countdown_id is not None:
            _close_notice(state, state.countdown_id)

    def hibernation_available(self) -> bool:
        return self._hibernation()

    def hibernate(self) -> None:
        code = self._run(["/h"])
        if code != 0:
            raise OSError(f"o Windows recusou hibernar (código {code})")

    def log_off(self) -> None:
        # Sem `/f`: os programas são chamados a fechar e podem perguntar se salvam.
        code = self._run(["/l"])
        if code != 0:
            raise OSError(f"o Windows recusou encerrar a sessão (código {code})")

    def monitor_off(self) -> None:
        if not self._monitor_off():
            raise OSError("o Windows não conseguiu apagar o monitor")

    def cancel_shutdown(self, countdown_id: str | None = None) -> bool:
        if not self._can_schedule:
            raise PcUnsupported(_UNSUPPORTED)
        state = self._state
        with state.lock:
            # Conferido sob a mesma trava do temporizador: a contagem não troca no meio.
            # A mesma contagem já cancelada (no aviso da tela) também não vale: nada a cancelar.
            ended = state.pending is None and not state.requested
            if countdown_id is not None and (state.countdown_id != countdown_id or ended):
                _log.warning(
                    "o cancelamento pedido pelo app não valeu: a contagem que ele mostrava já "
                    "acabou"
                )
                return False
            self._cancel_locked()
        self._abort_windows_countdown()
        return True

    def _abort_windows_countdown(self) -> None:
        # Garantia: cai também a contagem do Windows aberta por uma versão anterior.
        try:
            code = self._run(["/a"])
        except OSError, subprocess.TimeoutExpired:
            _log.exception("Falha ao pedir ao Windows que cancele a contagem.")
            return
        if code not in (0, _NO_SHUTDOWN_IN_PROGRESS):
            _log.warning("O Windows recusou cancelar a contagem dele (código %d).", code)


def _close_notice(state: PowerCountdown, countdown_id: str) -> None:
    """Fecha o aviso daquela contagem (chamado com a trava do estado): nunca o de outra."""
    notice, state.notice = state.notice, None
    if notice is None:
        return
    try:
        notice.close(countdown_id)
    except Exception:
        _log.warning("não consegui fechar o aviso da contagem na tela do PC", exc_info=True)


def _start_file(target: str) -> None:
    if sys.platform != "win32":
        raise PcUnsupported(_UNSUPPORTED)
    os.startfile(target)  # noqa: S606 - o destino vem da configuração do dono, nunca da rede


class WindowsPcLauncher:
    """Abre o destino de um favorito (programa, documento ou endereço) como o Explorer abriria."""

    def __init__(self, start: Callable[[str], None] | None = None) -> None:
        self._start = start or _start_file

    def launch(self, target: str) -> None:
        self._start(target)


class WindowsPcForeground:
    """O executável da janela em primeiro plano, só o nome do arquivo em minúsculas. Nunca o título
    da janela, e nunca vai para o registro (quem chama só compara)."""

    def __init__(self, image: Callable[[], str | None] | None = None) -> None:
        self._image = image or _foreground_image

    def program(self) -> str | None:
        try:
            path = self._image()
        except OSError:
            return None
        if not path:
            return None
        return ntpath.basename(path).lower() or None
