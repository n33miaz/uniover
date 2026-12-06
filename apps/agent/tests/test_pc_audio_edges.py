"""Bordas do adaptador de volume do Windows que `test_pc_zoom_volume.py` ainda não cobre.

Nada toca o áudio de verdade: o dispositivo é de mentira e o `ctypes` do sistema é trocado por
dublês. Os testes da parte nativa só rodam no Windows (é onde essa parte existe).
"""

import ctypes
import math
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters import pc_audio
from uniover_agent.adapters.pc_audio import WindowsPcAudio, to_percent
from uniover_agent.ports.pc import PcUnsupported, VolumeState

windows_only = pytest.mark.skipif(
    sys.platform != "win32", reason="a parte nativa só existe no Windows"
)


class StubEndpoint:
    def __init__(self, scalar: float = 0.5, muted: bool = False) -> None:
        self.scalar = scalar
        self.muted = muted
        self.calls: list[tuple[str, object]] = []

    def get_scalar(self) -> float:
        return self.scalar

    def set_scalar(self, value: float) -> None:
        self.calls.append(("scalar", value))

    def get_mute(self) -> bool:
        return self.muted

    def set_mute(self, muted: bool) -> None:
        self.calls.append(("mute", muted))


class Opener:
    def __init__(self, endpoint: StubEndpoint) -> None:
        self.endpoint = endpoint
        self.opened = 0
        self.closed = 0

    @contextmanager
    def __call__(self) -> Iterator[StubEndpoint]:
        self.opened += 1
        try:
            yield self.endpoint
        finally:
            self.closed += 1


# ---- o adaptador ----------------------------------------------------------------------------


@pytest.mark.parametrize("level", [0, 100])
def test_the_limits_zero_and_one_hundred_are_accepted(level: int) -> None:
    opener = Opener(StubEndpoint())
    WindowsPcAudio(opener).set_level(level)
    assert opener.endpoint.calls == [("scalar", level / 100)]
    assert opener.opened == opener.closed == 1


def test_a_nan_level_is_refused_before_opening_the_device() -> None:
    opener = Opener(StubEndpoint())
    with pytest.raises(ValueError, match="fora de 0 a 100"):
        WindowsPcAudio(opener).set_level(math.nan)  # type: ignore[arg-type]
    assert opener.opened == 0


@pytest.mark.parametrize("level", [math.inf, -math.inf])
def test_an_infinite_level_is_refused_before_opening_the_device(level: float) -> None:
    opener = Opener(StubEndpoint())
    with pytest.raises(ValueError, match="fora de 0 a 100"):
        WindowsPcAudio(opener).set_level(level)  # type: ignore[arg-type]
    assert opener.opened == 0


def test_a_failure_while_setting_the_level_releases_the_device_and_propagates() -> None:
    endpoint = StubEndpoint()

    def broken(value: float) -> None:
        raise OSError("recusado")

    endpoint.set_scalar = broken  # type: ignore[method-assign]
    opener = Opener(endpoint)
    with pytest.raises(OSError, match="recusado"):
        WindowsPcAudio(opener).set_level(10)
    assert opener.opened == opener.closed == 1


def test_a_failure_while_setting_the_mute_releases_the_device_and_propagates() -> None:
    endpoint = StubEndpoint()

    def broken(muted: bool) -> None:
        raise OSError("sem permissão")

    endpoint.set_mute = broken  # type: ignore[method-assign]
    opener = Opener(endpoint)
    with pytest.raises(OSError, match="sem permissão"):
        WindowsPcAudio(opener).set_muted(True)
    assert opener.opened == opener.closed == 1


def test_a_failure_reading_the_mute_after_the_level_still_releases_the_device() -> None:
    endpoint = StubEndpoint()

    def broken() -> bool:
        raise OSError("mudo ilegível")

    endpoint.get_mute = broken  # type: ignore[method-assign]
    opener = Opener(endpoint)
    with pytest.raises(OSError, match="ilegível"):
        WindowsPcAudio(opener).read()
    assert opener.opened == opener.closed == 1


def test_an_opener_that_refuses_to_open_propagates_its_error_untouched() -> None:
    @contextmanager
    def refusing() -> Iterator[StubEndpoint]:
        raise PcUnsupported("sem dispositivo")
        yield  # pragma: no cover

    audio = WindowsPcAudio(refusing)
    with pytest.raises(PcUnsupported, match="sem dispositivo"):
        audio.read()
    with pytest.raises(PcUnsupported):
        audio.set_level(10)
    with pytest.raises(PcUnsupported):
        audio.set_muted(False)


def test_every_call_opens_the_device_again_and_nothing_is_kept() -> None:
    opener = Opener(StubEndpoint())
    audio = WindowsPcAudio(opener)
    audio.read()
    audio.set_level(5)
    audio.set_muted(True)
    assert opener.opened == opener.closed == 3


def test_the_read_reports_a_muted_device_with_the_level_unchanged() -> None:
    audio = WindowsPcAudio(Opener(StubEndpoint(scalar=0.0, muted=True)))
    assert audio.read() == VolumeState(0, True)


