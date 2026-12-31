"""Consultas do alvo de uma entrada, com um Windows de mentira: o módulo é carregado do arquivo como
se estivesse no Windows, então os mesmos casos rodam no Linux e nenhuma janela real é tocada.
"""

import ctypes
import importlib.util
import sys
from dataclasses import dataclass, field
from pathlib import Path
from types import ModuleType, SimpleNamespace
from typing import Any

import pytest

from uniover_agent import adapters
from uniover_agent.adapters.pc_input_refusal import INTEGRITY_HIGH
from uniover_agent.adapters.pc_readings import PER_MONITOR_AWARE_V2
from uniover_agent.core.pc.absolute import MonitorArea

SOURCE = Path(adapters.__file__).with_name("pc_window_targets.py")
ACCESS_DENIED = 5
LIMITED_QUERY = 0x1000
MEDIUM = INTEGRITY_HIGH - 0x1000
OWN_PROCESS = -1
WINDOW, ROOT, PROCESS = 11, 22, 33
PID = 4321
PREVIOUS_CONTEXT = 7


@dataclass
class FakeWindows:
    """O que o Windows responde e o que o módulo pediu a ele."""

    foreground: int = WINDOW
    under_point: int = WINDOW
    root: int = ROOT
    pid: int = PID
    process: int = PROCESS
    image: str | None = r"C:\Apps\editor.exe"
    last_error: int = 0
    previous_context: int = PREVIOUS_CONTEXT
    target_level: int | None = MEDIUM
    own_level: int | None = MEDIUM
    point_error: Exception | None = None
    points: list[tuple[int, int]] = field(default_factory=list)
    opened: list[tuple[int, int]] = field(default_factory=list)
    closed: list[int] = field(default_factory=list)
    contexts: list[int] = field(default_factory=list)
    asked_pid_of: list[int] = field(default_factory=list)

    def user32(self) -> SimpleNamespace:
        def foreground_window() -> int:
            return self.foreground

        def thread_process_id(window: int, pid_ref: Any) -> int:
            self.asked_pid_of.append(window)
            pid_ref._obj.value = self.pid
            return 1

        def set_context(context: ctypes.c_void_p) -> int:
            self.contexts.append(context.value or 0)
            return self.previous_context

        def window_from_point(point: Any) -> int:
            if self.point_error:
                raise self.point_error
            self.points.append((point.x, point.y))
            return self.under_point

        def ancestor(_window: int, _flag: int) -> int:
            return self.root

        return SimpleNamespace(
            GetForegroundWindow=foreground_window,
            GetWindowThreadProcessId=thread_process_id,
            SetThreadDpiAwarenessContext=set_context,
            WindowFromPoint=window_from_point,
            GetAncestor=ancestor,
        )

    def kernel32(self) -> SimpleNamespace:
        def current_process() -> int:
            return OWN_PROCESS

        def open_process(access: int, _inherit: bool, pid: int) -> int:
            self.opened.append((access, pid))
            return self.process

        def close_handle(handle: int) -> int:
            self.closed.append(handle)
            return 1

        def image_name(_process: int, _flags: int, buffer: Any, _length: Any) -> int:
            if self.image is None:
                return 0
            buffer.value = self.image
            return 1

        return SimpleNamespace(
            GetCurrentProcess=current_process,
            OpenProcess=open_process,
            CloseHandle=close_handle,
            QueryFullProcessImageNameW=image_name,
        )

    def integrity(self, process: int) -> int | None:
        return self.own_level if process == OWN_PROCESS else self.target_level


def load(monkeypatch: pytest.MonkeyPatch, platform: str) -> ModuleType:
    """Uma cópia do módulo carregada em `platform`, fora de `sys.modules`."""
    spec = importlib.util.spec_from_file_location("window_targets_under_test", SOURCE)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    with monkeypatch.context() as patch:
        patch.setattr(sys, "platform", platform)
        spec.loader.exec_module(module)
    return module


@pytest.fixture
def windows() -> FakeWindows:
    return FakeWindows()


@pytest.fixture
def targets(monkeypatch: pytest.MonkeyPatch, windows: FakeWindows) -> ModuleType:
    dlls = {"user32": windows.user32(), "kernel32": windows.kernel32()}
    probes = SimpleNamespace(
        ERROR_ACCESS_DENIED=ACCESS_DENIED,
        PROCESS_QUERY_LIMITED_INFORMATION=LIMITED_QUERY,
        process_integrity=windows.integrity,
    )
    monkeypatch.setitem(sys.modules, "uniover_agent.adapters.pc_window_probes", probes)
    monkeypatch.setattr(ctypes, "WinDLL", lambda name, **_: dlls[name], raising=False)
    monkeypatch.setattr(ctypes, "get_last_error", lambda: windows.last_error, raising=False)
    return load(monkeypatch, "win32")


