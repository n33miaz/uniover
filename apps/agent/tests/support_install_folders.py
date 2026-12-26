"""The folders an install may use and the ones the uninstaller may delete from, in one table.

The installer and the uninstaller have different rules on purpose: a person may install on any
fixed disk, and the uninstaller deletes only inside the profile. Both test files read this table.
"""

import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class FolderCase:
    name: str
    template: str
    installs: bool
    """`install-windows.ps1` accepts the folder."""
    deletes: bool
    """`uninstall-windows.ps1` may delete UniOver items from the folder."""

    def path(self, *, profile: Path, local: Path, other: Path) -> str:
        return self.template.format(
            profile=profile,
            local=local,
            other=other,
            programs=os.environ.get("ProgramFiles", r"C:\Program Files"),
            windows=os.environ.get("SystemRoot", r"C:\Windows"),
        )


def write_mark(folder: Path) -> None:
    """What only the installer leaves in a folder: the commit of the installed version."""
    (folder / "app").mkdir(parents=True, exist_ok=True)
    (folder / "app" / ".version").write_text("a" * 40 + "\n", encoding="ascii")


FOLDER_CASES = (
    FolderCase("fixed", r"{local}\UniOver", installs=True, deletes=True),
    FolderCase("profile", r"{profile}\Docs\UniOver", installs=True, deletes=True),
    # A folder outside the profile stands for another disk: the rule compares only the path.
    FolderCase("other-disk", r"{other}\UniOver", installs=True, deletes=False),
    FolderCase("app-data", r"{local}\Other\UniOver", installs=True, deletes=False),
    FolderCase("program-files", r"{programs}\UniOver", installs=False, deletes=False),
    FolderCase("windows", r"{windows}\UniOver", installs=False, deletes=False),
    FolderCase("network", r"\\server\share\UniOver", installs=False, deletes=False),
)
