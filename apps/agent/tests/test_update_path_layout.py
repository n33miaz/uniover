import os
from pathlib import Path

import pytest

from uniover_agent.adapters import installation

from .support_update_path import system_installation_folder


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