def test_foreground_image_returns_the_path_and_closes_the_process(
    targets: ModuleType, windows: FakeWindows
) -> None:
    assert targets.foreground_image() == r"C:\Apps\editor.exe"
    assert windows.asked_pid_of == [WINDOW]
    assert windows.opened == [(LIMITED_QUERY, PID)]
    assert windows.closed == [PROCESS]


@pytest.mark.parametrize(
    "missing", [{"foreground": 0}, {"pid": 0}, {"process": 0}], ids=["window", "pid", "access"]
)
def test_foreground_image_is_unknown_when_the_process_cannot_be_reached(
    targets: ModuleType, windows: FakeWindows, missing: dict[str, int]
) -> None:
    vars(windows).update(missing)

    assert targets.foreground_image() is None
    assert windows.closed == []


@pytest.mark.parametrize("image", [None, ""], ids=["query-fails", "empty-name"])
def test_foreground_image_without_a_name_still_closes_the_process(
    targets: ModuleType, windows: FakeWindows, image: str | None
) -> None:
    windows.image = image

    assert targets.foreground_image() is None
    assert windows.closed == [PROCESS]


@pytest.mark.parametrize(
    ("target", "own", "elevated"),
    [
        (INTEGRITY_HIGH, MEDIUM, True),
        (MEDIUM, MEDIUM, False),
        (MEDIUM, INTEGRITY_HIGH, False),
        (None, MEDIUM, False),
        (INTEGRITY_HIGH, None, False),
    ],
    ids=["above", "same", "below", "target-unknown", "own-unknown"],
)
def test_elevated_at_only_when_the_window_is_above_this_process(
    targets: ModuleType,
    windows: FakeWindows,
    target: int | None,
    own: int | None,
    elevated: bool,
) -> None:
    windows.target_level, windows.own_level = target, own

    assert targets.elevated_at(-1920, 40) is elevated
    assert windows.points == [(-1920, 40)]
    assert windows.asked_pid_of == [ROOT]
    assert windows.closed == [PROCESS]


@pytest.mark.parametrize(
    ("error", "own", "elevated"),
    [(ACCESS_DENIED, MEDIUM, True), (ACCESS_DENIED, INTEGRITY_HIGH, False), (87, MEDIUM, False)],
    ids=["denied", "denied-but-already-high", "other-error"],
)
def test_elevated_at_reads_a_refused_open_as_high_only_when_denied(
    targets: ModuleType, windows: FakeWindows, error: int, own: int, elevated: bool
) -> None:
    windows.process, windows.last_error, windows.own_level = 0, error, own

    assert targets.elevated_at(1, 2) is elevated
    assert windows.closed == []


@pytest.mark.parametrize(
    "missing", [{"under_point": 0}, {"root": 0}, {"pid": 0}], ids=["window", "root", "pid"]
)
def test_elevated_at_is_false_without_a_process_under_the_point(
    targets: ModuleType, windows: FakeWindows, missing: dict[str, int]
) -> None:
    vars(windows).update(missing)

    assert targets.elevated_at(1, 2) is False
    assert windows.opened == []


@pytest.mark.parametrize(
    ("previous", "contexts"),
    [
        (PREVIOUS_CONTEXT, [PER_MONITOR_AWARE_V2, PREVIOUS_CONTEXT]),
        (0, [PER_MONITOR_AWARE_V2]),
    ],
    ids=["restored", "nothing-to-restore"],
)
def test_elevated_at_looks_in_physical_pixels_and_restores_the_context_on_error(
    targets: ModuleType, windows: FakeWindows, previous: int, contexts: list[int]
) -> None:
    windows.previous_context = previous
    windows.point_error = OSError("no desktop")

    with pytest.raises(OSError, match="no desktop"):
        targets.elevated_at(1, 2)

    # O contexto viaja como ponteiro: compara pelo mesmo formato.
    assert windows.contexts == [ctypes.c_void_p(value).value for value in contexts]


def test_read_layout_reads_the_monitors_under_the_per_monitor_context(
    targets: ModuleType, windows: FakeWindows, monkeypatch: pytest.MonkeyPatch
) -> None:
    monitor = SimpleNamespace(id=2, left=-1280, top=0, width=1280, height=1024)
    screen = SimpleNamespace(list_monitors=lambda: [monitor])
    monkeypatch.setitem(sys.modules, "uniover_agent.adapters.pc_screen_monitors", screen)

    assert targets.read_layout() == [MonitorArea(2, -1280, 0, 1280, 1024)]
    assert windows.contexts == [
        ctypes.c_void_p(PER_MONITOR_AWARE_V2).value,
        PREVIOUS_CONTEXT,
    ]


def test_other_systems_get_no_lookups(monkeypatch: pytest.MonkeyPatch) -> None:
    module = load(monkeypatch, "linux")

    for name in ("foreground_image", "elevated_at", "read_layout"):
        assert not hasattr(module, name)