def test_a_percent_at_the_half_point_follows_the_bankers_rounding() -> None:
    # `round` arredonda o meio para o par: 0,125 -> 12,5 -> 12 e 0,135 -> 13,5 -> 14.
    assert to_percent(0.125) == 12
    assert to_percent(0.135) == 14


def test_a_nan_scalar_from_the_system_is_not_hidden_as_a_valid_level() -> None:
    # Hoje `round(nan)` levanta `ValueError`: o erro sobe em vez de virar um nível inventado.
    with pytest.raises(ValueError):
        to_percent(math.nan)


def test_an_infinite_scalar_from_the_system_raises_overflow() -> None:
    with pytest.raises(OverflowError):
        to_percent(math.inf)


def test_the_range_constants_are_the_contract_limits() -> None:
    assert (pc_audio.MIN_LEVEL, pc_audio.MAX_LEVEL) == (0, 100)


# ---- a parte nativa (dublês no lugar do `ctypes` do sistema) ---------------------------------


@windows_only
def test_the_guid_refuses_a_text_that_is_not_a_guid() -> None:
    with pytest.raises(ValueError):
        pc_audio._guid("isto-nao-e-um-guid")


@windows_only
def test_the_guid_of_the_enumerator_class_has_the_native_layout() -> None:
    guid = bytes(pc_audio._guid(pc_audio._CLSID_MM_DEVICE_ENUMERATOR))
    assert len(guid) == 16
    assert guid.hex() == "9503debc2fe57c468e3dc4579291692e"


@windows_only
def test_a_null_interface_pointer_is_refused() -> None:
    with pytest.raises(OSError, match="não entregou a interface"):
        pc_audio._Com(ctypes.c_void_p(None))
    with pytest.raises(OSError):
        pc_audio._Com(ctypes.c_void_p(0))


@windows_only
def test_a_method_missing_from_the_table_is_refused_instead_of_called() -> None:
    table = (ctypes.c_void_p * 4)()  # todas as posições nulas
    obj = ctypes.c_void_p(ctypes.addressof(table))
    com = pc_audio._Com(ctypes.c_void_p(ctypes.addressof(obj)))
    with pytest.raises(OSError, match="não tem o método pedido"):
        com.call(3, (ctypes.c_void_p,), None)
    with pytest.raises(OSError, match="não tem o método pedido"):
        com.release()


@windows_only
def test_a_success_hresult_other_than_zero_is_not_an_error() -> None:
    # S_FALSE (1) é sucesso para o COM: só o bit alto (HRESULT negativo) é falha.
    prototype = ctypes.WINFUNCTYPE(ctypes.c_int32, ctypes.c_void_p)

    def returns_false(this: object) -> int:
        return 1

    function = prototype(returns_false)
    table = (ctypes.c_void_p * 4)()
    table[3] = ctypes.cast(function, ctypes.c_void_p)
    obj = ctypes.c_void_p(ctypes.addressof(table))
    com = pc_audio._Com(ctypes.c_void_p(ctypes.addressof(obj)))
    com.call(3, ())


@windows_only
def test_the_hresult_of_a_failure_is_shown_as_an_unsigned_hex_number() -> None:
    prototype = ctypes.WINFUNCTYPE(ctypes.c_int32, ctypes.c_void_p)

    def fails(this: object) -> int:
        return -2147467259  # 0x80004005

    function = prototype(fails)
    table = (ctypes.c_void_p * 4)()
    table[3] = ctypes.cast(function, ctypes.c_void_p)
    obj = ctypes.c_void_p(ctypes.addressof(table))
    com = pc_audio._Com(ctypes.c_void_p(ctypes.addressof(obj)))
    with pytest.raises(OSError, match="0x80004005"):
        com.call(3, ())


@windows_only
@pytest.mark.parametrize(
    ("result", "expected"),
    [(0, True), (1, True), (pc_audio._RPC_E_CHANGED_MODE, False)],
)
def test_the_com_initialization_says_whether_it_must_be_undone(
    monkeypatch: pytest.MonkeyPatch, result: int, expected: bool
) -> None:
    ole32 = SimpleNamespace(CoInitializeEx=lambda reserved, mode: result)
    monkeypatch.setattr(ctypes, "windll", SimpleNamespace(ole32=ole32), raising=False)
    assert pc_audio._co_initialize() is expected


@windows_only
def test_the_com_initialization_refuses_any_other_code(monkeypatch: pytest.MonkeyPatch) -> None:
    e_fail = -2147467259
    ole32 = SimpleNamespace(CoInitializeEx=lambda reserved, mode: e_fail)
    monkeypatch.setattr(ctypes, "windll", SimpleNamespace(ole32=ole32), raising=False)
    with pytest.raises(OSError, match="0x80004005"):
        pc_audio._co_initialize()


