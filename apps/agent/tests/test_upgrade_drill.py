"""O ensaio de atualização: pacote da candidata, isolamento e apoio no processo filho."""

import argparse
import importlib.util
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path
from types import ModuleType, SimpleNamespace

import httpx
import pytest

from uniover_agent.adapters import pc_windows, self_update
from uniover_agent.adapters.self_update import extract_agent
from uniover_agent.composition import pc as pc_composition

TOOLS = Path(__file__).resolve().parents[1] / "tools"
POWERSHELL = os.path.join(
    os.environ["SystemRoot"], "System32", "WindowsPowerShell", "v1.0", "powershell.exe"
)


def load(name: str, path: Path) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


drill = load("upgrade_drill", TOOLS / "upgrade_drill.py")

FILES = {
    "apps/agent/pyproject.toml": b"[project]\n",
    "apps/agent/tools/run-agent.ps1": b"# supervisor\n",
    "apps/agent/tools/launcher.ps1": b"# lancador\n",
    drill.MAIN_REL: b"print('oi')\n",
}


def test_offline_trial_restores_the_base_offer_before_normal_network_returns(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rehearsal = drill.Drill(argparse.Namespace())
    rehearsal.root = tmp_path
    rehearsal.env = {"UNIOVER_UPDATE_SOURCE_URL": "local-test"}
    base_sha, offline_sha = "a" * 40, "b" * 40
    rehearsal.feed.offer(base_sha, None)
    monkeypatch.setattr(rehearsal, "version", lambda: base_sha)
    monkeypatch.setattr(rehearsal, "stop_everything", lambda: True)
    monkeypatch.setattr(rehearsal, "wait_ready", lambda: True)

    def offer(_label: str, _files: dict[str, bytes], sha: str, **_kwargs: object) -> bool:
        rehearsal.feed.offer(sha, b"candidate")
        return True

    monkeypatch.setattr(rehearsal, "offer", offer)
    assert rehearsal.refused_without_the_index(FILES, offline_sha)
    assert rehearsal.feed.sha == base_sha
    assert rehearsal.env == {"UNIOVER_UPDATE_SOURCE_URL": "local-test"}


def test_the_candidate_zip_is_shaped_like_the_github_zip(tmp_path: Path) -> None:
    sha = drill.fake_sha(FILES, "candidate")
    archive = tmp_path / "candidate.zip"
    archive.write_bytes(drill.zip_bytes(FILES, sha))
    destination = tmp_path / "app"
    destination.mkdir()
    extract_agent(archive, destination)
    assert (destination / "pyproject.toml").is_file()
    assert (destination / "tools" / "run-agent.ps1").is_file()
    assert (destination / "tools" / "launcher.ps1").is_file()
    assert (destination / "src" / "uniover_agent" / "main.py").read_bytes() == b"print('oi')\n"


def test_the_local_working_tree_packages_with_the_agent_the_icon_and_the_scripts(
    tmp_path: Path,
) -> None:
    try:
        files = drill.working_tree_files()
    except OSError, subprocess.CalledProcessError:
        pytest.skip("sem git ou fora de um repositório")
    assert drill.ICON_REL in files
    assert "apps/agent/tools/run-agent.ps1" in files
    assert "apps/agent/tools/upgrade_drill.py" in files
    assert not any("/.venv/" in name or "__pycache__" in name for name in files)
    archive = tmp_path / "tree.zip"
    archive.write_bytes(drill.zip_bytes(files, drill.fake_sha(files, "candidate")))
    destination = tmp_path / "app"
    destination.mkdir()
    extract_agent(archive, destination)
    assert (destination / "tools" / "launcher.ps1").is_file()
    assert (destination / "assets" / "uniover.ico").is_file()


def test_a_committed_tree_packages_like_the_working_tree(tmp_path: Path) -> None:
    try:
        files = drill.ref_files("HEAD")
    except OSError, subprocess.CalledProcessError:
        pytest.skip("sem git ou fora de um repositório")
    assert drill.ICON_REL in files
    assert "apps/agent/tools/run-agent.ps1" in files
    archive = tmp_path / "ref.zip"
    archive.write_bytes(drill.zip_bytes(files, drill.fake_sha(files, "candidate")))
    destination = tmp_path / "app"
    destination.mkdir()
    extract_agent(archive, destination)
    assert (destination / "tools" / "launcher.ps1").is_file()
    assert (destination / "tools" / "run-agent.ps1").is_file()


def test_each_next_candidate_changes_the_agent_files() -> None:
    """The agent skips a commit with the files already in use, so every step needs its own."""
    first = drill.next_variant(FILES)
    second = drill.next_variant(first)
    listings = {drill.tree_listing(files) for files in (FILES, first, second)}
    assert len(listings) == 3


def test_the_variants_have_other_contents_and_other_shas() -> None:
    nxt, broken = drill.next_variant(FILES), drill.broken_variant(FILES)
    shas = {
        drill.fake_sha(FILES, "candidate"),
        drill.fake_sha(nxt, "next"),
        drill.fake_sha(broken, "broken"),
    }
    assert len(shas) == 3
    assert all(drill.SHA.fullmatch(sha) for sha in shas)
    assert drill.fake_sha(FILES, "candidate") == drill.fake_sha(dict(FILES), "candidate")
    assert "apps/agent/DRILL-NEXT.txt" in nxt
    assert broken[drill.MAIN_REL].startswith(FILES[drill.MAIN_REL])
    assert b"raise RuntimeError" in broken[drill.MAIN_REL]
    assert {k: v for k, v in broken.items() if k != drill.MAIN_REL} == {
        k: v for k, v in FILES.items() if k != drill.MAIN_REL
    }


def test_the_sync_failure_wrapper_fails_only_the_first_three_syncs(tmp_path: Path) -> None:
    wrapper = drill.sync_failure_wrapper()
    assert wrapper.isascii()
    assert 'if /I not "%~1"=="sync" goto real_uv' in wrapper
    assert 'if /I "%~3"=="%UNIOVER_DRILL_APP%" goto fail_sync' in wrapper
    assert 'if /I "%~4"=="%UNIOVER_DRILL_APP%" goto fail_sync' in wrapper
    assert "if %count% LEQ 3 exit /b 1" in wrapper
    assert '"%UNIOVER_DRILL_REAL_UV%" %*' in wrapper
    fake = tmp_path / "uv.cmd"
    fake.write_text(wrapper, encoding="ascii")
    real = tmp_path / "real-uv.cmd"
    real.write_text("@echo off\r\nexit /b 0\r\n", encoding="ascii")
    app = tmp_path / "app"
    counter = tmp_path / "sync-count.txt"
    env = {
        **os.environ,
        "UNIOVER_DRILL_APP": str(app),
        "UNIOVER_DRILL_SYNC_COUNT": str(counter),
        "UNIOVER_DRILL_REAL_UV": str(real),
    }

    def call(project: Path, frozen: bool = True) -> int:
        arguments = (
            ["sync", "--frozen", "--project", str(project)]
            if frozen
            else ["sync", "--project", str(project), "--quiet"]
        )
        done = subprocess.run(  # noqa: S603 - wrapper isolado na pasta temporaria do teste
            [
                os.environ["ComSpec"],
                "/d",
                "/c",
                str(fake),
                *arguments,
            ],
            env=env,
            check=False,
            capture_output=True,
            timeout=10,
        )
        return done.returncode

    assert call(tmp_path / "another-app") == 0
    assert not counter.exists()
    assert [call(app) for _ in range(4)] == [1, 1, 1, 0]
    assert counter.read_text(encoding="ascii").strip() == "4"
    counter.unlink()
    assert [call(app, frozen=False) for _ in range(4)] == [1, 1, 1, 0]


def test_the_offline_index_environment_forbids_downloads_and_hides_the_cache(
    tmp_path: Path,
) -> None:
    environment = drill.offline_index_env(tmp_path)
    assert environment["UV_OFFLINE"] == "1"
    # Cache vazio e dentro da pasta do ensaio: nada da instalação real nem do cache de quem roda.
    assert Path(environment["UV_CACHE_DIR"]).is_relative_to(tmp_path)
    assert not Path(environment["UV_CACHE_DIR"]).exists()


def test_the_offline_variant_is_another_commit_with_the_same_dependencies() -> None:
    offline = drill.offline_variant(FILES)
    assert drill.fake_sha(offline, "offline") != drill.fake_sha(FILES, "candidate")
    assert {k: v for k, v in offline.items() if k != "apps/agent/DRILL-OFFLINE.txt"} == FILES


def test_the_lock_packages_are_read_from_the_top_level_entries_only() -> None:
    lock = (
        b'version = 1\n\n[[package]]\nname = "zeroconf"\nversion = "1"\n'
        b'dependencies = [\n    { name = "ifaddr" },\n]\n\n'
        b'[[package]]\nname = "ifaddr"\nversion = "2"\n'
    )
    assert drill.lock_packages(lock) == {"zeroconf", "ifaddr"}


def proc(  # noqa: PLR0913 - horario e sessao por nome, so nos casos que importam
    pid: int, ppid: int, name: str, cmd: str, *, created: int = 100, session: int = 1
) -> object:
    return drill.Proc(pid, ppid, name, "", cmd, created, session)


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


def test_the_child_environment_points_everything_at_the_temporary_folder(tmp_path: Path) -> None:
    base = {
        "LOCALAPPDATA": r"C:\real\Local",
        "APPDATA": r"C:\real\Roaming",
        "USERPROFILE": r"C:\real",
        "UNIOVER_CONFIG_FILE": r"C:\real\agent.toml",
        "UV_PROJECT_ENVIRONMENT": r"C:\real\venv",
        "UV_OFFLINE": "1",
        "PYTHONPATH": r"C:\lixo",
        "VIRTUAL_ENV": str(tmp_path / ".venv"),
        "PATH": os.pathsep.join([str(tmp_path / ".venv" / "Scripts"), r"C:\Windows"]),
    }
    env = drill.build_env(
        base,
        root=tmp_path / "ud1",
        port=4321,
        uv_dir=r"C:\uv",
        uv_cache=r"C:\cache",
        uv_python=r"C:\py",
        support=tmp_path / "support",
    )
    for name in ("LOCALAPPDATA", "APPDATA", "USERPROFILE", "TEMP", "TMP"):
        assert Path(env[name]).is_relative_to(tmp_path / "ud1"), name
    assert "UNIOVER_CONFIG_FILE" not in env
    assert "UV_PROJECT_ENVIRONMENT" not in env
    assert "VIRTUAL_ENV" not in env
    assert "UV_OFFLINE" not in env
    assert env["PYTHONPATH"] == str(tmp_path / "support")
    assert env["PYTHON_KEYRING_BACKEND"] == "drill_keyring.DrillKeyring"
    assert (env["UNIOVER_UPDATE_DRILL"], env["UNIOVER_UPDATE_SOURCE_URL"]) == (
        "1",
        "http://127.0.0.1:4321",
    )
    # The phases swap many times in minutes: the daily limit must not decide any of them.
    assert env["UNIOVER_UPDATE_MIN_INTERVAL_SECONDS"] == "0"
    assert env["UV_CACHE_DIR"] == r"C:\cache"
    assert env["PATH"].split(os.pathsep) == [r"C:\uv", r"C:\Windows"]
    assert base["LOCALAPPDATA"] == r"C:\real\Local"  # o ambiente de quem chama não é alterado


def test_the_broken_candidate_is_checked_before_the_offline_index_scenario(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    events: list[str] = []
    cut: list[str] = []
    offered: dict[str, str] = {}
    run_agent = "apps/agent/tools/run-agent.ps1"
    files = {**FILES, run_agent: b"$command = 'uv run uniover-agent run'\n"}

    class FakeDrill:
        def __init__(self, _args: object) -> None:
            self.verdict = drill.Verdict()
            self.base = tmp_path
            self.gateway = SimpleNamespace(handover_supported=True)

        def real_fingerprint(self) -> dict[str, object]:
            return {"processos reais": []}

        def prepare(self, _base_sha: str) -> None:
            events.append("prepare")

        def install_base(self, _base_sha: str) -> bool:
            return True

        def preflight(self, _base_sha: str) -> bool:
            return True

        def wait_ready(self) -> bool:
            return True

        def offer(self, label: str, _files: object, sha: str, **_kwargs: object) -> bool:
            offered[label.split(" ", maxsplit=1)[0]] = sha
            # As trocas comuns (e a recusa) rodam com uma API que NÃO sabe a passagem.
            assert not self.gateway.handover_supported, label
            events.append(label)
            return True

        def refused_without_the_index(self, *_args: object) -> bool:
            events.append("sem indice")
            return True

        def recover_interrupted_swap(self, _sha: str) -> bool:
            events.append("queda entre as renomeacoes")
            return True

        def refused_when_the_tree_differs(self, *_args: object) -> bool:
            events.append("arvore adulterada")
            return True

        def refused_when_the_download_is_cut(self, _files: object, sha: str) -> bool:
            events.append("download cortado")
            cut.append(sha)
            return True

        def offer_handover(self, label: str, *_args: object) -> bool:
            # A passagem sem queda liga a API que a sabe (e as fases comuns a desligam de novo).
            self.gateway.handover_supported = True
            events.append(label)
            return True

        def rollback_after_sync_failure(self, _sha: str) -> bool:
            return True

        def stuck_update_is_interrupted(self) -> bool:
            events.append("atualizacao presa")
            return True

        def rollback_after_crash(self, files: dict[str, bytes], _sha: str) -> bool:
            assert b"uniover-agent inexistente'" in files[run_agent]
            events.append("quedas depois da troca")
            return True

        def windows_check(self) -> None:
            return None

        def keep_evidence(self) -> None:
            raise AssertionError("o ensaio falso nao deveria reprovar")

        def cleanup(self) -> None:
            return None

    monkeypatch.setattr(drill, "Drill", FakeDrill)
    monkeypatch.setattr(drill, "resolve_base", lambda _requested: "b" * 40)
    monkeypatch.setattr(drill, "working_tree_files", lambda: dict(files))
    monkeypatch.setattr(drill, "ref_files", lambda _ref: {})
    monkeypatch.setattr(drill, "say", lambda _text="": None)
    monkeypatch.setattr(drill, "wait_until", lambda *_args, **_kwargs: True)
    monkeypatch.setattr(drill.os, "name", "nt")

    assert drill.main([]) == 0
    broken = events.index("A. candidata quebrada (recusa, a base segue)")
    # Logo depois da recusa por código quebrado e antes de qualquer troca de versão.
    assert events.index("sem indice") == broken + 1
    assert events.index("sem indice") < events.index("B. base -> candidata")
    # A queda entre as renomeações é da troca clássica (a da base para a candidata): vem logo
    # depois dela e antes do primeiro ponteiro; a passagem sem queda vem depois da troca de reserva.
    # O pacote adulterado e recusado logo depois, ja com o codigo da candidata (a conferencia da
    # arvore e dela).
    names = [
        name
        for name in events
        if name.startswith(("B.", "C.", "C2.")) or name.split(" ")[0] in {"queda", "arvore"}
    ]
    assert [name.split(" ")[0] for name in names] == ["B.", "queda", "arvore", "C.", "C2."]
    # O download cortado e o do mesmo commit que a troca C instala: a falha nao o bloqueia.
    assert events.index("download cortado") == events.index("arvore adulterada") + 1
    assert cut == [offered["C."]]
    # A versao que cai fica por ultimo: ela deixa um commit bloqueado na instalacao do ensaio.
    assert events[-2:] == ["atualizacao presa", "quedas depois da troca"]


@pytest.mark.parametrize(
    ("pointer_in_use", "expected"),
    [(True, "pointer"), (False, "classic")],
    ids=["pointer", "classic"],
)
def test_the_interrupted_swap_phase_follows_how_the_base_swaps(
    monkeypatch: pytest.MonkeyPatch, pointer_in_use: bool, expected: str
) -> None:
    # Base com o ponteiro: simular o estado entre renomeacoes moveria a pasta que o ponteiro
    # aponta (a fase da queda no meio da troca do ponteiro e a que vale). Base antiga: a classica.
    instance = object.__new__(drill.Drill)
    called: list[str] = []

    def recovered(kind: str) -> bool:
        called.append(kind)
        return True

    monkeypatch.setattr(
        instance,
        "slot_path",
        lambda _which, _key: Path("current-slot") if pointer_in_use else None,
    )
    monkeypatch.setattr(
        instance, "recover_interrupted_pointer_swap", lambda _sha: recovered("pointer")
    )
    monkeypatch.setattr(
        instance, "recover_interrupted_classic_swap", lambda _sha: recovered("classic")
    )
    assert instance.recover_interrupted_swap("a" * 40)
    assert called == [expected]


def test_stopping_the_drill_also_ends_an_update_process(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    instance = object.__new__(drill.Drill)
    instance.launcher = None
    update = proc(40, 1, "uv.exe", r"uv.exe run --project C:\x\app uniover-agent self-update")
    snapshots = [[update], []]
    killed: list[int] = []

    monkeypatch.setattr(instance, "tree", lambda: snapshots.pop(0) if len(snapshots) > 1 else [])
    monkeypatch.setattr(instance, "kill", killed.append)
    monkeypatch.setattr(drill, "wait_until", lambda predicate, *_args: predicate())

    assert instance.stop_everything()
    assert killed == [40]


def test_the_local_feed_answers_the_commit_and_the_known_zips_only() -> None:
    feed = drill.Feed()
    server, port = drill.start_feed(feed)
    sha, other = "a" * 40, "b" * 40
    try:
        feed.offer(sha, b"PK-zip")
        base = f"http://127.0.0.1:{port}"
        assert json.loads(urllib.request.urlopen(f"{base}/commit").read()) == {"sha": sha}  # noqa: S310
        assert urllib.request.urlopen(f"{base}/archive/{sha}.zip").read() == b"PK-zip"  # noqa: S310
        with pytest.raises(urllib.error.HTTPError) as unknown:
            urllib.request.urlopen(f"{base}/archive/{other}.zip")  # noqa: S310
        assert unknown.value.code == 404
        assert feed.downloads(sha) == 1
    finally:
        server.shutdown()


def test_a_cut_download_fails_in_the_real_updater_and_works_when_the_network_returns(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    feed = drill.Feed()
    server, port = drill.start_feed(feed)
    monkeypatch.setenv("UNIOVER_UPDATE_DRILL", "1")
    monkeypatch.setenv("UNIOVER_UPDATE_SOURCE_URL", f"http://127.0.0.1:{port}")
    sha = "a" * 40
    package = drill.zip_bytes(FILES, sha)
    target = tmp_path / "main.zip"
    try:
        feed.offer(sha, package)
        feed.cut.add(sha)
        with pytest.raises(self_update.SelfUpdateError, match="não consegui baixar o pacote"):
            self_update.download_archive(sha, target)
        assert feed.downloads(sha) == 1
        feed.cut.clear()
        self_update.download_archive(sha, target)
        assert target.read_bytes() == package
    finally:
        server.shutdown()


def test_the_cut_download_phase_expects_a_refusal_and_restores_the_network(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    instance = object.__new__(drill.Drill)
    instance.feed = drill.Feed()
    sha, seen = "b" * 40, []
    monkeypatch.setattr(instance, "version", lambda: "a" * 40)

    def offer(_label: str, _files: object, offered: str, **kwargs: object) -> bool:
        seen.append((offered, set(instance.feed.cut), kwargs["expect_swap"], kwargs["refusal"]))
        return True

    monkeypatch.setattr(instance, "offer", offer)
    assert instance.refused_when_the_download_is_cut(FILES, sha)
    assert seen == [(sha, {sha}, False, "não consegui baixar o pacote")]
    assert not instance.feed.cut
    assert instance.feed.sha == "a" * 40


@pytest.mark.parametrize("fault", [None, "stays", "not_blocked", "again", "down"])
def test_the_crash_phase_requires_the_rollback_the_block_and_a_running_agent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fault: str | None
) -> None:
    old, bad = "a" * 40, "c" * 40
    instance = object.__new__(drill.Drill)
    instance.args = argparse.Namespace(timeout=1)
    instance.base = tmp_path
    (tmp_path / "runtime").mkdir()
    instance.feed = drill.Feed()
    instance.verdict = drill.Verdict()
    instance.gateway = SimpleNamespace(handover_supported=True)
    # Depois da oferta a instalacao falsa ja "caiu tres vezes" (ou falhou do jeito de `fault`).
    downloads = ["/archive/" + bad + ".zip"] * (2 if fault == "again" else 1)

    def done() -> bool:
        return bool(instance.feed.sha == bad)

    def version() -> str:
        if done() and not instance.feed.hits:
            instance.feed.hits.extend(downloads)
        return bad if done() and fault == "stays" else old

    monkeypatch.setattr(drill, "say", lambda _text="": None)
    monkeypatch.setattr(drill, "wait_until", lambda check, *_args: check())
    monkeypatch.setattr(instance, "version", version)
    monkeypatch.setattr(
        instance, "blocked", lambda: [bad[:12]] if done() and fault != "not_blocked" else []
    )
    monkeypatch.setattr(
        instance,
        "update_state",
        lambda: {"rolledBack": True, "blockedSha": bad, "outcome": "blocked"},
    )
    monkeypatch.setattr(instance, "tree", list)
    monkeypatch.setattr(instance, "roles", lambda _procs, *names: [] if "update" in names else [1])
    monkeypatch.setattr(instance, "stable_pair", lambda _seconds: (fault != "down", ""))

    assert instance.rollback_after_crash(FILES, bad) is (fault is None)
    assert not instance.gateway.handover_supported
    assert instance.feed.sha == version()


def test_the_local_feed_serves_the_commit_tree_the_update_checks_the_package_against(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A conferencia da arvore e obrigatoria sem assinatura ativa: o servidor do ensaio tem de
    # servir, no formato e no caminho que `self_update` usa contra o GitHub, a arvore verdadeira
    # de cada pacote oferecido, para a conferencia real rodar (e para recusar um pacote adulterado).
    feed = drill.Feed()
    server, port = drill.start_feed(feed)
    monkeypatch.setenv("UNIOVER_UPDATE_DRILL", "1")
    monkeypatch.setenv("UNIOVER_UPDATE_SOURCE_URL", f"http://127.0.0.1:{port}")
    honest, other = "a" * 40, "b" * 40
    # O conftest troca `fetch_git_tree` por uma resposta fixa (nenhum teste fala com a rede): aqui
    # vale a de verdade, lida de uma copia do modulo.
    real = load("self_update_real", Path(self_update.__file__))
    try:
        feed.offer(honest, drill.zip_bytes(FILES, honest))
        # O formato do GitHub: itens com caminho da raiz, modo, tipo e hash do git.
        listing = json.loads(
            urllib.request.urlopen(f"http://127.0.0.1:{port}/tree/{honest}").read()
        )
        assert listing["truncated"] is False
        item = next(i for i in listing["tree"] if i["path"] == "apps/agent/pyproject.toml")
        assert item["type"] == "blob"
        assert item["mode"] == "100644"
        assert item["sha"] == drill.git_blob_sha1(b"[project]\n")
        assert real.fetch_git_tree(honest) is not None
        # O pacote honesto passa na conferencia de verdade.
        archive = tmp_path / "honest.zip"
        archive.write_bytes(feed.archives[honest])
        assert real.verify_tree(archive, honest)
        # Pacote adulterado: o zip tem um arquivo diferente do que a arvore do commit diz.
        tampered = {**FILES, "apps/agent/pyproject.toml": b"[project]\n# adulterado\n"}
        feed.offer(other, drill.zip_bytes(tampered, other), tree_files=FILES)
        bad = tmp_path / "bad.zip"
        bad.write_bytes(feed.archives[other])
        with pytest.raises(real.UpdateRejected, match="difere do commit"):
            real.verify_tree(bad, other)
        # Um arquivo a mais ou a menos no zip tambem nao bate.
        extra = {**FILES, "apps/agent/extra.py": b"x = 1\n"}
        feed.offer(other, drill.zip_bytes(extra, other), tree_files=FILES)
        bad.write_bytes(feed.archives[other])
        with pytest.raises(real.UpdateRejected, match="não são os do commit"):
            real.verify_tree(bad, other)
        # Commit que o servidor nao conhece: sem arvore (a conferencia nao e dispensada).
        assert real.fetch_git_tree("c" * 40) is None
    finally:
        server.shutdown()


def test_the_tree_phase_offers_a_tampered_package_with_the_true_tree(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    instance = object.__new__(drill.Drill)
    instance.feed = drill.Feed()
    offered: dict[str, object] = {}
    monkeypatch.setattr(instance, "version", lambda: "a" * 40)

    def offer(label: str, files: dict[str, bytes], sha: str, **kwargs: object) -> bool:
        offered.update(label=label, files=files, sha=sha, **kwargs)
        return True

    monkeypatch.setattr(instance, "offer", offer)
    honest = {**FILES}
    assert instance.refused_when_the_tree_differs(honest, "b" * 40)
    tampered = offered["files"]
    assert isinstance(tampered, dict)
    # O pacote difere do verdadeiro em um arquivo de apps/agent, e a arvore servida e a verdadeira.
    assert tampered != honest
    assert offered["tree_files"] == honest
    assert offered["expect_swap"] is False
    assert offered["marker"] == "atualização recusada"
    assert offered["sha"] != "b" * 40
    # No fim o "GitHub" volta a dizer que a versao em uso e a atual.
    assert instance.feed.sha == "a" * 40


# O que o apoio do ensaio troca na entrada do PC, no processo em que é carregado.
SHIM_REPLACES = (
    (pc_windows, "WindowsPcInput"),
    (pc_windows, "_send_input"),
    (pc_composition, "WindowsPcInput"),
)


def load_child_shim(monkeypatch: pytest.MonkeyPatch) -> None:
    """Carrega o apoio do ensaio neste processo e devolve a entrada do PC de verdade no fim do
    teste: no ensaio ele vive num processo só dele e troca as classes para sempre."""
    for module, name in SHIM_REPLACES:
        monkeypatch.setattr(module, name, getattr(module, name))
    load("drill_sitecustomize", TOOLS / "upgrade_drill_support" / "sitecustomize.py")


def test_the_child_shim_does_not_outlive_the_test_that_loads_it() -> None:
    real = [getattr(module, name) for module, name in SHIM_REPLACES]
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("UNIOVER_UPDATE_DRILL", "1")
        patch.delenv("UNIOVER_UPDATE_SOURCE_URL", raising=False)
        load_child_shim(patch)
        assert pc_windows.WindowsPcInput is not real[0]
    assert [getattr(module, name) for module, name in SHIM_REPLACES] == real


def test_the_child_shim_redirects_only_the_two_github_urls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: list[str] = []

    def fake_get(url: str, **_: object) -> str:
        seen.append(str(url))
        return "ok"

    def fake_stream(method: str, url: str, **_: object) -> str:
        seen.append(str(url))
        return "ok"

    monkeypatch.setattr(httpx, "get", fake_get)
    monkeypatch.setattr(httpx, "stream", fake_stream)
    monkeypatch.setenv("UNIOVER_UPDATE_DRILL", "1")
    monkeypatch.setenv("UNIOVER_UPDATE_SOURCE_URL", "http://127.0.0.1:777")
    load_child_shim(monkeypatch)
    sha = "c" * 40
    httpx.get("https://api.github.com/repos/n33miaz/uniover/commits/main")
    httpx.stream("GET", f"https://github.com/n33miaz/uniover/archive/{sha}.zip")
    httpx.get("https://example.com/outra")
    assert seen == [
        "http://127.0.0.1:777/commit",
        f"http://127.0.0.1:777/archive/{sha}.zip",
        "https://example.com/outra",
    ]


def test_the_child_shim_is_inert_without_the_mode_variable(monkeypatch: pytest.MonkeyPatch) -> None:
    def fake_get(url: str, **_: object) -> str:
        return url

    monkeypatch.setattr(httpx, "get", fake_get)
    monkeypatch.setenv("UNIOVER_UPDATE_SOURCE_URL", "http://127.0.0.1:777")
    monkeypatch.delenv("UNIOVER_UPDATE_DRILL", raising=False)
    load_child_shim(monkeypatch)
    current: object = httpx.get
    assert current is fake_get


def test_the_fake_vault_hands_out_only_the_fake_token() -> None:
    module = load("drill_keyring", TOOLS / "upgrade_drill_support" / "drill_keyring.py")
    vault = module.DrillKeyring()
    assert vault.get_password("uniover-agent", "drill-agent") == module.TOKEN
    assert vault.get_password("outro-servico", "drill-agent") is None
    vault.set_password("uniover-agent", "x", "senha")
    assert vault.get_password("uniover-agent", "x") == module.TOKEN


def test_the_drill_scripts_are_ascii_and_parse_in_windows_powershell(tmp_path: Path) -> None:
    wrapper = TOOLS / "upgrade-drill.ps1"
    assert wrapper.read_bytes().isascii()
    assert drill.INSTALL_BASE.isascii()
    generated = tmp_path / "install-base.ps1"
    generated.write_text(drill.INSTALL_BASE, encoding="ascii")
    for script in (wrapper, generated):
        command = (
            "$e=$null;$t=$null;"
            "[void][System.Management.Automation.Language.Parser]"
            f"::ParseFile('{script}',[ref]$t,[ref]$e);"
            "if($e.Count){$e|ForEach-Object{$_.Message};exit 1}"
        )
        done = subprocess.run(  # noqa: S603 - executável do Windows e texto fixo
            [POWERSHELL, "-NoProfile", "-Command", command],
            capture_output=True,
            text=True,
            check=False,
        )
        assert done.returncode == 0, (script, done.stdout)


def test_the_installer_functions_the_drill_borrows_still_exist() -> None:
    installer = (TOOLS / "install-windows.ps1").read_text(encoding="utf-8")
    for name in (
        "Write-Config",
        "Set-ConfigValues",
        "Move-Folder",
        "Get-MoveFailureReason",
        "Get-AgentSource",
        "Write-AgentLauncher",
    ):
        assert f"function {name}" in installer, name
    assert "'Move-Folder'" in drill.INSTALL_BASE


def test_the_drill_borrows_every_installer_function_the_borrowed_ones_call(
    tmp_path: Path,
) -> None:
    # Uma funcao nova chamada por `Get-AgentSource` nao pode derrubar o ensaio por falta dela.
    head, _, _ = drill.INSTALL_BASE.partition("foreach ($folder in @('runtime'")
    script = tmp_path / "borrow.ps1"
    script.write_text(
        head
        + """
if (-not $launcherVbs) { throw 'sem destino para o launcher.vbs' }
foreach ($name in @('Get-AgentSource', 'Write-AgentLauncher', 'Invoke-NetworkStep')) {
    $body = (Get-Item "function:$name").ScriptBlock.Ast
    $type = [System.Management.Automation.Language.CommandAst]
    foreach ($call in $body.FindAll({ param($n) $n -is $type }, $true)) {
        $called = $call.GetCommandName()
        if ($called) { Get-Command $called | Out-Null }
    }
}
foreach ($name in @('Stop-Agent', 'Register-AgentTask')) {
    if (Test-Path "function:$name") { throw "$name nao pode vir para o ensaio" }
}
""",
        encoding="ascii",
    )
    done = subprocess.run(  # noqa: S603 - PowerShell do sistema, so carrega funcoes
        [
            POWERSHELL,
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(script),
            "-Installer",
            str(TOOLS / "install-windows.ps1"),
        ],
        env={**os.environ, "LOCALAPPDATA": str(tmp_path)},
        capture_output=True,
        check=False,
    )
    assert done.returncode == 0, done.stderr.decode("utf-8", errors="replace")


def test_only_long_lived_real_processes_count_for_the_untouched_check() -> None:
    now = 1_800_000_000.0
    filetime = int((now + 11_644_473_600) * 10_000_000)

    def made(name: str, age: float) -> object:
        return drill.Proc(1, 0, name, "", "", filetime - int(age * 10_000_000), 1)

    assert drill.is_transient(made("wscript.exe", 3600), now)  # o gancho da tarefa agendada
    assert drill.is_transient(made("powershell.exe", 5), now)  # lançador que acabou de nascer
    assert not drill.is_transient(made("powershell.exe", 3600), now)  # o supervisor de verdade


def offer_a_refused_candidate(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    earlier: dict[str, str],
    written: dict[str, str],
) -> bool:
    """Runs a refused offer where the logs in `earlier` exist and `written` is logged during it."""
    rehearsal = drill.Drill(argparse.Namespace(timeout=0))
    rehearsal.root = tmp_path
    rehearsal.base = tmp_path / "base"
    logs = rehearsal.base / "logs"
    logs.mkdir(parents=True)
    (rehearsal.base / "runtime").mkdir()
    for name, line in earlier.items():
        (logs / name).write_text(line + "\n", encoding="utf-8")

    def downloads(_sha: str) -> int:
        for name, line in written.items():
            with (logs / name).open("a", encoding="utf-8") as handle:
                handle.write(line + "\n")
        written.clear()
        return 1

    monkeypatch.setattr(rehearsal.feed, "downloads", downloads)
    monkeypatch.setattr(rehearsal, "tree", list)
    monkeypatch.setattr(rehearsal, "after_refusal", lambda *_args: True)
    return bool(
        rehearsal.offer(
            "refused",
            FILES,
            "c" * 40,
            expect_swap=False,
            source="test",
            refusal="difere do commit",
            marker="atualização recusada",
        )
    )


REFUSED = "atualização recusada: um arquivo do pacote difere do commit"
OTHER_REFUSAL = "atualização recusada: outro motivo"


@pytest.mark.parametrize("name", ["agent.log", "update.log"])
def test_a_refusal_is_seen_in_the_log_of_the_version_in_use(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    assert offer_a_refused_candidate(tmp_path, monkeypatch, {}, {name: REFUSED})


@pytest.mark.parametrize(
    ("older", "newer"), [("agent.log", "update.log"), ("update.log", "agent.log")]
)
def test_an_older_line_of_the_other_log_is_not_taken_for_the_refusal(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, older: str, newer: str
) -> None:
    assert offer_a_refused_candidate(
        tmp_path / "match", monkeypatch, {older: OTHER_REFUSAL}, {newer: REFUSED}
    )
    assert not offer_a_refused_candidate(
        tmp_path / "stale", monkeypatch, {older: REFUSED}, {newer: OTHER_REFUSAL}
    )


def test_the_evidence_keeps_the_update_log(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    rehearsal = drill.Drill(argparse.Namespace())
    rehearsal.base = tmp_path / "base"
    (rehearsal.base / "logs").mkdir(parents=True)
    (rehearsal.base / "logs" / "update.log").write_text(REFUSED, encoding="utf-8")
    monkeypatch.setattr(drill.tempfile, "gettempdir", lambda: str(tmp_path / "evidence"))
    monkeypatch.setattr(rehearsal, "tree", list)
    rehearsal.keep_evidence()
    assert len(list((tmp_path / "evidence").glob("upgrade-drill-*/update.log"))) == 1
