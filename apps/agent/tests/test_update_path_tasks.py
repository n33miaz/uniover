from pathlib import Path

import pytest

from uniover_agent.adapters import installation
from uniover_agent.adapters.installation import launcher_task_script

from .scheduler_tasks import SchedulerTasks, powershell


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
