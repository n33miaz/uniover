"""Um nome só no Windows: `uniover`, e uma instalação antiga renomeada no lugar.

Para o Windows, `UniOver` e `uniover` são o mesmo arquivo, a mesma tarefa e o mesmo valor do
Registro: gravar por cima mantém as letras antigas. Aqui rodam as funções reais do supervisor, no
Windows PowerShell 5.1, com `APPDATA` temporário, o Agendador falso e chaves de rascunho.
"""

import json
import os
import re
import subprocess
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import installation, windows_task_identity
from uniover_agent.core import tray_model, tray_promotion

from .scheduler_tasks import POWERSHELL, SchedulerTasks, powershell

NAME = "uniover"
OLD = {"label": "UniOver", "product": "UniOver Agent"}
NEW = {"label": "", "product": ""}  # vazio: o que a própria versão diz
TOOLS = Path(__file__).parents[1] / "tools"
RUNNER = TOOLS / "run-agent.ps1"
WINDOWS_INSTALLER = Path(__file__).parents[2] / "windows-installer"
SHOWN_NAMES = WINDOWS_INSTALLER / "tests" / "one-name.ps1"
windows_only = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


def _start_sessions(
    tmp_path: Path, *steps: dict[str, str], runner: Path = RUNNER, before: str = ""
) -> Any:
    """Uma partida do supervisor por passo, cada uma com os nomes da versão que estava instalada."""
    (tmp_path / "UniOver" / "runtime").mkdir(parents=True)
    # A entrada da pasta Inicializar só existe quando a tarefa existe.
    registered = powershell(
        "$a=New-ScheduledTaskAction -Execute 'wscript.exe' -Argument '//B';"
        "$t=New-ScheduledTaskTrigger -Once -At '2099-01-01';"
        "Register-ScheduledTask -TaskName $env:UNIOVER_TEST_TASK -Action $a -Trigger $t -Force"
        " | Out-Null",
        task=installation.TASK_NAME,
    )
    assert registered.returncode == 0, registered.stderr
    done = subprocess.run(  # noqa: S603 - PowerShell do sistema e script do próprio teste
        [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(SHOWN_NAMES)],
        env=os.environ
        | {
            "APPDATA": str(tmp_path / "appdata"),
            "UNIOVER_TEST_BASE": str(tmp_path / "UniOver"),
            "UNIOVER_TEST_RUNNER": str(runner),
            "UNIOVER_TEST_STEPS": json.dumps(steps),
            "UNIOVER_TEST_TASK_NAME": installation.TASK_NAME,
            "UNIOVER_TEST_BEFORE": before,
        },
        check=False,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=120,
        creationflags=0x08000000,
    )
    assert done.returncode == 0, done.stderr or done.stdout
    return json.loads(done.stdout)


@windows_only
def test_an_installed_copy_is_renamed_in_place_with_one_entry_and_one_shortcut(
    tmp_path: Path,
) -> None:
    answer = _start_sessions(tmp_path, OLD, NEW)

    assert answer["Programs"] == [f"{NAME}.lnk"]
    assert answer["Startup"] == [f"{NAME}.lnk"]
    # A chave do Registro não muda de nome: é a mesma entrada, com o rótulo novo.
    assert answer["entries"] == [f"UniOver={NAME}"]
    # Quem desligou o ícone na inicialização continua com ele desligado.
    assert answer["approved"] == [f"{NAME}.lnk=3"]


@windows_only
def test_a_clean_pc_gets_only_the_one_name(tmp_path: Path) -> None:
    answer = _start_sessions(tmp_path, NEW)

    assert (answer["Programs"], answer["Startup"]) == ([f"{NAME}.lnk"], [f"{NAME}.lnk"])
    assert answer["entries"] == [f"UniOver={NAME}"]


@windows_only
def test_shortcut_targets_advertise_the_product_name(tmp_path: Path) -> None:
    answer = _start_sessions(tmp_path, NEW)

    for folder in ("Programs", "Startup"):
        assert answer[f"{folder}Identity"] == [NAME, NAME]
        assert answer[f"{folder}Opens"] == ["--tray"]


@windows_only
@pytest.mark.parametrize("available", [False, True])
@pytest.mark.parametrize("host", ["legacy", "old", "changed", "blocked"])
def test_without_a_proven_program_the_script_shortcut_works_until_it_is_back(
    tmp_path: Path, host: str, available: bool
) -> None:
    unusable = NEW | {"host": host}
    answer = _start_sessions(tmp_path, NEW, unusable, *([NEW] if available else []))

    assert "tray.program_unavailable" in answer["diagnostics"]
    assert answer["Startup"] == [f"{NAME}.lnk"]
    assert answer["approved"] == [f"{NAME}.lnk=3"]
    wanted = "--tray" if available else f'"{tmp_path / "UniOver/app/tools/tray-open.vbs"}"'
    assert answer["StartupOpens"] == [wanted]


