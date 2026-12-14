"""Liga o processo de tela à bandeja pela sessão do Windows: quem está sendo visto e o pedido de
parar.

Enquanto alguém vê a tela, o processo dela publica o identificador da visualização num mapeamento
nomeado e cria um evento cujo nome leva esse identificador. A bandeja lê o identificador e, para
encerrar, sinaliza o evento daquele nome. Nada vai ao disco, e um pedido atrasado não alcança outra
visualização.

A renovação periódica da sessão troca o processo da tela, mas não a visualização: o agente sorteia o
identificador, o repete nas renovações e segura o evento de parar entre um processo e o seguinte
(`keep_screen_stop`). Um pedido feito com o menu aberto durante a troca vale para a renovação, que
avisa o app (`stopped`) sem mostrar nada.

No outro sentido vai a prova de vida da bandeja: ela grava o relógio do Windows num mapeamento
nomeado ao confirmar o estado do ícone. A tela só é transmitida com um carimbo recente ali. O objeto
some quando a bandeja morre, mesmo morta por fora.
"""

import asyncio
import ctypes
import logging
import mmap
import secrets
import sys
import threading
import time
from collections.abc import AsyncIterator, Callable
from contextlib import ExitStack, asynccontextmanager, suppress
from ctypes import wintypes
from functools import cache
from typing import Any, Final

from uniover_agent.adapters.installation import installation_base
from uniover_agent.adapters.tray_win32 import mutex_name
from uniover_agent.core.pc.devices import MAX_NAME, clean_name

_log = logging.getLogger(__name__)

_TICK_BYTES = 8
# A folga cobre um PC lento sem aceitar um ícone parado.
TRAY_STALE_SECONDS = 10.0
# Sem o despertar, há até 2 s entre duas gravações de 3,15 s, mais 350 ms do timer do host.
TRAY_ACK_TIMEOUT_SECONDS = 9.0
_ACK_CHECK_INTERVAL_SECONDS = 0.05
# O que o processo da tela responde ao agente quando recusa a oferta por falta do ícone.
TRAY_UNAVAILABLE: Final = "tray_unavailable"
# O que o processo da tela avisa ao agente (`{"k": ...}`) depois de entregar ao app a parada
# pedida pelo dono: sem esse aviso, o pedido segue seguro para a renovação seguinte.
STOP_DELIVERED: Final = "stopped"
_ID_BYTES = 16
_ID_CHARS = 2 * _ID_BYTES
_NAME_BYTES = 4 * MAX_NAME  # até quatro bytes UTF-8 por caractere
# Por que a visualização tem de parar: o dono pediu, ou o ícone da bandeja sumiu.
STOP_OWNER: Final = "owner"
STOP_TRAY: Final = "tray"
_HEX = frozenset("0123456789abcdef")
_FILE_MAP_READ = 0x0004
_EVENT_MODIFY_STATE = 0x0002
_WAIT_OBJECT_0 = 0


@cache
def _namespace() -> str:
    """O mesmo nome da trava da bandeja, fixo enquanto este processo estiver vivo."""
    return mutex_name(installation_base())


def _is_viewing_id(value: str) -> bool:
    return len(value) == _ID_CHARS and _HEX.issuperset(value)


def is_viewing_id(value: object) -> bool:
    """Um identificador de visualização bem formado (só ele entra no nome de um objeto do
    Windows)."""
    return isinstance(value, str) and _is_viewing_id(value)


_kernel_instance: Any = None


def _kernel() -> Any:
    global _kernel_instance  # noqa: PLW0603
    if _kernel_instance is not None:
        return _kernel_instance
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateEventW.argtypes = (ctypes.c_void_p, wintypes.BOOL, wintypes.BOOL, wintypes.LPCWSTR)
    kernel.CreateEventW.restype = wintypes.HANDLE
    kernel.OpenEventW.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR)
    kernel.OpenEventW.restype = wintypes.HANDLE
    kernel.SetEvent.argtypes = (wintypes.HANDLE,)
    kernel.SetEvent.restype = wintypes.BOOL
    kernel.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel.WaitForSingleObject.restype = wintypes.DWORD
    kernel.OpenFileMappingW.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR)
    kernel.OpenFileMappingW.restype = wintypes.HANDLE
    kernel.MapViewOfFile.argtypes = (
        wintypes.HANDLE,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.c_size_t,
    )
    kernel.MapViewOfFile.restype = ctypes.c_void_p
    kernel.UnmapViewOfFile.argtypes = (ctypes.c_void_p,)
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    kernel.GetTickCount64.argtypes = ()
    kernel.GetTickCount64.restype = ctypes.c_uint64
    _kernel_instance = kernel
    return _kernel_instance


