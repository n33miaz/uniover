# ruff: noqa: E501 - scripts de PowerShell em texto
"""Install folder that is a link, or sits below one."""

from contextlib import nullcontext
from pathlib import Path

import pytest

from .support_install_folders import cloud_folder
from .support_install_script import (
    ATTEMPT,
    OTHER_ACCOUNT,
    keeps_its_access_list,
    linked,
    pytestmark,
    refused,
    result,
    run,
    short,
)

__all__ = ["pytestmark", "short"]


@pytest.mark.parametrize(
    ("kind", "attribute", "link"),
    [
        ("plain", False, False),
        ("cloud", True, False),
        ("junction", True, True),
        ("symbolic", True, True),
        ("missing", None, True),
    ],
)
def test_only_what_puts_another_folder_in_its_place_is_a_link(
    short: Path, kind: str, attribute: bool | None, link: bool
) -> None:
    folder = short / "pai" / "pasta"
    body = """
$attribute = 'None'
try { $attribute = [bool]([IO.File]::GetAttributes($env:UNIOVER_TEST_PATH) -band [IO.FileAttributes]::ReparsePoint) } catch { }
Out-Result ([string]$attribute + '|' + (Test-FolderLink $env:UNIOVER_TEST_PATH))
"""
    if kind in ("junction", "symbolic"):
        body = linked(folder, short / "alvo", kind) + body
    elif kind == "plain":
        folder.mkdir(parents=True)
    with cloud_folder(folder) if kind == "cloud" else nullcontext():
        done, out = run(short, body, path=str(folder))
    assert done.returncode == 0, done.stderr
    assert result(out) == f"{attribute}|{link}"


@pytest.mark.parametrize("kind", ["junction", "symbolic"])
def test_a_reinstall_in_a_folder_that_is_a_link_stops_and_changes_nothing(
    short: Path, kind: str
) -> None:
    existing, target = short / "Antiga" / "UniOver", short / "alvo"
    body = linked(existing, target, kind) + "Set-Layout $existingBase\n" + ATTEMPT
    done, out = run(short, body, existing=existing)
    assert done.returncode == 0, done.stderr
    assert result(out) == OTHER_ACCOUNT
    log = (short / "fixa" / "logs" / "instalacao.log").read_text(encoding="utf-8")
    assert "Essa pasta e um link" in log
    keeps_its_access_list(short, target)


@pytest.mark.parametrize("kind", ["junction", "symbolic"])
def test_a_first_install_in_a_folder_that_is_a_link_changes_nothing(short: Path, kind: str) -> None:
    chosen, target = short / "Escolhida", short / "alvo"
    said = refused(short, linked(chosen / "UniOver", target, kind) + ATTEMPT, chosen)
    assert "Essa pasta e um link" in said
    keeps_its_access_list(short, target)


@pytest.mark.parametrize("kind", ["junction", "symbolic"])
def test_a_reinstall_below_a_link_stops_and_changes_nothing(short: Path, kind: str) -> None:
    above, target = short / "links" / "Antiga", short / "alvo"
    body = linked(above, target, kind) + "Set-Layout $existingBase\n" + ATTEMPT
    (target / "UniOver").mkdir()
    done, out = run(short, body, existing=above / "UniOver")
    assert done.returncode == 0, done.stderr
    assert result(out) == OTHER_ACCOUNT
    log = (short / "fixa" / "logs" / "instalacao.log").read_text(encoding="utf-8")
    assert "Essa pasta e um link" in log
    assert list((target / "UniOver").iterdir()) == []
    keeps_its_access_list(short, target / "UniOver")


def test_a_link_that_appears_above_a_new_folder_is_refused_before_it_is_closed(
    short: Path,
) -> None:
    chosen, target = short / "links" / "Escolhida", short / "alvo"
    body = linked(chosen, target)
    (target / "UniOver").mkdir()
    # The first look at the folders above saw no link yet.
    body += "function Assert-ClosedPath { }\n" + ATTEMPT
    assert "Essa pasta e um link" in refused(short, body, chosen)
    keeps_its_access_list(short, target / "UniOver")
