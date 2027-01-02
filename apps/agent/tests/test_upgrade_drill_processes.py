"""O ensaio de atualização: quais processos e janelas são dele, e nunca os do dono."""

import pytest

from tests.upgrade_drill_shared import drill, proc


@pytest.mark.parametrize(
    ("name", "cmd", "expected"),
    [
        ("powershell.exe", r"powershell.exe -File C:\x\UniOver\launcher.ps1", "launcher"),
        (
            "powershell.exe",
            r"powershell.exe -File C:\x\UniOver\app\tools\run-agent.ps1",
            "supervisor",
        ),
        ("uv.exe", r'uv.exe run --project "C:\x\app" uniover-agent run', "agent"),
        ("uniover-agent.exe", r'"C:\x\venv\Scripts\uniover-agent.exe" tray', "tray"),
        ("python.exe", r'"C:\x\python.exe" "C:\x\Scripts\uniover-agent.exe" run', "agent"),
        ("uv.exe", r'uv.exe run --project "C:\x\app" uniover-agent self-update', "update"),
        ("conhost.exe", r"\??\C:\Windows\system32\conhost.exe 0x4", "other"),
    ],
)
def test_the_role_of_each_process(name: str, cmd: str, expected: str) -> None:
    assert drill.role(proc(1, 0, name, cmd)) == expected


def test_the_tracker_takes_the_root_folder_and_its_descendants_but_never_the_real_install() -> None:
    root, real = r"C:\t\ud1", r"C:\u\AppData\Local\UniOver"
    procs = [
        proc(10, 1, "powershell.exe", rf"powershell.exe -File {root}\L\UniOver\launcher.ps1"),
        proc(11, 10, "powershell.exe", "powershell.exe -File outro.ps1"),
        proc(12, 11, "python.exe", "python.exe"),
        proc(20, 1, "uv.exe", rf'uv.exe run --project "{root}\L\UniOver\app"'),
        proc(30, 1, "uv.exe", rf'uv.exe run --project "{real}\app" uniover-agent run'),
        proc(31, 30, "python.exe", "python.exe filho do real"),
        proc(40, 1, "notepad.exe", "notepad.exe"),
        proc(50, 10, "python.exe", "python.exe do proprio ensaio"),
    ]
    tracker = drill.Tracker(root, real, protected={50})
    assert [p.pid for p in tracker.current(procs)] == [10, 11, 12, 20]


def test_the_tracker_ignores_a_process_that_is_not_a_descendant() -> None:
    tracker = drill.Tracker(r"C:\t\ud1", r"C:\real")
    procs = [proc(10, 1, "powershell.exe", "x launcher.ps1"), proc(60, 99, "x.exe", "x.exe")]
    assert tracker.current(procs) == []


def test_the_tracker_never_includes_system_or_old_or_reused_processes() -> None:
    root = r"C:\t\ud1"
    procs = [
        proc(0, 0, "System Idle Process", "", created=1, session=0),
        proc(4, 0, "System", "", created=1, session=0),
        proc(8, 0, "smss.exe", "", created=101, session=0),
        proc(10, 1, "powershell.exe", f"{root}\\launcher.ps1", created=99),
        proc(11, 10, "python.exe", "python.exe", created=100),
        proc(20, 1, "powershell.exe", f"{root}\\launcher.ps1", created=100),
        proc(21, 20, "python.exe", "python.exe", created=101),
        proc(22, 20, "python.exe", "python.exe", created=99),
    ]
    tracker = drill.Tracker(root, r"C:\real", started=100)
    assert [p.pid for p in tracker.current(procs)] == [20, 21]


T0 = 100_000_000_000  # início do ensaio, em FILETIME


def test_a_process_whose_dead_parent_pid_was_reused_by_the_drill_is_not_the_drills() -> None:
    # O Command Palette do dono nasceu antes do ensaio e seu pai (PID 10680) morreu; depois o
    # Windows deu o PID 10680 a um processo do ensaio. Pela tabela de PID/pai, parecia filho dele.
    table = {
        10680: (1, "powershell.exe", T0 + 5_000_000),  # o PID reaproveitado, já do ensaio
        4772: (10680, "microsoft.cmdpal.ui.exe", T0 - 9_000_000_000),  # do dono, anterior
    }
    assert drill.drill_pids(table, {(10680, T0 + 5_000_000)}, T0) == {10680}
    # Mesmo que o dono abra o programa depois do início, o pai ainda é mais novo que o filho.
    table[4772] = (10680, "microsoft.cmdpal.ui.exe", T0 + 1_000_000)
    assert drill.drill_pids(table, {(10680, T0 + 5_000_000)}, T0) == {10680}


def test_the_agent_supervisor_and_launcher_descendants_are_still_the_drills() -> None:
    table = {
        10: (1, "powershell.exe", T0 + 1_000),  # lançador, achado pelo rastreador
        11: (10, "powershell.exe", T0 + 2_000),  # supervisor
        12: (11, "python.exe", T0 + 3_000),  # agente
        13: (12, "conhost.exe", T0 + 4_000),
        40: (1, "notepad.exe", T0 + 2_500),  # de fora
    }
    assert drill.drill_pids(table, {(10, T0 + 1_000)}, T0) == {10, 11, 12, 13}


def test_a_seed_is_matched_by_pid_and_creation_and_tolerates_the_cim_rounding() -> None:
    table = {10: (1, "powershell.exe", T0 + 1_005)}
    assert drill.drill_pids(table, {(10, T0 + 1_000)}, T0) == {10}  # 0,5 µs de arredondamento
    # Outro processo com o mesmo PID, criado bem depois, não é o semente.
    assert drill.drill_pids(table, {(10, T0 - 50_000_000)}, T0) == set()
    # Sem como ler a criação, nada é presumido.
    assert drill.drill_pids({10: (1, "powershell.exe", 0)}, {(10, T0 + 1_000)}, T0) == set()