@windows_only
def test_the_link_to_the_site_left_by_the_installer_becomes_the_program(tmp_path: Path) -> None:
    answer = _start_sessions(tmp_path, NEW, before="site")

    assert answer["Programs"] == [f"{NAME}.lnk"]
    assert answer["ProgramsOpens"] == ["--tray"]
    assert "tray.shortcut_conflict" not in answer["diagnostics"]


@windows_only
def test_the_shortcuts_of_another_program_stay_as_they_were(tmp_path: Path) -> None:
    answer = _start_sessions(tmp_path, OLD, NEW, before="other")

    other = '"C:\\other\\start.vbs"'
    assert dict(zip(answer["Startup"], answer["StartupOpens"], strict=True)) == {
        "Other.lnk": other,
        f"{NAME}.lnk": "--tray",
    }
    assert answer["ProgramsOpens"] == [other]
    assert "tray.shortcut_conflict" in answer["diagnostics"]


@windows_only
def test_a_rollback_to_the_old_name_finds_everything_and_duplicates_nothing(
    tmp_path: Path,
) -> None:
    answer = _start_sessions(tmp_path, OLD, NEW, OLD | {"host": "legacy"})

    opens = [f'"{tmp_path / "UniOver" / "app" / "tools" / "tray-open.vbs"}"']
    for folder in ("Programs", "Startup"):
        assert [name.lower() for name in answer[folder]] == [f"{NAME}.lnk"]
        assert answer[f"{folder}Opens"] == opens
    assert answer["entries"] == ["UniOver=UniOver Agent"]
    assert answer["approved"] == [f"{NAME}.lnk=3"]


def _tasks_named(name: str) -> list[dict[str, Any]]:
    shown = powershell(
        "@(Get-ScheduledTask | Where-Object { $_.TaskName -ieq $env:UNIOVER_TEST_TASK } |"
        " ForEach-Object { [ordered]@{ name = $_.TaskName; opens = $_.Actions[0].Arguments;"
        " triggers = @($_.Triggers).Count; restarts = $_.Settings.RestartCount } })"
        " | ConvertTo-Json -Compress",
        task=name,
    )
    found = json.loads(shown.stdout) if shown.stdout.strip() else []
    return found if isinstance(found, list) else [found]


def _old_task(tasks: SchedulerTasks, tmp_path: Path) -> tuple[str, Path]:
    old = tasks.name("Old")
    root = tmp_path / "UniOver"
    root.mkdir()
    (root / "launcher.vbs").write_text("' idle\n", encoding="ascii")
    assert tasks.register(old, tmp_path / "old.vbs").returncode == 0
    return old, root


@windows_only
def test_the_task_takes_the_new_letters_and_stays_one(
    scheduler_tasks: SchedulerTasks, tmp_path: Path
) -> None:
    old, root = _old_task(scheduler_tasks, tmp_path)
    opens = f'//B //Nologo "{root / "launcher.vbs"}"'
    whole = {"opens": opens, "triggers": 2, "restarts": 999}

    renamed = powershell(installation.launcher_task_script(root, old.lower(), old))
    assert renamed.returncode == 0, renamed.stderr or renamed.stdout
    assert _tasks_named(old) == [{"name": old.lower(), **whole}]

    # A versão anterior, de volta, acha a mesma tarefa pelo nome dela.
    back = powershell(installation.launcher_task_script(root, old, old.lower()))
    assert back.returncode == 0, back.stderr or back.stdout
    (task,) = _tasks_named(old)
    assert task["name"].lower() == old.lower()
    assert {key: task[key] for key in whole} == whole