def tray_tick(kernel: Any = None) -> int:
    return int((kernel or _kernel()).GetTickCount64())


def _read_mapping(kernel: Any, name: str, size: int) -> bytes | None:
    """O conteúdo de um mapeamento nomeado; `None` se ele não existe.

    O identificador é fechado antes de voltar: guardá-lo manteria vivo o objeto de um processo que
    já morreu.
    """
    handle = kernel.OpenFileMappingW(_FILE_MAP_READ, False, name)
    if not handle:
        return None
    try:
        view = kernel.MapViewOfFile(handle, _FILE_MAP_READ, 0, 0, size)
        if not view:
            return None
        try:
            return ctypes.string_at(view, size)
        finally:
            kernel.UnmapViewOfFile(view)
    finally:
        kernel.CloseHandle(handle)


class TrayBeat:
    """O lado da bandeja na prova de vida. Nunca levanta: sem carimbo, a tela fica fechada."""

    def __init__(self) -> None:
        # O menu ("Sair") e o laço de atualização podem chegar de threads diferentes.
        self._lock = threading.Lock()
        self._shared: mmap.mmap | None = None
        self._withdrawn = False

    def beat(self, received_tick: int | None = None) -> None:
        """Carimba o estado aplicado no ícone com o horário em que foi confirmado."""
        if sys.platform != "win32":
            return
        with self._lock:
            if self._withdrawn:
                return
            try:
                if self._shared is None:
                    self._shared = mmap.mmap(-1, _TICK_BYTES, tagname=f"{_namespace()}.Showing")
                tick = tray_tick() if received_tick is None else received_tick
                self._shared[:] = tick.to_bytes(_TICK_BYTES, "little")
            except OSError:
                _log.warning("a bandeja não conseguiu avisar que está viva", exc_info=True)

    def suspend(self) -> None:
        """O ícone saiu do ar (o host visual caiu, por exemplo); o próximo `beat` o declara de
        volta."""
        with self._lock:
            self._close()

    def withdraw(self) -> None:
        """O ícone vai fechar: nenhum `beat` atrasado o declara vivo de novo."""
        with self._lock:
            self._withdrawn = True
            self._close()

    def _close(self) -> None:
        if self._shared is not None:
            self._shared.close()
            self._shared = None


def fresh_tray_tick(tick: int, kernel: Any = None) -> bool:
    # Zero é o mapeamento recém-criado, antes do primeiro carimbo.
    return tick > 0 and 0 <= tray_tick(kernel) - tick <= TRAY_STALE_SECONDS * 1000


def _tray_alive(kernel: Any) -> bool:
    value = _read_mapping(kernel, f"{_namespace()}.Showing", _TICK_BYTES)
    if value is None:
        return False
    return fresh_tray_tick(int.from_bytes(value, "little"), kernel)


def tray_alive() -> bool:
    """Há um ícone da bandeja desta sessão do Windows sendo atualizado agora?"""
    return sys.platform == "win32" and _tray_alive(_kernel())


class TrayUnavailableError(RuntimeError):
    """Sem o ícone da bandeja não há como mostrar quem vê a tela nem como parar."""


def create_tray_wake_event() -> Any:
    """Cria ou abre o evento para a bandeja acordar e atualizar o ícone sem espera."""
    if sys.platform != "win32":
        return None
    return _kernel().CreateEventW(None, False, False, f"{_namespace()}.Wake")


def wake_tray() -> bool:
    """Acorda o laço da bandeja para que ela atualize o estado sem esperar pelo próximo ciclo."""
    if sys.platform != "win32":
        return False
    kernel = _kernel()
    wake = kernel.OpenEventW(_EVENT_MODIFY_STATE, False, f"{_namespace()}.Wake")
    if not wake:
        return False
    try:
        return bool(kernel.SetEvent(wake))
    finally:
        kernel.CloseHandle(wake)


