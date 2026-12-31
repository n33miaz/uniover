"""Caminho de atualização: o PC já instalado recebe a versão nova sozinho, sem administrador.

Ninguém tem acesso físico a esse PC: se a atualização quebrar o lançador ou a tarefa, o agente fica
sem controle para sempre. Aqui se prova cada etapa que a atualização executa lá.
"""

import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

from uniover_agent.adapters import installation, power_record
from uniover_agent.adapters.installation import launcher_task_script, migrate_layout

from .launcher_isolation import isolated_launcher
from .scheduler_tasks import SchedulerTasks, powershell

TOOLS = Path(__file__).parents[1] / "tools"
POWERSHELL = os.path.join(
    os.environ["SystemRoot"], "System32", "WindowsPowerShell", "v1.0", "powershell.exe"
)


class FakeSystem:
    """O Windows simulado: grava o que foi chamado e responde como o sistema responderia."""

    def __init__(self, *, wsh: bool = True, task_code: int = 0, power_code: int = 0) -> None:
        self.wsh = wsh
        self.task_code = task_code
        self.power_code = power_code
        self.calls: list[list[str]] = []

    def __call__(self, args: list[str], **_kwargs: object) -> subprocess.CompletedProcess[bytes]:
        self.calls.append(args)
        name = Path(args[0]).name.lower()
        if name == "wscript.exe" and self.wsh:
            # O script de prova só cria o arquivo que recebe como argumento: cria o mesmo.
            script, mark = Path(args[-2]), Path(args[-1])
            assert script.read_bytes() == installation.WSH_PROBE_VBS.encode("ascii")
            mark.write_text("ok", encoding="ascii")
            return subprocess.CompletedProcess(args, 0, b"", b"")
        if name == "powershell.exe":
            return subprocess.CompletedProcess(args, self.task_code, b"", b"")
        if name == "powercfg.exe":
            return subprocess.CompletedProcess(args, self.power_code, b"", b"")
        return subprocess.CompletedProcess(args, 0, b"", b"")

    def names(self) -> list[str]:
        # A leitura do valor de antes (`/qh`) não conta: só o que muda ou abre alguma coisa.
        return [Path(call[0]).name.lower() for call in self.calls if "/qh" not in call]