class FakeCom:
    """Interface COM de mentira: registra a ordem das chamadas e das liberações."""

    log: list[str]
    fail_on: str | None = None
    fail_release: bool = False

    def __init__(self, pointer: Any) -> None:
        self.name = f"com{sum(1 for entry in self.log if entry.startswith('new:'))}"
        self.log.append(f"new:{self.name}")

    def call(self, index: int, argtypes: tuple[type, ...], *args: object) -> None:
        self.log.append(f"call:{self.name}:{index}")
        if self.fail_on == self.name:
            raise OSError("falhou")

    def release(self) -> None:
        self.log.append(f"release:{self.name}")
        if self.fail_release:
            raise OSError("não liberou")


def _install_native_doubles(
    monkeypatch: pytest.MonkeyPatch, log: list[str], *, initialized: bool = True
) -> None:
    fake = type("FakeComForRun", (FakeCom,), {"log": log, "fail_on": None, "fail_release": False})
    monkeypatch.setattr(pc_audio, "_Com", fake)
    monkeypatch.setattr(pc_audio, "_co_initialize", lambda: initialized)
    oledll = SimpleNamespace(
        ole32=SimpleNamespace(CoCreateInstance=lambda *args: log.append("create"))
    )
    windll = SimpleNamespace(ole32=SimpleNamespace(CoUninitialize=lambda: log.append("uninit")))
    monkeypatch.setattr(ctypes, "oledll", oledll, raising=False)
    monkeypatch.setattr(ctypes, "windll", windll, raising=False)


@windows_only
def test_opening_the_device_releases_in_reverse_order_and_then_undoes_the_com(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    log: list[str] = []
    _install_native_doubles(monkeypatch, log)
    with pc_audio._open_core_audio() as endpoint:
        assert isinstance(endpoint, pc_audio._CoreEndpoint)
        log.append("use")
    assert log == [
        "create",
        "new:com0",
        "call:com0:4",
        "new:com1",
        "call:com1:3",
        "new:com2",
        "use",
        "release:com2",
        "release:com1",
        "release:com0",
        "uninit",
    ]


@windows_only
def test_a_failure_halfway_releases_only_what_was_acquired(monkeypatch: pytest.MonkeyPatch) -> None:
    log: list[str] = []
    _install_native_doubles(monkeypatch, log)
    monkeypatch.setattr(pc_audio._Com, "fail_on", "com1", raising=False)
    with pytest.raises(OSError, match="falhou"), pc_audio._open_core_audio():
        pytest.fail("não podia entregar o dispositivo")
    # O dispositivo (com1) falhou ao ativar: os dois já criados saem, o volume nunca existiu.
    assert log[-3:] == ["release:com1", "release:com0", "uninit"]
    assert "new:com2" not in log


@windows_only
def test_a_failure_in_the_body_still_releases_everything(monkeypatch: pytest.MonkeyPatch) -> None:
    log: list[str] = []
    _install_native_doubles(monkeypatch, log)
    with pytest.raises(RuntimeError, match="no corpo"), pc_audio._open_core_audio():
        raise RuntimeError("erro no corpo")
    assert log[-4:] == ["release:com2", "release:com1", "release:com0", "uninit"]


@windows_only
def test_a_release_that_fails_does_not_hide_the_others_nor_the_com_cleanup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    log: list[str] = []
    _install_native_doubles(monkeypatch, log)
    monkeypatch.setattr(pc_audio._Com, "fail_release", True, raising=False)
    with pc_audio._open_core_audio():
        pass
    assert log[-4:] == ["release:com2", "release:com1", "release:com0", "uninit"]


@windows_only
def test_the_com_is_not_undone_when_the_thread_already_had_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    log: list[str] = []
    _install_native_doubles(monkeypatch, log, initialized=False)
    with pc_audio._open_core_audio():
        pass
    assert "uninit" not in log
    assert log[-1] == "release:com0"


@windows_only
def test_a_null_enumerator_from_the_system_is_refused_and_the_com_is_undone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    log: list[str] = []
    # Com o `_Com` real e o `CoCreateInstance` de mentira sem escrever, o ponteiro volta nulo.
    monkeypatch.setattr(pc_audio, "_co_initialize", lambda: True)
    monkeypatch.setattr(
        ctypes,
        "oledll",
        SimpleNamespace(ole32=SimpleNamespace(CoCreateInstance=lambda *args: None)),
        raising=False,
    )
    monkeypatch.setattr(
        ctypes,
        "windll",
        SimpleNamespace(ole32=SimpleNamespace(CoUninitialize=lambda: log.append("uninit"))),
        raising=False,
    )
    with pytest.raises(OSError, match="não entregou a interface"), pc_audio._open_core_audio():
        pytest.fail("não podia entregar o dispositivo")
    assert log == ["uninit"]


@pytest.mark.skipif(sys.platform == "win32", reason="fora do Windows o sistema recusa")
def test_outside_windows_every_operation_refuses_before_any_validation_matters() -> None:
    audio = WindowsPcAudio()
    with pytest.raises(PcUnsupported, match="só existe no Windows"):
        audio.set_muted(True)