def wait_tray_wake(wake: Any, timeout_seconds: float) -> bool:
    """Aguarda o evento de despertar da bandeja ou o tempo limite."""
    if sys.platform != "win32" or not wake:
        return False
    return bool(_kernel().WaitForSingleObject(wake, int(timeout_seconds * 1000)) == _WAIT_OBJECT_0)


def close_tray_handle(handle: Any) -> None:
    """Fecha um handle do Windows se válido."""
    if sys.platform == "win32" and handle:
        _kernel().CloseHandle(handle)


async def _await_ack(kernel: Any, ack: wintypes.HANDLE) -> bool:
    deadline = time.monotonic() + TRAY_ACK_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if not _tray_alive(kernel):
            return False
        remaining_ms = max(0, round((deadline - time.monotonic()) * 1000))
        wait_ms = min(round(_ACK_CHECK_INTERVAL_SECONDS * 1000), remaining_ms)
        if wait_ms <= 0:
            return False
        wait = asyncio.create_task(asyncio.to_thread(kernel.WaitForSingleObject, ack, wait_ms))
        try:
            outcome = await asyncio.shield(wait)
        except asyncio.CancelledError:
            while not wait.done():
                try:
                    await asyncio.shield(wait)
                except asyncio.CancelledError:
                    continue
            wait.result()
            raise
        if outcome == _WAIT_OBJECT_0:
            return True
    return False


@asynccontextmanager
async def screen_indicator(
    viewing: str | None = None, *, device_name: str | None = None
) -> AsyncIterator[Callable[[], str | None]]:
    """Mostra a visualização à bandeja; entrega a consulta "por que ela tem de parar?".

    A resposta é `STOP_OWNER` quando o dono pede, `STOP_TRAY` quando a bandeja deixa de estar
    viva e `None` enquanto segue. `viewing` é o identificador que o agente repete nas renovações
    (sem ele, um novo é sorteado); se o dono já mandou parar essa visualização, nada é publicado e
    a consulta já responde `STOP_OWNER`. Depois de publicar o identificador, aguarda a confirmação
    de forma cooperativa (cancelável) antes de entregar a consulta. Se a bandeja estiver
    indisponível, levanta `TrayUnavailableError` e libera os objetos que tiver criado.
    """
    if viewing is not None and not _is_viewing_id(viewing):
        raise ValueError("Identificador de visualização inválido.")
    kernel = _kernel()
    if not _tray_alive(kernel):
        raise TrayUnavailableError("O ícone do UniOver não está aberto neste PC.")
    viewing = viewing or secrets.token_hex(_ID_BYTES)
    # O evento nasce antes de o identificador aparecer: quem o lê já tem a quem pedir. Numa
    # renovação ele já existe (o agente o segura) e pode ter chegado sinalizado.
    stop = kernel.CreateEventW(None, True, False, f"{_namespace()}.Stop.{viewing}")
    if not stop:
        raise OSError("Não foi possível sinalizar a tela na bandeja.")

    def asked() -> bool:
        return bool(kernel.WaitForSingleObject(stop, 0) == _WAIT_OBJECT_0)

    def must_stop() -> str | None:
        if asked():
            return STOP_OWNER
        return None if _tray_alive(kernel) else STOP_TRAY

    try:
        if asked():
            # A renovação de uma visualização que o dono parou: some sem reaparecer na bandeja.
            yield must_stop
            return
        ack = kernel.CreateEventW(None, True, False, f"{_namespace()}.Ack.{viewing}")
        if not ack:
            raise OSError("Não foi possível criar o evento de confirmação da tela.")
        try:
            with ExitStack() as stack:
                shown = clean_name(device_name, fallback="")
                # O nome é opcional e fica ligado apenas a esta visualização. O campo é sempre
                # regravado por inteiro: um leitor com o mapeamento da sessão anterior aberto não
                # pode seguir vendo o nome antigo numa renovação sem nome.
                with suppress(OSError):
                    name = stack.enter_context(
                        mmap.mmap(-1, _NAME_BYTES, tagname=f"{_namespace()}.Viewer.{viewing}")
                    )
                    name[:] = shown.encode("utf-8").ljust(_NAME_BYTES, b"\0")
                shared = stack.enter_context(
                    mmap.mmap(-1, _ID_CHARS, tagname=f"{_namespace()}.Viewing")
                )
                shared.write(viewing.encode("ascii"))
                wake_tray()
                try:
                    if not await _await_ack(kernel, ack):
                        raise TrayUnavailableError(
                            "O ícone do UniOver não confirmou a exibição da tela."
                        )
                    yield must_stop
                finally:
                    # Um leitor com o mapeamento aberto o mantém vivo: sem apagar o
                    # identificador, ele seguiria mostrando uma visualização que já acabou.
                    shared.seek(0)
                    shared.write(bytes(_ID_CHARS))
        finally:
            kernel.CloseHandle(ack)
    finally:
        kernel.CloseHandle(stop)