def installed_pc(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """O PC como a develop o deixa: lançador estável, supervisor, tarefa antiga, config e Cofre."""
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    # Aqui a pasta temporária faz as vezes da instalação real do usuário.
    monkeypatch.setattr(installation, "_is_real_installation", lambda _root: True)
    base = tmp_path / "UniOver"
    (base / "app" / "tools").mkdir(parents=True)
    (base / "app" / "pyproject.toml").write_text("[project]\n", encoding="utf-8")
    for name in ("launcher.ps1", "run-agent.ps1"):
        (base / "app" / "tools" / name).write_bytes((TOOLS / name).read_bytes())
    (base / "launcher.ps1").write_text("# lancador antigo\n", encoding="ascii")
    (base / "run-agent.fallback.ps1").write_text("# supervisor conhecido bom\n", encoding="ascii")
    for folder in ("config", "runtime", "logs", "web"):
        (base / folder).mkdir()
    (base / "config" / "agent.toml").write_text('agent_id = "pc-do-amigo"\n', encoding="utf-8")
    return base


def forbid_real_system(monkeypatch: pytest.MonkeyPatch, system: FakeSystem) -> None:
    monkeypatch.setattr(installation, "run_hidden", system)
    monkeypatch.setattr(power_record, "run_hidden", system)
    monkeypatch.setattr(
        installation,
        "popen_hidden",
        lambda *_a, **_k: pytest.fail("a atualização não deve iniciar outro lançador"),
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


UPDATE_TESTS_RUN = (
    "test_an_isolated_folder_never_touches_the_machine_wide_task_or_power_plan",
    "test_a_failed_powercfg_does_not_mark_the_adjustment_as_done_and_is_retried_next_start",
)

# Plugin do pytest filho: anota a variável da migração que sobrou depois do teardown de um teste.
ENV_LEAK_PLUGIN = """import os

NAMES = (
    "UNIOVER_CONFIG_FILE",
    "UNIOVER_LOG_FILE",
    "UV_PROJECT_ENVIRONMENT",
    "UNIOVER_LEGACY_TAKEOVER",
)
BEFORE = {}


def pytest_configure(config):
    BEFORE.update({name: os.environ.get(name) for name in NAMES})


def pytest_runtest_logfinish(nodeid, location):
    left = [name for name in NAMES if os.environ.get(name) != BEFORE[name]]
    if left:
        with open(os.environ["UNIOVER_TEST_ENV_LEAKS"], "a", encoding="utf-8") as handle:
            handle.write(nodeid.rsplit("::", 1)[-1] + " " + ",".join(left) + "\\n")
"""


def run_update_tests_in_a_new_process(
    tmp_path: Path, env_extra: dict[str, str], *options: str
) -> subprocess.CompletedProcess[str]:
    """Roda alguns testes deste arquivo num pytest novo, com o ambiente de fora que o teste dá."""
    agent = Path(__file__).parents[1]
    env = {
        name: value
        for name, value in os.environ.items()
        if not name.startswith(("COV_CORE_", "PYTEST_"))
    }
    env |= {"PYTHONPATH": str(agent / "src"), "UNIOVER_TEST_TASK_SWEEP": "0", **env_extra}
    return subprocess.run(  # noqa: S603 - o próprio pytest, só com nós fixos deste arquivo
        [
            sys.executable,
            "-m",
            "pytest",
            *(f"tests/test_update_path.py::{name}" for name in UPDATE_TESTS_RUN),
            "-p",
            "no:cacheprovider",
            "--no-cov",
            "-q",
            f"--basetemp={tmp_path / 'inner'}",
            *options,
        ],
        cwd=agent,
        env=env,
        capture_output=True,
        text=True,
        timeout=300,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        check=False,
    )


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


def lock_swaps_of(monkeypatch: pytest.MonkeyPatch, target: Path, failures: int) -> list[Path]:
    """Another process holds `target`: its first `failures` swaps are refused, as by antivirus."""
    real = os.replace
    refused: list[Path] = []

    def locked(source: str | os.PathLike[str], destination: str | os.PathLike[str]) -> None:
        if Path(destination) == target and len(refused) < failures:
            refused.append(target)
            raise PermissionError("file in use")
        real(source, destination)

    monkeypatch.setattr(os, "replace", locked)
    monkeypatch.setattr(time, "sleep", lambda _seconds: None)
    return refused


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


def system_installation_folder() -> Path:
    """A instalação de verdade, pela pasta que o registro do Windows informa. Só lê."""
    import winreg  # noqa: PLC0415 - só existe no Windows

    key = r"Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders"
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key) as handle:
        return Path(str(winreg.QueryValueEx(handle, "Local AppData")[0])) / "UniOver"


@pytest.mark.skipif(os.name != "nt", reason="a pasta do usuário vem do registro do Windows")
@pytest.mark.parametrize(
    "relative",
    [
        "UniOver2",
        "UniOver-old",
        "UniOver.previous",
        "Uni",
        r"UniOver\..\UniOver2",
        "UniOver\\app",
        r"UniOver\app\tools",
        r"UniOver\app\..\runtime",
    ],
)
def test_a_sibling_or_a_folder_below_is_not_the_real_installation(relative: str) -> None:
    parent = system_installation_folder().parent

    assert not installation._is_real_installation(parent / relative)


@pytest.mark.skipif(os.name != "nt", reason="a pasta do usuário vem do registro do Windows")
@pytest.mark.parametrize(
    "relative",
    [
        "UniOver\\",
        r"UniOver\.",
        r"UniOver\app\..",
        r"UniOver\app\tools\..\..",
        r"UniOver2\..\UniOver",
        "UniOver/app/tools/../..",
        "UNIOVER\\APP\\..",
    ],
)
def test_a_nested_path_that_normalizes_to_the_real_installation_is_accepted(
    relative: str,
) -> None:
    # Texto puro, sem `Path`: a normalização a provar é a da própria função.
    written = f"{system_installation_folder().parent}\\{relative}"

    assert installation._is_real_installation(written)  # type: ignore[arg-type]


@pytest.mark.skipif(os.name != "nt", reason="a pasta do usuário vem do registro do Windows")
def test_the_real_folder_is_the_one_the_system_reports_not_the_environment(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    real = system_installation_folder()
    assert installation._is_real_installation(real)
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    assert installation._is_real_installation(real)
    assert not installation._is_real_installation(tmp_path / "UniOver")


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


def watch_counter_removal(
    monkeypatch: pytest.MonkeyPatch, counter: Path, *, held: bool
) -> list[Path]:
    """Records each removal of the failed attempts counter; `held` refuses it, as an antivirus."""
    unlink = Path.unlink
    requested: list[Path] = []

    def watched(path: Path, missing_ok: bool = False) -> None:
        if path == counter:
            requested.append(path)
            if held:
                raise PermissionError(32, "file in use", str(path))
        unlink(path, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", watched)
    return requested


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


def test_the_real_launcher_swap_works_in_task_scheduler_and_rolls_back_on_failure(
    scheduler_tasks: SchedulerTasks,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Contra o Agendador falso, com uma tarefa de teste de nome único."""
    name = scheduler_tasks.name()
    # Uma tarefa de teste nunca deve mirar a tarefa real como nome anterior.
    assert f"$oldName='{name}'" in launcher_task_script(tmp_path, name)
    old_script = tmp_path / "old.vbs"
    new_root = tmp_path / "UniOver"
    new_root.mkdir()
    (new_root / "launcher.vbs").write_text("' idle\n", encoding="ascii")

    def actions() -> list[str]:
        shown = powershell(
            f"(Get-ScheduledTask -TaskName '{name}').Actions | "
            "ForEach-Object { $_.Execute + '|' + $_.Arguments }"
        )
        return [line for line in shown.stdout.splitlines() if line.strip()]

    registered = scheduler_tasks.register(name, old_script)
    assert registered.returncode == 0, registered.stderr or registered.stdout
    old_action = f'wscript.exe|//B //Nologo "{old_script}"'
    assert actions() == [old_action]

    def whole_task() -> str:
        shown = powershell(
            f"Get-ScheduledTask -TaskName '{name}' | "
            "Select-Object Actions,Triggers,Settings | ConvertTo-Json -Depth 5 -Compress"
        )
        assert shown.stdout.strip(), shown.stderr
        return shown.stdout

    # Falha depois de a troca já estar gravada: a tarefa volta inteira ao que era (rollback).
    before = whole_task()
    with monkeypatch.context() as refusing:
        refusing.setenv("UNIOVER_FAKE_REFUSE_AFTER_WRITE", "launcher.vbs")
        undone = powershell(launcher_task_script(new_root, name))
    assert undone.returncode == 3, undone.stderr
    assert whole_task() == before

    # Falha: um caractere que o XML da tarefa não admite; nada chega a ser gravado.
    broken = new_root / "x\x01y"
    failed = powershell(launcher_task_script(broken, name))
    assert failed.returncode == 3, failed.stderr
    assert actions() == [old_action]

    # Sucesso: a ação, os gatilhos (logon + repetição) e o reinício por falha são trocados.
    done = powershell(launcher_task_script(new_root, name))
    assert done.returncode == 0, done.stderr or done.stdout
    scheduler_tasks.disable(name)
    (action,) = actions()
    executable, _, arguments = action.partition("|")
    assert Path(executable).name.lower() == "wscript.exe"
    assert arguments == f'//B //Nologo "{new_root / "launcher.vbs"}"'
    triggers = powershell(f"(Get-ScheduledTask -TaskName '{name}').Triggers.Count")
    assert triggers.stdout.strip() == "2", triggers.stderr
    restart = powershell(
        f"$s=(Get-ScheduledTask -TaskName '{name}').Settings;"
        "'' + $s.RestartCount + '|' + $s.RestartInterval + '|' + $s.MultipleInstances"
    )
    assert restart.stdout.strip() == "999|PT1M|IgnoreNew", restart.stderr
    repetition = powershell(
        f"(Get-ScheduledTask -TaskName '{name}').Triggers | "
        "ForEach-Object { $_.Repetition.Interval }"
    )
    assert "PT10M" in repetition.stdout

    # Sem a tarefa (apagada), o mesmo script registra uma completa.
    powershell(f"Unregister-ScheduledTask -TaskName '{name}' -Confirm:$false")
    again = powershell(launcher_task_script(new_root, name))
    assert again.returncode == 0, again.stderr or again.stdout
    scheduler_tasks.disable(name)
    assert len(actions()) == 1


def test_task_rename_keeps_the_old_task_until_the_new_one_is_verified(
    scheduler_tasks: SchedulerTasks, tmp_path: Path
) -> None:
    """A mudança de rótulo usa a conta atual; falha não deixa o PC sem tarefa."""
    old_name = scheduler_tasks.name("old")
    new_name = scheduler_tasks.name("new")
    root = tmp_path / "UniOver"
    root.mkdir()
    (root / "launcher.vbs").write_text("' idle\n", encoding="ascii")

    def present(name: str) -> bool:
        return (
            powershell(
                f"if (Get-ScheduledTask -TaskName '{name}' -ErrorAction SilentlyContinue) "
                "{ 'yes' }"
            ).stdout.strip()
            == "yes"
        )

    registered = scheduler_tasks.register(old_name, tmp_path / "old.vbs")
    assert registered.returncode == 0, registered.stderr or registered.stdout
    assert present(old_name)
    broken = root / "x\x01y"
    failed = powershell(launcher_task_script(broken, new_name, old_name))
    assert failed.returncode != 0
    assert present(old_name)
    assert not present(new_name)

    migrated = powershell(launcher_task_script(root, new_name, old_name))
    assert migrated.returncode == 0, migrated.stderr or migrated.stdout
    scheduler_tasks.disable(new_name)
    assert present(new_name)
    assert not present(old_name)


def test_the_task_carries_the_startup_label_task_manager_shows(
    scheduler_tasks: SchedulerTasks, tmp_path: Path
) -> None:
    """A tarefa leva o rótulo de inicialização na descrição, nova ou já existente."""
    name = scheduler_tasks.name()
    root = tmp_path / "UniOver"
    root.mkdir()
    (root / "launcher.vbs").write_text("' idle\n", encoding="ascii")

    def description() -> str:
        return powershell(f"(Get-ScheduledTask -TaskName '{name}').Description").stdout.strip()

    # Older versions wrote no description: the task is ours because it opens the launcher.
    registered = scheduler_tasks.register(name, root / "launcher.vbs", description="")
    assert registered.returncode == 0, registered.stderr or registered.stdout
    assert description() == ""

    updated = powershell(launcher_task_script(root, name))
    assert updated.returncode == 0, updated.stderr or updated.stdout
    scheduler_tasks.disable(name)
    assert description() == installation.STARTUP_APP_NAME

    # Sem a tarefa, o registro novo já nasce com o rótulo.
    powershell(f"Unregister-ScheduledTask -TaskName '{name}' -Confirm:$false")
    fresh = powershell(launcher_task_script(root, name))
    assert fresh.returncode == 0, fresh.stderr or fresh.stdout
    scheduler_tasks.disable(name)
    assert description() == installation.STARTUP_APP_NAME


def test_installed_pcs_redo_the_task_when_the_label_lands_in_the_description() -> None:
    # O marcador da geração anterior não vale: a descrição nova tem de chegar aos PCs instalados.
    assert installation.LAUNCHER_TASK_VERSION != f"wscript-4-priority-{installation.TASK_PRIORITY}"


def test_the_updated_supervisor_starts_the_agent_and_the_tray_with_a_fake_uv(
    tmp_path: Path,
) -> None:
    """O run-agent.ps1 novo, no Windows PowerShell 5.1, com um `uv` falso: sobe tudo, sem janela."""
    base = tmp_path / "Pasta com espaco" / "UniOver"
    (base / "app" / "tools").mkdir(parents=True)
    (base / "runtime").mkdir()
    (base / "runtime" / "tray-start-request").write_text("", encoding="ascii")
    (base / "app" / ".version").write_text("a" * 40, encoding="ascii")
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    record = tmp_path / "uv-calls.txt"
    (bin_dir / "uv.cmd").write_text(
        "@echo off\r\n"
        'if "%~1"=="sync" echo %*>"%UNIOVER_TEST_RECORD%.sync"\r\n'
        'if "%~6"=="run" echo %*>"%UNIOVER_TEST_RECORD%.run"\r\n'
        'if "%~6"=="tray" echo %*>"%UNIOVER_TEST_RECORD%.tray"\r\n'
        'if "%~6"=="run" ping -n 120 127.0.0.1 >nul\r\n'
        'if "%~6"=="tray" ping -n 120 127.0.0.1 >nul\r\n'
        "exit /b 0\r\n",
        encoding="ascii",
    )
    environment = os.environ | {
        "LOCALAPPDATA": str(tmp_path / "Pasta com espaco"),
        "PATH": f"{bin_dir};{os.environ['PATH']}",
        "UNIOVER_TEST_RECORD": str(record),
        # O runner de CI pode não ter explorer.exe: fixa um logon anterior ao pedido da bandeja.
        "UNIOVER_SUPERVISOR_LOGON_AT": time.strftime(
            "%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 60)
        ),
    }
    process = subprocess.Popen(  # noqa: S603 - executáveis do sistema; scripts do repositório
        [
            POWERSHELL,
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(TOOLS / "run-agent.ps1"),
        ],
        env=environment,
        creationflags=0x08000000,
    )
    try:
        for _ in range(300):
            if Path(str(record) + ".run").exists() and Path(str(record) + ".tray").exists():
                break
            time.sleep(0.1)
        app = base / "app"
        assert f'run --project "{app}" --no-dev uniover-agent run' in Path(
            str(record) + ".run"
        ).read_text(encoding="utf-8")
        assert f'run --project "{app}" --no-dev uniover-agent tray' in Path(
            str(record) + ".tray"
        ).read_text(encoding="utf-8")
        # O grupo `dev` do pyproject nunca vai para o PC: o sync e cada `uv run` levam `--no-dev`.
        sync = Path(str(record) + ".sync").read_text(encoding="utf-8")
        assert "sync" in sync
        assert "--no-dev" in sync
    finally:
        subprocess.run(  # noqa: S603 - taskkill do sistema, só para encerrar o que o teste abriu
            [
                os.path.join(os.environ["SystemRoot"], "System32", "taskkill.exe"),
                "/PID",
                str(process.pid),
                "/T",
                "/F",
            ],
            check=False,
            capture_output=True,
            creationflags=0x08000000,
        )
        process.wait(timeout=10)


def test_the_launcher_only_stops_processes_of_its_own_base(tmp_path: Path) -> None:
    """Rodar o lançador numa pasta de teste não pode derrubar o agente de OUTRA instalação."""
    other = tmp_path / "outra instalacao" / "UniOver"
    mine = tmp_path / "minha"
    (mine / "UniOver").mkdir(parents=True)
    marker = tmp_path / "fallback.txt"
    (mine / "UniOver" / "run-agent.fallback.ps1").write_text(
        "Set-Content -LiteralPath $env:UNIOVER_TEST_MARKER -Value ok\n", encoding="ascii"
    )
    # Um processo cuja linha de comando parece a de um agente da outra instalação (a "real").
    decoy = subprocess.Popen(  # noqa: S603 - executável do sistema; script do próprio teste
        [
            POWERSHELL,
            "-NoProfile",
            "-Command",
            f"# {other / 'app' / 'tools' / 'run-agent.ps1'} {other / 'runtime' / 'venv'} "
            f"{other / 'agent-src'}\nStart-Sleep -Seconds 120",
        ],
        creationflags=0x08000000,
    )
    launcher = subprocess.Popen(  # noqa: S603 - executável do sistema; script do repositório
        [
            POWERSHELL,
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(isolated_launcher(tmp_path)),
        ],
        env=os.environ | {"LOCALAPPDATA": str(mine), "UNIOVER_TEST_MARKER": str(marker)},
        creationflags=0x08000000,
    )
    try:
        for _ in range(200):
            if marker.exists():
                break
            time.sleep(0.1)
        assert marker.exists(), "o lançador de teste deveria ter chegado ao supervisor de reserva"
        assert decoy.poll() is None, "o lançador derrubou um processo de outra pasta"
    finally:
        launcher.terminate()
        decoy.kill()
        launcher.wait(timeout=10)
        decoy.wait(timeout=10)