def test_a_child_older_than_the_drill_is_never_adopted_even_by_a_live_parent() -> None:
    table = {
        10: (1, "powershell.exe", T0 + 1_000),
        11: (10, "python.exe", T0 - 1),  # anterior ao ensaio: só pode ser de outro
    }
    assert drill.drill_pids(table, {(10, T0 + 1_000)}, T0) == {10}


def test_a_live_child_of_a_tracked_parent_that_already_exited_is_still_the_drills() -> None:
    # O lançador abre o beacon (powershell escondido) com Process.Start e sai.
    seeds = {(10, T0 + 10_000_000)}
    child = {20: (10, "powershell.exe", T0 + 30_000_000)}
    assert drill.drill_pids(child, seeds, T0) == {20}
    # O PID do pai agora é de outro processo vivo, nascido depois do filho: o filho segue do ensaio.
    reused_later = {**child, 10: (1, "notepad.exe", T0 + 90_000_000)}
    assert drill.drill_pids(reused_later, seeds, T0) == {20}
    # O novo dono nasceu antes do filho: o filho é de outro programa.
    reused_earlier = {**child, 10: (1, "notepad.exe", T0 + 20_000_000)}
    assert drill.drill_pids(reused_earlier, seeds, T0) == set()
    # Filho nascido antes do pai, ou antes do ensaio, nunca é adotado.
    assert drill.drill_pids({20: (10, "x.exe", T0 + 5_000_000)}, seeds, T0) == set()
    assert drill.drill_pids({20: (10, "x.exe", T0 - 1)}, {(10, T0 - 50_000_000)}, T0) == set()


def test_a_child_of_an_exited_tracked_parent_takes_its_own_descendants_along() -> None:
    table = {
        20: (10, "powershell.exe", T0 + 3_000),
        21: (20, "conhost.exe", T0 + 4_000),
    }
    assert drill.drill_pids(table, {(10, T0 + 1_000)}, T0) == {20, 21}


def test_the_window_watch_flags_a_window_of_the_beacon_whose_launcher_already_exited(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    table = {20: (10, "powershell.exe", T0 + 3_000)}  # o lançador (PID 10) não existe mais
    monkeypatch.setattr(drill, "visible_windows", lambda: [])
    watch = drill.WindowWatch(T0)
    watch.track({(10, T0 + 1_000)})
    watch.track(set())  # o rastreador já não o vê vivo; a lembrança fica
    monkeypatch.setattr(drill, "process_table", lambda: table)
    monkeypatch.setattr(drill, "visible_windows", lambda: [(1, 20, "ConsoleWindowClass", "beacon")])
    watch.sample()
    assert watch.offenders == {(20, "ConsoleWindowClass", "beacon"): "powershell.exe"}
    assert watch.lost_reference == []


def test_the_watch_records_a_lost_reference_only_when_tracked_pids_exist_without_a_match(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(drill, "visible_windows", lambda: [])
    watch = drill.WindowWatch(T0)
    watch.track({(10, T0 + 1_000)})
    monkeypatch.setattr(drill, "process_table", lambda: {10: (1, "powershell.exe", T0 + 1_001)})
    watch.sample()
    assert watch.lost_reference == []  # casou
    monkeypatch.setattr(drill, "process_table", lambda: {})
    watch.sample()
    assert watch.lost_reference == []  # saiu: não é perda de referência
    reused = {10: (1, "notepad.exe", T0 + 90_000_000)}
    monkeypatch.setattr(drill, "process_table", lambda: reused)
    watch.sample()  # o PID foi reaproveitado por um processo mais novo: o rastreado saiu
    assert watch.lost_reference == []
    monkeypatch.setattr(drill, "process_table", lambda: {10: (1, "powershell.exe", 0)})
    for _ in range(drill.LOST_REFERENCE_SAMPLES):  # o PID existe, mas a criação segue ilegível
        assert watch.lost_reference == []
        watch.sample()
    assert len(watch.lost_reference) == 1
    assert "pid 10" in watch.lost_reference[0]


def test_a_process_that_exits_during_a_sample_is_not_a_lost_reference(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(drill, "visible_windows", lambda: [])
    watch = drill.WindowWatch(T0)
    watch.track({(10, T0 + 1_000)})
    unreadable = {10: (1, "powershell.exe", 0)}
    for table in (unreadable, {}, unreadable, {}, unreadable, {}):
        monkeypatch.setattr(drill, "process_table", lambda table=table: table)
        watch.sample()
    assert watch.lost_reference == []


def test_the_window_watch_flags_the_supervisor_window_but_not_the_owners_program(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    table = {
        10680: (1, "powershell.exe", T0 + 5_000_000),
        11: (10680, "powershell.exe", T0 + 6_000_000),  # supervisor do ensaio
        4772: (10680, "microsoft.cmdpal.ui.exe", T0 - 9_000_000_000),
    }
    windows = [
        (1, 11, "ConsoleWindowClass", "supervisor"),
        (2, 4772, "WinUIDesktopWin32WindowClass", "Paleta de Comandos"),
    ]
    monkeypatch.setattr(drill, "visible_windows", lambda: [])
    watch = drill.WindowWatch(T0)
    watch.seeds = {(10680, T0 + 5_000_000)}
    monkeypatch.setattr(drill, "process_table", lambda: table)
    monkeypatch.setattr(drill, "visible_windows", lambda: windows)
    watch.sample()
    assert watch.offenders == {(11, "ConsoleWindowClass", "supervisor"): "powershell.exe"}
    assert watch.suspects == {}