@windows_only
def test_a_refused_task_rename_leaves_the_working_task(
    scheduler_tasks: SchedulerTasks, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    old, root = _old_task(scheduler_tasks, tmp_path)
    monkeypatch.setenv("UNIOVER_FAKE_REFUSE_NAME", old.lower())

    done = powershell(installation.launcher_task_script(root, old.lower(), old))

    # São só as letras do nome: a tarefa conferida volta inteira e a troca vale como feita.
    assert done.returncode == 0, done.stderr or done.stdout
    (task,) = _tasks_named(old)
    assert (task["name"], task["triggers"], task["restarts"]) == (old, 2, 999)
    assert task["opens"].endswith('launcher.vbs"')


@windows_only
@pytest.mark.parametrize("spare_refused", [False, True])
def test_a_case_rename_never_loses_the_autostart_task(
    scheduler_tasks: SchedulerTasks,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    spare_refused: bool,
) -> None:
    old, root = _old_task(scheduler_tasks, tmp_path)
    new = old.lower()
    refused = [new, old, *([f"{new}-spare"] if spare_refused else [])]
    monkeypatch.setenv("UNIOVER_FAKE_REFUSE_NAME", ";".join(refused))

    powershell(installation.launcher_task_script(root, new, old))

    # Whatever Windows refuses, one complete task still opens the launcher.
    (task,) = _tasks_named(old) + _tasks_named(f"{new}-spare")
    assert (task["triggers"], task["restarts"]) == (2, 999)
    assert task["opens"].endswith('launcher.vbs"')

    # The next attempt ends with the one task and no spare.
    monkeypatch.delenv("UNIOVER_FAKE_REFUSE_NAME")
    done = powershell(installation.launcher_task_script(root, new, old))
    assert done.returncode == 0, done.stderr or done.stdout
    assert [found["name"] for found in _tasks_named(old)] == [new]
    assert _tasks_named(f"{new}-spare") == []


@windows_only
@pytest.mark.parametrize("changes_letters", [True, False])
@pytest.mark.parametrize(
    ("folder", "description"),
    [("\\", "someone else's"), ("\\Other\\", installation.STARTUP_APP_NAME)],
    ids=["other-description", "other-folder"],
)
def test_a_foreign_task_with_the_name_of_the_spare_is_never_touched(
    scheduler_tasks: SchedulerTasks,
    tmp_path: Path,
    folder: str,
    description: str,
    changes_letters: bool,
) -> None:
    old, root = _old_task(scheduler_tasks, tmp_path)
    new = old.lower() if changes_letters else old
    spare = f"{new}-spare"
    scheduler_tasks.names.append(spare)
    quoted = description.replace("'", "''")
    made = powershell(
        "$a=New-ScheduledTaskAction -Execute 'other.exe' -Argument '/x';"
        "$t=New-ScheduledTaskTrigger -Once -At '2099-01-01';"
        "Register-ScheduledTask -TaskName $env:UNIOVER_TEST_TASK -Action $a -Trigger $t"
        f" -TaskPath '{folder}' -Description '{quoted}' | Out-Null",
        task=spare,
    )
    assert made.returncode == 0, made.stderr
    definition = "Get-ScheduledTask -TaskName $env:UNIOVER_TEST_TASK | ConvertTo-Json -Depth 4"
    before = powershell(definition, task=spare).stdout
    assert "other.exe" in before

    done = powershell(installation.launcher_task_script(root, new, old))

    assert done.returncode == 0, done.stderr or done.stdout
    assert powershell(definition, task=spare).stdout == before
    # The startup task is one and complete. Its letters stay only when the place is taken.
    name = old if folder == "\\" else new
    opens = f'//B //Nologo "{root / "launcher.vbs"}"'
    assert _tasks_named(old) == [{"name": name, "opens": opens, "triggers": 2, "restarts": 999}]


FOREIGN = {
    "other-program": ("\\", "someone else's"),
    "no-description": ("\\", ""),
    "other-folder": ("\\Other\\", installation.STARTUP_APP_NAME),
}


@windows_only
@pytest.mark.parametrize("renamed", [False, True])
@pytest.mark.parametrize("kind", list(FOREIGN))
def test_a_task_of_another_program_is_never_changed_or_removed(
    scheduler_tasks: SchedulerTasks, tmp_path: Path, kind: str, renamed: bool
) -> None:
    """The name alone, today's or the old one, does not make a task ours."""
    folder, description = FOREIGN[kind]
    taken, root = scheduler_tasks.name("Taken"), tmp_path / "UniOver"
    root.mkdir()
    quoted = description.replace("'", "''")
    made = powershell(
        "$a=New-ScheduledTaskAction -Execute 'other.exe' -Argument '/x';"
        "$t=New-ScheduledTaskTrigger -Once -At '2099-01-01';"
        "Register-ScheduledTask -TaskName $env:UNIOVER_TEST_TASK -Action $a -Trigger $t"
        f" -TaskPath '{folder}' -Description '{quoted}' | Out-Null",
        task=taken,
    )
    assert made.returncode == 0, made.stderr
    definition = (
        "Get-ScheduledTask -TaskName $env:UNIOVER_TEST_TASK |"
        f" Where-Object {{ $_.TaskPath -eq '{folder}' }} | ConvertTo-Json -Depth 4"
    )
    before = powershell(definition, task=taken).stdout
    assert "other.exe" in before

    name = scheduler_tasks.name("New") if renamed else taken
    done = powershell(installation.launcher_task_script(root, name, taken))

    assert powershell(definition, task=taken).stdout == before
    # Only a name taken in the root folder keeps ours from being registered, with a code of its own.
    blocked = not renamed and folder == "\\"
    assert done.returncode == (5 if blocked else 0), done.stderr or done.stdout
    assert len(_tasks_named(name)) == (1 if blocked or renamed else 2)


@windows_only
@pytest.mark.parametrize(
    ("execute", "arguments"),
    [
        ("{root}\\uniover.exe", "--run"),
        ("wscript.exe", '//B //Nologo "{root}\\launcher.vbs"'),
        (
            "powershell.exe",
            '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{root}\\launcher.ps1"',
        ),
        (
            "powershell.exe",
            '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{root}\\run-agent.ps1"',
        ),
    ],
    ids=["program", "script-host", "launcher", "wrapper"],
)
def test_a_task_of_an_older_version_is_known_by_what_it_opens(
    scheduler_tasks: SchedulerTasks, tmp_path: Path, execute: str, arguments: str
) -> None:
    name, root = scheduler_tasks.name("Old"), tmp_path / "UniOver"
    root.mkdir()
    made = powershell(
        f"$a=New-ScheduledTaskAction -Execute '{execute.format(root=root)}'"
        f" -Argument '{arguments.format(root=root)}';"
        "$t=New-ScheduledTaskTrigger -Once -At '2099-01-01';"
        "Register-ScheduledTask -TaskName $env:UNIOVER_TEST_TASK -Action $a -Trigger $t | Out-Null",
        task=name,
    )
    assert made.returncode == 0, made.stderr

    done = powershell(installation.launcher_task_script(root, name))

    assert done.returncode == 0, done.stderr or done.stdout
    (task,) = _tasks_named(name)
    assert (task["triggers"], task["restarts"]) == (2, 999)


def test_every_place_that_shows_the_program_uses_the_same_name() -> None:
    runner = RUNNER.read_text(encoding="utf-8")
    assert f"[string]$ProductName = '{NAME}'" in runner
    assert (tray_model.APP_NAME, windows_task_identity.DEFAULT_WINDOWS_NAME) == (NAME, NAME)
    assert tray_promotion.TOOLTIP_PREFIX == NAME
    assert f"Add-Label 'heading' '{NAME}'" in (TOOLS / "tray-host.ps1").read_text(encoding="utf-8")
    for script in (RUNNER, TOOLS / "install-windows.ps1", TOOLS / "uninstall-windows.ps1"):
        # O rótulo de reserva, para quando `windows-startup.json` não abre.
        fallback = re.search(r"\$names = @\{(.+)\}", script.read_text(encoding="utf-8"))
        assert fallback is not None
        assert re.findall(r"= '([^']+)'", fallback.group(1)) == [NAME, NAME]
    assert f'AppName = "{NAME}"' in (WINDOWS_INSTALLER / "Setup.cs").read_text(encoding="utf-8")
    labels = json.loads((TOOLS / "windows-startup.json").read_text(encoding="utf-8"))
    assert {labels["startup_app_name"].lower(), labels["scheduled_task_name"].lower()} == {NAME}


def test_services_and_firewall_rules_change_only_the_label_and_only_when_elevated() -> None:
    installer = (TOOLS / "install-windows.ps1").read_text(encoding="utf-8")
    # O nome interno é o que acha o serviço e a regra de hoje: a etapa aprovada troca, não soma.
    for script, service in (("desktop", "UniOverDesktop"), ("presence", "UniOverPresence")):
        text = (TOOLS / f"install-{script}.ps1").read_text(encoding="utf-8")
        assert f"$ServiceName = '{service}'" in text
        assert re.search(rf"(?m)^\$DisplayName = '{NAME} - ", text)
    rules = re.findall(r"New-NetFirewallRule -Name (\S+) -DisplayName '(\w+) ", installer)
    assert rules == [("'UniOver-SSDP-In'", NAME), ("$directRule", NAME)]
    for rule in ("'UniOver-SSDP-In'", "$directRule"):
        assert (
            f"Get-NetFirewallRule -Name {rule} -ErrorAction SilentlyContinue | Remove-" in installer
        )
    # A partida, que renomeia o resto, não pede administrador nem toca em serviço ou regra.
    runner = RUNNER.read_text(encoding="utf-8")
    task = installation.launcher_task_script(Path("C:/x"))
    for text in (runner, task):
        assert not re.search(r"-Verb RunAs|Set-Service|NetFirewallRule", text)
