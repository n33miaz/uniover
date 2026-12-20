"""The suite tests the package of its own checkout, not another copy on the interpreter's path."""

from pathlib import Path

import uniover_agent

SRC = Path(__file__).resolve().parents[1] / "src"


def test_the_package_is_imported_from_this_checkout() -> None:
    # An editable install of another worktree on a shared interpreter must not shadow these sources.
    assert Path(uniover_agent.__file__).resolve().is_relative_to(SRC)