class HeldScreenStop:
    """O evento de parar de uma visualização, seguro pelo processo do agente (o dono único do
    handle) entre um processo da tela e o seguinte."""

    def __init__(self, kernel: Any, handle: Any) -> None:
        self._kernel = kernel
        self._handle = handle
        self._lock = threading.Lock()

    def asked(self) -> bool:
        with self._lock:
            if not self._handle:
                return False
            return bool(self._kernel.WaitForSingleObject(self._handle, 0) == _WAIT_OBJECT_0)

    def release(self) -> None:
        with self._lock:
            handle, self._handle = self._handle, None
        if handle:
            self._kernel.CloseHandle(handle)


class _NoHeldStop:
    def asked(self) -> bool:
        return False

    def release(self) -> None:
        return None


def keep_screen_stop(viewing: str) -> HeldScreenStop | _NoHeldStop:
    """Segura o evento de parar da visualização no processo do agente: um pedido da bandeja feito
    na troca de processo chega à renovação."""
    if not _is_viewing_id(viewing):
        raise ValueError("Identificador de visualização inválido.")
    if sys.platform != "win32":
        return _NoHeldStop()
    kernel = _kernel()
    handle = kernel.CreateEventW(None, True, False, f"{_namespace()}.Stop.{viewing}")
    if not handle:
        raise OSError("Não foi possível guardar o pedido de parar a tela.")
    return HeldScreenStop(kernel, handle)


def viewing_session() -> str | None:
    """O identificador da visualização em curso; `None` se ninguém está vendo."""
    if sys.platform != "win32":
        return None
    raw = _read_mapping(_kernel(), f"{_namespace()}.Viewing", _ID_CHARS)
    if raw is None:
        return None
    value = raw.decode("ascii", errors="replace")
    return value if _is_viewing_id(value) else None


def viewing_device_name(viewing: str) -> str | None:
    """O nome publicado para a visualização que a bandeja leu."""
    if sys.platform != "win32" or not _is_viewing_id(viewing):
        return None
    raw = _read_mapping(_kernel(), f"{_namespace()}.Viewer.{viewing}", _NAME_BYTES)
    if raw:
        with suppress(UnicodeDecodeError):
            name = raw.split(b"\0", 1)[0].decode("utf-8")
            # Um nome que só tinha controle ou espaço vale como nome nenhum.
            return clean_name(name, fallback="") or None
    return None


def request_screen_stop(viewing: str) -> bool:
    """Pede o fim daquela visualização; `False` se ela já acabou (nenhuma outra é afetada)."""
    if sys.platform != "win32" or not _is_viewing_id(viewing):
        return False
    kernel = _kernel()
    stop = kernel.OpenEventW(_EVENT_MODIFY_STATE, False, f"{_namespace()}.Stop.{viewing}")
    if not stop:
        return False
    try:
        return bool(kernel.SetEvent(stop))
    finally:
        kernel.CloseHandle(stop)


def acknowledge_viewing(viewing: str) -> bool:
    """Confirma que a bandeja recebeu e exibiu o identificador da visualização."""
    if sys.platform != "win32" or not _is_viewing_id(viewing):
        return False
    kernel = _kernel()
    ack = kernel.OpenEventW(_EVENT_MODIFY_STATE, False, f"{_namespace()}.Ack.{viewing}")
    if not ack:
        return False
    try:
        return bool(kernel.SetEvent(ack))
    finally:
        kernel.CloseHandle(ack)
