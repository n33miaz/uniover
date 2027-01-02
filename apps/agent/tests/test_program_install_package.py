"""Installation made by the downloaded installer: options, local package and no browser.

The functions come from `install-windows.ps1` itself and run in Windows PowerShell 5.1 on temporary
folders. Nothing is installed.
"""

import hashlib
import re
from pathlib import Path

import pytest

from .test_installer_swap import (
    GOOD,
    INSTALLER,
    POWERSHELL,
    SHA,
    installed,
    package,
    run,
    untouched,
)

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


SETUP = Path(__file__).parents[2] / "windows-installer" / "Setup.cs"
OFFLINE = (
    "function Invoke-RestMethod { throw 'network used' }\n"
    "function Invoke-WebRequest { throw 'network used' }\n"
    "$Package = $env:UNIOVER_TEST_ZIP\n"
)


def local_package(commit: str) -> str:
    return f"{OFFLINE}$Commit = '{commit}'\nGet-AgentSource $source"


def test_the_script_declares_every_option_the_program_passes() -> None:
    line = SETUP.read_text(encoding="utf-8")
    line = line[line.index("string InstallArguments(") : line.index("void PlaceExecutable(")]
    passed = set(re.findall(r'" -([A-Z][A-Za-z0-9]+)', line)) - {"NoProfile"}
    script = INSTALLER.read_text(encoding="utf-8")
    declared = set(re.findall(r"\$(\w+)", script[: script.index("$ErrorActionPreference")]))
    assert passed >= {"Package", "Commit", "NoBrowser", "Ref", "SecureDesktop", "InstallDir"}
    assert "PackageSha256" in passed
    assert passed <= declared


def test_a_local_package_is_installed_without_the_network(tmp_path: Path) -> None:
    app = installed(tmp_path)
    done = run(tmp_path, local_package(SHA), package(GOOD))
    assert done.returncode == 0, done.stderr
    assert (app / ".version").read_text(encoding="ascii").strip() == SHA
    assert (app.parent / "app.previous" / "marca.txt").is_file()
    assert (tmp_path / "pacote.zip").is_file()


@pytest.mark.parametrize("commit", ["d" * 40, "", "main"])
def test_a_local_package_of_another_commit_is_refused(tmp_path: Path, commit: str) -> None:
    app = installed(tmp_path)
    done = run(tmp_path, local_package(commit), package(GOOD))
    assert done.returncode != 0
    assert "network used" not in done.stderr
    untouched(app)


def test_a_package_other_than_the_one_in_the_program_is_refused(tmp_path: Path) -> None:
    app = installed(tmp_path)
    good = package(GOOD)
    other = package({**GOOD, "apps/agent/src/uniover_agent/main.py": b"print('outro')\n"})
    expected = f"$PackageSha256 = '{hashlib.sha256(good).hexdigest()}'\n"
    done = run(tmp_path, expected + local_package(SHA), other)
    assert done.returncode != 0
    assert "mudaram durante a instalacao" in done.stderr
    untouched(app)


def test_the_package_is_read_once(tmp_path: Path) -> None:
    app = installed(tmp_path)
    good = package(GOOD)
    body = (
        f"$PackageSha256 = '{hashlib.sha256(good).hexdigest()}'\n{OFFLINE}$Commit = '{SHA}'\n"
        "Get-PackageBytes | Out-Null\n"
        "[System.IO.File]::WriteAllText($Package, 'outro')\n"
        "Get-AgentSource $source"
    )
    done = run(tmp_path, body, good)
    assert done.returncode == 0, done.stderr
    assert (app / "src/uniover_agent/main.py").read_bytes() == b"print('novo')\n"


@pytest.mark.parametrize(("no_browser", "opened"), [("$true", ""), ("$false", "opened")])
def test_no_browser_keeps_the_page_closed(tmp_path: Path, no_browser: str, opened: str) -> None:
    body = (
        "function Start-Process { param($FilePath) Write-Output 'opened' }\n"
        f"$pageFile = 'page.html'\n$NoBrowser = {no_browser}\nOpen-Page"
    )
    done = run(tmp_path, body, b"", "Open-Page")
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == opened
