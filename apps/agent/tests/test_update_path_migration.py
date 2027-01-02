import os
import time
from pathlib import Path

import pytest

from uniover_agent.adapters import installation
from uniover_agent.adapters.installation import migrate_layout

from .support_update_path import (
    ENV_LEAK_PLUGIN,
    TOOLS,
    FakeSystem,
    forbid_real_system,
    installed_pc,
    lock_swaps_of,
    run_update_tests_in_a_new_process,
    watch_counter_removal,
)


def test_the_installed_pc_is_updated_without_admin_and_keeps_everything(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    base = installed_pc(tmp_path, monkeypatch)
    system = FakeSystem()
    forbid_real_system(monkeypatch, system)

    assert migrate_layout() == base

    # O Script Host é provado, a tarefa é trocada e a energia é ajustada, nessa ordem.
    assert system.names() == ["wscript.exe", "powershell.exe", "powercfg.exe", "powercfg.exe"]
    task_call = system.calls[1]
    script = task_call[-1]
    assert "Set-ScheduledTask" in script
    assert "wscript.exe" in script
    assert str(base / "launcher.vbs") in script
    everything = " ".join(item for call in system.calls for item in call)
    assert "-Verb" not in everything, "nada pede administrador"
    assert "RunAs" not in everything
    assert [call[1:] for call in system.calls[2:] if "/qh" not in call] == [
        ["/change", "standby-timeout-ac", "0"],
        ["/change", "hibernate-timeout-ac", "0"],
    ]
    assert (base / "launcher.vbs").read_bytes() == installation.LAUNCHER_VBS.encode("ascii")
    # O lançador de agora vem do código novo; o supervisor conhecido bom e a identidade ficam.
    assert (base / "launcher.ps1").read_bytes() == (TOOLS / "launcher.ps1").read_bytes()
    assert (base / "run-agent.fallback.ps1").read_text(encoding="ascii").startswith("# supervisor")
    assert (base / "config" / "agent.toml").read_text(
        encoding="utf-8"
    ) == 'agent_id = "pc-do-amigo"\n'
    log = (base / "logs" / "agent.log").read_text(encoding="utf-8")
    assert "tarefa agendada passou a abrir o lançador sem console" in log
    assert "ficou de fora (exige administrador)" in log

    # Repetir não faz nada: cada ajuste vale uma vez por versão.
    system.calls.clear()
    migrate_layout()
    assert system.calls == []


def test_an_isolated_folder_never_touches_the_machine_wide_task_or_power_plan(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Um ensaio ou um teste troca LOCALAPPDATA para isolar o agente; a tarefa agendada e o plano de
    # energia, porém, são da máquina inteira e só a instalação de verdade pode mexer neles.
    real_installation = installation._is_real_installation
    base = installed_pc(tmp_path, monkeypatch)
    # Volta só a checagem real. Um `monkeypatch.undo()` desfaria também o isolamento do conftest
    # (`UNIOVER_HOME`, `LOCALAPPDATA`) e a migração usaria a instalação de fora do teste.
    monkeypatch.setattr(installation, "_is_real_installation", real_installation)
    system = FakeSystem()
    forbid_real_system(monkeypatch, system)

    assert migrate_layout() == base

    assert system.calls == []
    assert not (base / "launcher.vbs").exists()
    assert not (base / "runtime" / "launcher-task").exists()
    assert not (base / "runtime" / "power-settings").exists()


def test_the_update_tests_never_use_an_installation_named_outside_the_test(tmp_path: Path) -> None:
    # O processo do pytest herda um `UNIOVER_HOME` de fora (PC de quem desenvolve, agente
    # supervisionado). Os testes da atualização têm de seguir só na pasta temporária deles.
    foreign = tmp_path / "foreign" / "UniOver"
    foreign.mkdir(parents=True)

    done = run_update_tests_in_a_new_process(tmp_path, {installation.HOME_ENV: str(foreign)})

    assert done.returncode == 0, done.stdout[-3000:] + done.stderr[-2000:]
    assert list(foreign.iterdir()) == [], "the migration used the installation outside the test"


def test_the_update_tests_leave_no_migration_variable_for_the_next_test(tmp_path: Path) -> None:
    # A migração grava variáveis direto em `os.environ`; o teste seguinte no mesmo processo (o
    # mesmo worker do xdist) não pode herdá-las.
    plugins = tmp_path / "plugins"
    plugins.mkdir()
    (plugins / "update_env_leak_probe.py").write_text(ENV_LEAK_PLUGIN, encoding="utf-8")
    leaks = tmp_path / "leaks.txt"
    leaks.touch()
    agent = Path(__file__).parents[1]

    done = run_update_tests_in_a_new_process(
        tmp_path,
        {
            "PYTHONPATH": os.pathsep.join((str(agent / "src"), str(plugins))),
            "UNIOVER_TEST_ENV_LEAKS": str(leaks),
        },
        "-p",
        "update_env_leak_probe",
    )

    assert done.returncode == 0, done.stdout[-3000:] + done.stderr[-2000:]
    assert leaks.read_text(encoding="utf-8") == "", "a test left migration variables behind"


@pytest.mark.parametrize("name", ["launcher.ps1", "launcher.vbs"])
def test_a_briefly_locked_launcher_file_does_not_stop_the_update(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, name: str
) -> None:
    base = installed_pc(tmp_path, monkeypatch)
    system = FakeSystem()
    forbid_real_system(monkeypatch, system)
    refused = lock_swaps_of(monkeypatch, base / name, failures=2)

    migrate_layout()

    assert len(refused) == 2
    assert (base / "launcher.ps1").read_bytes() == (TOOLS / "launcher.ps1").read_bytes()
    assert (base / "launcher.vbs").read_bytes() == installation.LAUNCHER_VBS.encode("ascii")
    assert (base / "runtime" / "launcher-task").exists()
    assert "could not update" not in (base / "logs" / "agent.log").read_text(encoding="utf-8")


@pytest.mark.parametrize("name", ["launcher.ps1", "launcher.vbs"])
def test_a_launcher_file_that_stays_locked_is_logged_and_leaves_the_task_alone(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, name: str
) -> None:
    base = installed_pc(tmp_path, monkeypatch)
    system = FakeSystem()
    forbid_real_system(monkeypatch, system)
    lock_swaps_of(monkeypatch, base / name, failures=1000)

    migrate_layout()

    assert "powershell.exe" not in system.names()
    assert not (base / "runtime" / "launcher-task").exists()
    assert list(base.glob("*.new")) == []
    log = (base / "logs" / "agent.log").read_text(encoding="utf-8")
    assert f"could not update {name} (PermissionError)" in log


def test_a_temporary_file_that_cannot_be_removed_does_not_break_the_update(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    base = installed_pc(tmp_path, monkeypatch)
    forbid_real_system(monkeypatch, FakeSystem())
    lock_swaps_of(monkeypatch, base / "launcher.ps1", failures=1000)
    unlink = Path.unlink
    temporary = base / "launcher.ps1.new"
    kept: list[Path] = []

    def held(path: Path, missing_ok: bool = False) -> None:
        if path == temporary:
            kept.append(path)
            raise PermissionError("file in use")
        unlink(path, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", held)

    assert migrate_layout() == base

    assert kept, "the update never tried to remove its temporary file"
    log = (base / "logs" / "agent.log").read_text(encoding="utf-8")
    assert "could not update launcher.ps1 (PermissionError)" in log


def test_a_task_swap_that_fails_leaves_the_old_task_and_waits_before_trying_again(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    base = installed_pc(tmp_path, monkeypatch)
    system = FakeSystem(task_code=3)  # a troca foi revertida pelo próprio script
    forbid_real_system(monkeypatch, system)

    migrate_layout()

    assert not (base / "runtime" / "launcher-task").exists()
    assert (base / "runtime" / "launcher-task.failed").exists()
    assert "tarefa mantida" in (base / "logs" / "agent.log").read_text(encoding="utf-8")
    # O resto da atualização segue: o lançador novo e a energia entram mesmo assim.
    assert (base / "launcher.ps1").read_bytes() == (TOOLS / "launcher.ps1").read_bytes()
    assert "powercfg.exe" in system.names()

    system.calls.clear()
    migrate_layout()
    assert "powershell.exe" not in system.names(), "espera antes de tentar de novo"

    old = time.time() - installation.RETRY_AFTER_SECONDS - 10
    os.utime(base / "runtime" / "launcher-task.failed", (old, old))
    system.task_code = 0
    migrate_layout()
    assert "powershell.exe" in system.names()
    assert (base / "runtime" / "launcher-task").exists()
    assert not (base / "runtime" / "launcher-task.failed").exists()


def test_without_a_working_script_host_the_task_is_not_touched(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    base = installed_pc(tmp_path, monkeypatch)
    system = FakeSystem(wsh=False)
    forbid_real_system(monkeypatch, system)

    migrate_layout()

    assert "powershell.exe" not in system.names(), "nenhuma troca sem provar o Script Host"
    assert not (base / "runtime" / "launcher-task").exists()
    assert not (base / "runtime" / "wsh-probe.vbs").exists()
    assert "Script Host" in (base / "logs" / "agent.log").read_text(encoding="utf-8")


def test_power_settings_that_need_admin_are_skipped_quietly_and_logged(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    base = installed_pc(tmp_path, monkeypatch)
    system = FakeSystem(power_code=1)
    forbid_real_system(monkeypatch, system)

    migrate_layout()  # não levanta nada

    log = (base / "logs" / "agent.log").read_text(encoding="utf-8")
    assert "energia: não consegui aplicar standby-timeout-ac, hibernate-timeout-ac" in log
    assert (base / "runtime" / "launcher-task").exists(), "a tarefa não depende da energia"
    assert (base / "app" / "tools" / "run-agent.ps1").exists()


@pytest.mark.parametrize("held", [False, True], ids=["free", "held"])
def test_a_failed_powercfg_does_not_mark_the_adjustment_as_done_and_is_retried_next_start(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, held: bool
) -> None:
    # No caso `held`, o contador da tentativa anterior acabou de ser gravado: antivírus ou indexador
    # o seguram e a remoção falha com `PermissionError`. O `powercfg` já funcionou: a marca tem de
    # ser gravada mesmo assim.
    base = installed_pc(tmp_path, monkeypatch)
    system = FakeSystem(power_code=1)
    forbid_real_system(monkeypatch, system)
    marker = base / "runtime" / "power-settings"

    migrate_layout()

    assert not marker.exists(), "o ajuste falhou: não pode constar como feito"
    system.calls.clear()
    system.power_code = 0  # na próxima inicialização o powercfg funciona
    counter = base / "runtime" / "power-settings.failures"
    assert counter.exists(), "the failed attempt must leave its counter"
    removals = watch_counter_removal(monkeypatch, counter, held=held)

    migrate_layout()

    assert system.names().count("powercfg.exe") == 2, "tentou de novo"
    assert marker.read_text(encoding="ascii") == installation.POWER_SETTINGS_VERSION
    # Windows may keep the counter for a moment, so the request is checked and not the file.
    assert removals, "a successful retry must discard the counter"
    system.calls.clear()
    migrate_layout()
    assert "powercfg.exe" not in system.names(), "feito de verdade: não repete"


def test_a_launcher_swap_blocked_by_another_process_does_not_skip_the_power_retry(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Antivírus ou indexador segurando o `launcher.ps1` por um instante fazem a troca falhar com
    # `PermissionError`. Isso adia só o lançador e a tarefa; a energia não depende deles.
    base = installed_pc(tmp_path, monkeypatch)
    system = FakeSystem(power_code=1)
    forbid_real_system(monkeypatch, system)
    marker = base / "runtime" / "power-settings"

    migrate_layout()

    assert not marker.exists()
    (base / "runtime" / "launcher-task").unlink()
    system.calls.clear()
    system.power_code = 0
    replace = os.replace

    def blocked_launcher(
        source: str | os.PathLike[str], destination: str | os.PathLike[str]
    ) -> None:
        if Path(destination) == base / "launcher.ps1":
            raise PermissionError(32, "arquivo em uso por outro processo", str(destination))
        replace(source, destination)

    monkeypatch.setattr(os, "replace", blocked_launcher)

    migrate_layout()

    assert system.names().count("powercfg.exe") == 2, "a troca do lançador pulou a energia"
    assert marker.read_text(encoding="ascii") == installation.POWER_SETTINGS_VERSION
    assert "powershell.exe" not in system.names(), "sem o lançador novo a tarefa não é trocada"
    assert not (base / "runtime" / "launcher-task").exists()
    assert not (base / "launcher.ps1.new").exists()


def test_a_powercfg_that_never_works_stops_being_retried_after_a_few_starts(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    base = installed_pc(tmp_path, monkeypatch)
    system = FakeSystem(power_code=1)
    forbid_real_system(monkeypatch, system)

    for _ in range(installation.POWER_SETTINGS_MAX_ATTEMPTS):
        migrate_layout()

    attempts = system.names().count("powercfg.exe")
    assert attempts == 2 * installation.POWER_SETTINGS_MAX_ATTEMPTS
    assert "desisti" in (base / "logs" / "agent.log").read_text(encoding="utf-8")
    system.calls.clear()
    migrate_layout()
    assert "powercfg.exe" not in system.names(), "o teto de tentativas foi atingido"
