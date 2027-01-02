"""Ancestrais, tabela de processos e vigias declarados em `windows_scheduling`.

Nada aqui toca num processo de verdade: o kernel32 e o ntdll são de mentira.
"""

import ctypes
from typing import Any

import pytest

from tests.support_scheduling import _FakeDll, _windows
from uniover_agent.adapters import windows_scheduling as ws

# ---- `walk_ancestors` --------------------------------------------------------------------------


def test_an_empty_table_or_an_unknown_start_has_no_ancestors() -> None:
    assert ws.walk_ancestors({}, 1) == []
    assert ws.walk_ancestors({2: (3, "powershell.exe"), 3: (0, "powershell.exe")}, 1) == []


def test_the_start_process_is_never_its_own_ancestor() -> None:
    # Mesmo sendo um PowerShell: só os pais contam.
    table = {1: (2, "powershell.exe"), 2: (0, "explorer.exe")}
    assert ws.walk_ancestors(table, 1) == []


def test_a_process_that_is_its_own_parent_ends_the_walk() -> None:
    assert ws.walk_ancestors({1: (1, "powershell.exe")}, 1) == []


def test_the_walk_is_limited_to_eight_steps() -> None:
    table = {pid: (pid + 1, "pwsh.exe") for pid in range(1, 30)}
    table[30] = (0, "pwsh.exe")
    assert ws.walk_ancestors(table, 1) == list(range(2, 10))


def test_the_walk_still_reaches_a_supervisor_exactly_eight_steps_up() -> None:
    table = {pid: (pid + 1, "python.exe") for pid in range(1, 9)}
    table[9] = (10, "powershell.exe")
    table[10] = (0, "powershell.exe")
    assert ws.walk_ancestors(table, 1) == [9, 10][:1]


def test_the_image_match_ignores_case_and_accepts_a_custom_set() -> None:
    table = {1: (2, "python.exe"), 2: (3, "PWSH.EXE"), 3: (4, "Cmd.exe"), 4: (0, "wscript.exe")}
    assert ws.walk_ancestors(table, 1) == [2]
    assert ws.walk_ancestors(table, 1, frozenset({"cmd.exe"})) == [3]
    assert ws.walk_ancestors(table, 1, frozenset()) == []


def test_a_powershell_name_with_a_path_or_a_suffix_is_not_a_supervisor() -> None:
    table = {
        1: (2, "python.exe"),
        2: (3, "powershell_ise.exe"),
        3: (4, "powershell"),
        4: (0, "mypowershell.exe"),
    }
    assert ws.walk_ancestors(table, 1) == []


# ---- `process_table` ---------------------------------------------------------------------------


def _toolhelp(
    entries: list[tuple[int, int, str]], snapshot: int = 4000, first_ok: bool = True
) -> _FakeDll:
    queue = iter(entries)
    sizes: list[int] = []

    def fill(reference: Any) -> int:
        try:
            pid, parent, image = next(queue)
        except StopIteration:
            return 0
        entry = reference._obj
        sizes.append(int(entry.dwSize))
        entry.th32ProcessID = pid
        entry.th32ParentProcessID = parent
        entry.szExeFile = image
        return 1

    dll = _FakeDll(
        CreateToolhelp32Snapshot=lambda flags, pid: snapshot,
        Process32FirstW=lambda handle, reference: fill(reference) if first_ok else 0,
        Process32NextW=lambda handle, reference: fill(reference),
    )
    dll.sizes = sizes  # type: ignore[attr-defined]
    return dll


def test_the_process_table_maps_pid_to_parent_and_image(monkeypatch: pytest.MonkeyPatch) -> None:
    kernel32 = _toolhelp([(4, 0, "System"), (10, 4, "PowerShell.EXE"), (11, 10, "python.exe")])
    _windows(monkeypatch, kernel32)
    assert ws.process_table() == {
        4: (0, "System"),
        10: (4, "PowerShell.EXE"),
        11: (10, "python.exe"),
    }
    # Só processos (0x2) e a estrutura anunciada com o próprio tamanho; o snapshot é fechado.
    assert kernel32.called("CreateToolhelp32Snapshot") == [(0x2, 0)]
    sizes: Any = kernel32.sizes
    assert sizes[0] > 0
    assert kernel32.called("CloseHandle") == [(4000,)]


def test_the_process_table_with_a_single_process(monkeypatch: pytest.MonkeyPatch) -> None:
    _windows(monkeypatch, _toolhelp([(7, 0, "solo.exe")]))
    assert ws.process_table() == {7: (0, "solo.exe")}


def test_an_empty_first_page_gives_an_empty_table_and_closes_the_snapshot(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kernel32 = _toolhelp([], first_ok=False)
    _windows(monkeypatch, kernel32)
    assert ws.process_table() == {}
    assert kernel32.called("CloseHandle") == [(4000,)]


def test_a_null_or_invalid_snapshot_gives_an_empty_table_without_closing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    invalid = ctypes.c_void_p(-1).value
    assert invalid is not None
    for snapshot in (0, invalid):
        kernel32 = _toolhelp([(1, 0, "a.exe")], snapshot=snapshot)
        _windows(monkeypatch, kernel32)
        assert ws.process_table() == {}
        assert kernel32.called("Process32FirstW") == []
        assert kernel32.called("CloseHandle") == []


def test_the_snapshot_is_closed_if_the_walk_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    kernel32 = _toolhelp([(1, 0, "a.exe")])

    def broken(handle: Any, reference: Any) -> int:
        raise OSError("falha na enumeração")

    kernel32.impl["Process32NextW"] = broken
    _windows(monkeypatch, kernel32)
    with pytest.raises(OSError, match="falha na enumeração"):
        ws.process_table()
    assert kernel32.called("CloseHandle") == [(4000,)]


# ---- `declared_watchers` -----------------------------------------------------------------------


@pytest.mark.parametrize(
    "value",
    ["", "   ", ":", "1:", ":1", "1:2:3", "-1:2", "1:-2", "1 :2", "1: 2", "a:b", "1;2", "1:2x"],
)
def test_a_malformed_declaration_declares_nobody(value: str) -> None:
    assert ws.declared_watchers({"UNIOVER_LAUNCHER_PROCESS": value}) == {}
    assert ws.declared_watchers({"UNIOVER_SUPERVISOR_PROCESS": value}) == {}


def test_a_declaration_with_surrounding_whitespace_and_newlines_is_accepted() -> None:
    environ = {"UNIOVER_LAUNCHER_PROCESS": "\r\n 12:34\t\n"}
    assert ws.declared_watchers(environ) == {12: 34}


def test_a_pid_declared_by_both_keeps_the_supervisor_time() -> None:
    # A segunda variável da lista (o supervisor) sobrescreve a primeira para o mesmo pid.
    environ = {"UNIOVER_LAUNCHER_PROCESS": "5:100", "UNIOVER_SUPERVISOR_PROCESS": "5:200"}
    assert ws.declared_watchers(environ) == {5: 200}


def test_a_bad_variable_does_not_hide_the_good_one() -> None:
    environ = {"UNIOVER_LAUNCHER_PROCESS": "lixo", "UNIOVER_SUPERVISOR_PROCESS": "8:9"}
    assert ws.declared_watchers(environ) == {8: 9}


def test_other_variables_are_ignored_and_leading_zeros_are_numbers() -> None:
    environ = {"OUTRA": "1:2", "UNIOVER_LAUNCHER_PROCESS": "007:0010"}
    assert ws.declared_watchers(environ) == {7: 10}
