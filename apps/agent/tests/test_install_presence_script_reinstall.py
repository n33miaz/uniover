"""Reinstalação, falha no meio e remoção: a instalação anterior volta ou sai sem seguir links."""

import sys
from pathlib import Path

import pytest

from tests.support_presence_script import (
    HARNESS,
    OLD_BINARY,
    SCRIPT,
    Layout,
    assert_previous_is_back,
    junction,
    layout_fixture,  # noqa: F401
    read,
    run_harness,
    write,
)

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell só no Windows")


def test_a_reinstall_that_fails_after_replacing_app_brings_the_previous_service_back(
    layout: Layout,
) -> None:
    run = run_harness(layout, HARNESS, fail_at="pip")
    assert run.result.startswith("failed: uv pip install falhou")
    assert_previous_is_back(layout)
    assert run.calls[-2:] == [f"set-binary:{OLD_BINARY}", "start-previous"]
    assert "start-new" not in run.calls


def test_a_reinstall_that_fails_to_start_also_brings_the_previous_token_back(
    layout: Layout,
) -> None:
    run = run_harness(layout, HARNESS, fail_at="start")
    assert run.result.startswith("failed: o servico novo nao subiu")
    assert_previous_is_back(layout)
    assert run.calls[-2:] == [f"set-binary:{OLD_BINARY}", "start-previous"]


def test_a_successful_reinstall_drops_the_previous_copy_without_following_links(
    layout: Layout,
) -> None:
    victim = layout.root / "fora" / "importante.txt"
    write(victim, "nao apagar")
    junction(layout.program / "app" / "link", victim.parent)
    run = run_harness(layout, HARNESS)
    assert run.result == "ok"
    assert (layout.program / "app" / "uniover_agent" / "main.py").is_file()
    assert read(layout.program / "python" / "marker.txt") == "new"
    assert read(layout.data / "token.bin") == "new"
    assert not (layout.program / "app.previous").exists()
    assert not (layout.program / "python.previous").exists()
    assert not (layout.data / "token.bin.previous").exists()
    assert read(victim) == "nao apagar"
    assert "start-previous" not in run.calls


def test_the_removal_script_stays_in_a_folder_only_administrators_write(layout: Layout) -> None:
    run = run_harness(layout, HARNESS)
    assert run.result == "ok"
    tools = layout.program / "app" / "tools"
    assert [path.name for path in tools.iterdir()] == [SCRIPT.name]
    assert (tools / SCRIPT.name).read_bytes() == SCRIPT.read_bytes()
    (acl,) = [call for call in run.calls if call.startswith(f"acl:{tools}|")]
    assert "S-1-5-32-545=ReadAndExecute" in acl


def test_a_leftover_from_an_interrupted_run_does_not_block_the_reinstall(layout: Layout) -> None:
    write(layout.program / "app.previous" / "marker.txt", "older")
    write(layout.data / "token.bin.previous", "older")
    run = run_harness(layout, HARNESS)
    assert run.result == "ok"
    assert not (layout.program / "app.previous").exists()
    assert not (layout.data / "token.bin.previous").exists()


def test_an_interrupted_reinstall_keeps_the_working_copy_for_the_next_attempt(
    layout: Layout,
) -> None:
    # Simulates a run killed after the working install was set aside and a partial one was staged.
    for folder in ("app", "python"):
        (layout.program / folder).rename(layout.program / f"{folder}.previous")
        write(layout.program / folder / "partial.txt", "partial")
    for name in ("presence.json", "token.bin"):
        (layout.data / name).rename(layout.data / f"{name}.previous")
    write(layout.program / "install.pending", "")
    run = run_harness(layout, HARNESS, fail_at="pip")
    assert run.result.startswith("failed: uv pip install falhou")
    assert_previous_is_back(layout)
    assert not (layout.program / "app" / "partial.txt").exists()
    assert not (layout.program / "install.pending").exists()


def test_a_restore_that_cannot_finish_keeps_the_marker_and_the_working_copy(
    layout: Layout,
) -> None:
    for folder in ("app", "python"):
        (layout.program / folder).rename(layout.program / f"{folder}.previous")
        write(layout.program / folder / "partial.txt", "partial")
    write(layout.program / "install.pending", "")
    # An open handle keeps the partial folder from being removed, so the restore of app fails.
    with (layout.program / "app" / "partial.txt").open("r"):
        run = run_harness(layout, HARNESS)
    assert run.result == "failed: nao consegui devolver a instalacao anterior interrompida"
    assert "start-previous" not in run.calls
    assert (layout.program / "install.pending").exists()
    assert read(layout.program / "app.previous" / "marker.txt") == "old"


def test_a_successful_reinstall_leaves_no_pending_marker(layout: Layout) -> None:
    run = run_harness(layout, HARNESS)
    assert run.result == "ok"
    assert not (layout.program / "install.pending").exists()


def test_a_first_install_that_fails_leaves_nothing_half_done(tmp_path: Path) -> None:
    lay = Layout(tmp_path)
    write(tmp_path / "source" / "src" / "uniover_agent" / "main.py", "# novo\n")
    write(tmp_path / "source" / "pyproject.toml", "")
    write(tmp_path / "source" / "uv.lock", "")
    run = run_harness(lay, HARNESS, fail_at="pip", binary="")
    assert run.result.startswith("failed: uv pip install falhou")
    assert not lay.program.exists()
    assert "set-binary" not in " ".join(run.calls)


def test_uninstall_removes_the_known_files_of_trusted_folders(layout: Layout) -> None:
    write(layout.data / "logs" / "presence.log", "log")
    run = run_harness(layout, HARNESS, action="uninstall")
    assert run.result == "ok"
    assert not layout.data.exists()
    assert not layout.program.exists()
    assert "delete-service" in run.calls


def test_uninstall_never_deletes_through_a_planted_link(layout: Layout) -> None:
    victim = layout.root / "fora" / "presence.log"
    write(victim, "de outra conta")
    (layout.data / "logs").rmdir()
    junction(layout.data / "logs", victim.parent)
    run = run_harness(layout, HARNESS, action="uninstall")
    assert run.result == "ok"
    assert read(victim) == "de outra conta"
    assert read(layout.data / "token.bin") == "old"  # pasta suspeita: os dados ficam
    assert not layout.program.exists()  # o programa sai mesmo assim
