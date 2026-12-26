"""What the administrator step may use: the digest, the command and the text that runs first."""

import hashlib
import json
import os
import shutil
import subprocess
import sys
import zipfile
from base64 import b64decode, b64encode
from pathlib import Path

import pytest

from uniover_agent.adapters import elevated_inputs
from uniover_agent.adapters.elevated_inputs import BOOTSTRAP, COMMAND_LIMIT, InputsError
from uniover_agent.adapters.presence_elevation import _current_user_sid, powershell_path

TOOLS = Path(__file__).resolve().parents[1] / "tools"
SCRIPTS = ("install-desktop.ps1", "install-presence.ps1", "unlock-trust.ps1")
on_windows = pytest.mark.skipif(sys.platform != "win32", reason="needs Windows PowerShell")


@pytest.fixture
def tree(tmp_path: Path) -> Path:
    root = tmp_path / "a folder with spaces"
    code = root / "src" / "uniover_agent"
    for name, text in {
        "main.py": "print(1)\n",
        "Zeta.py": "",
        "core/a-b.py": "x\r\n",
        "core/a_b.py": "y",
        "core/__pycache__/a_b.cpython-314.pyc": "bytecode",
    }.items():
        (code / name).parent.mkdir(parents=True, exist_ok=True)
        (code / name).write_bytes(text.encode())
    (root / "pyproject.toml").write_bytes(b"[project]\n")
    (root / "uv.lock").write_bytes(b"lock\n")
    (root / "uv.exe").write_bytes(b"\x00uv\xff")
    return root


def _digest(tree: Path) -> str:
    return elevated_inputs.inputs_digest(tree)


def _powershell(folder: Path, text: str) -> subprocess.CompletedProcess[str]:
    script = folder / "harness.ps1"
    script.write_text(text, encoding="utf-8-sig")
    env = {k: v for k, v in os.environ.items() if k.upper() != "PSMODULEPATH"}
    flags = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", str(script)]
    return subprocess.run(  # noqa: S603 - the system PowerShell with the test's own script
        [str(powershell_path()), *flags],
        capture_output=True,
        text=True,
        env=env,
        check=False,
        timeout=100,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )


def test_the_digest_covers_each_file_outside_the_bytecode_folders(tree: Path) -> None:
    code = ("Zeta.py", "core/a-b.py", "core/a_b.py", "main.py")
    names = ["pyproject.toml", "uv.lock", *(f"src/uniover_agent/{n}" for n in code)]
    lines = [f"{hashlib.sha256((tree / n).read_bytes()).hexdigest()}  {n}" for n in names]
    expected = hashlib.sha256(("\n".join(sorted(lines)) + "\n").encode()).hexdigest()
    assert _digest(tree) == expected
    # The step checks `uv` by itself: a value from this side would prove nothing.
    assert elevated_inputs.inputs_digest(tree, tree / "uv.exe") == expected


def test_a_name_outside_ascii_is_refused(tree: Path) -> None:
    (tree / "src" / "uniover_agent" / "a\u00e7\u00e3o.py").write_text("")
    with pytest.raises(InputsError, match="ASCII"):
        _digest(tree)


def test_a_link_in_the_code_is_refused(tree: Path) -> None:
    link, target = tree / "src" / "uniover_agent" / "extra", tree / "outside"
    target.mkdir()
    if sys.platform == "win32":
        import _winapi  # noqa: PLC0415

        _winapi.CreateJunction(str(target), str(link))
    else:
        link.symlink_to(target, target_is_directory=True)
    with pytest.raises(InputsError, match="link"):
        _digest(tree)


@on_windows
def test_windows_powershell_gives_the_same_digest_for_its_copies(tree: Path) -> None:
    def quoted(path: Path) -> str:
        return "'" + str(path).replace("'", "''") + "'"

    app = tree / "app copy"
    app.mkdir()
    done = _powershell(
        tree,
        f". {quoted(TOOLS / 'install-presence.ps1')} -Action install -Source {quoted(tree)}\n"
        f"Copy-AgentCode {quoted(app)}\n"
        f"Get-InputsDigest {quoted(app)}\n",
    )
    assert done.stdout.strip() == _digest(tree), done.stderr
    assert not list(app.rglob("*.pyc"))


# Loads the functions of the installer and answers as the agent of the installed folder would.
PLAN_HARNESS = r"""
$ErrorActionPreference = 'Stop'
$ast = [Management.Automation.Language.Parser]::ParseFile('INSTALLER', [ref]$null, [ref]$null)
$kind = [Management.Automation.Language.FunctionDefinitionAst]
$names = 'Get-Sha256', 'Get-PackageBytes', 'Get-ReleaseInputs', 'Get-DesktopPlan'
foreach ($found in $ast.FindAll({ param($n) $n -is $kind -and $names -contains $n.Name }, $true)) {
    . ([scriptblock]::Create($found.Extent.Text))
}
function Invoke-Native { @{ Code = 0; Output = 'UNIOVER-DESKTOP=PLAN' } }
function Write-InstallLog([string]$Message) { [Console]::Error.WriteLine($Message) }
Add-Type -AssemblyName System.IO.Compression
$Package = 'PACKAGE'
$source = 'INSTALLED'
if (Get-Command Get-ReleaseInputs -ErrorAction SilentlyContinue) {
    $memory = New-Object IO.MemoryStream(, (Get-PackageBytes))
    $script:releaseInputs = Get-ReleaseInputs (New-Object IO.Compression.ZipArchive($memory))
}
Get-DesktopPlan 'uv'
"""


@on_windows
def test_the_installer_expects_the_files_of_its_package_not_the_installed_ones(
    tmp_path: Path,
) -> None:
    agent = TOOLS.parent
    installed = tmp_path / "app"
    for name in ("src/uniover_agent", "tools"):
        shutil.copytree(agent / name, installed / name)
    for name in ("pyproject.toml", "uv.lock"):
        shutil.copy2(agent / name, installed / name)
    package = tmp_path / "agent.zip"
    with zipfile.ZipFile(package, "w") as bundle:
        for path in installed.rglob("*"):
            if path.is_file() and "__pycache__" not in path.parts:
                name = path.relative_to(installed).as_posix()
                bundle.write(path, f"uniover-abc/apps/agent/{name}")
        bundle.writestr("uniover-abc/apps/agent/README.md", "outside the step")
    digest = elevated_inputs.inputs_digest(installed)
    script = installed / "tools" / "install-desktop.ps1"
    expected = json.loads(b64decode(elevated_inputs.step_data(script, SCRIPTS, [])))["Hashes"]

    # Everything changes and the agent hashes the changed files: its values match them.
    for path in (script, installed / "src" / "uniover_agent" / "main.py"):
        path.write_bytes(path.read_bytes() + b"\n")
    values = ["-Action", "uninstall", "-Source", str(installed), "-PythonVersion", "other"]
    values += ["-InputsDigest", elevated_inputs.inputs_digest(installed)]
    text = PLAN_HARNESS
    for old, new in {
        "INSTALLER": str(TOOLS / "install-windows.ps1"),
        "PLAN": elevated_inputs.step_data(script, SCRIPTS, values),
        "PACKAGE": str(package),
        "INSTALLED": str(installed),
    }.items():
        text = text.replace(f"'{old}'", f"'{new}'").replace(f"={old}'", f"={new}'")
    done = _powershell(tmp_path, text)
    step = json.loads(b64decode(done.stdout.strip()))
    assert step == {
        "Action": "install",
        "Source": str(installed),
        "Script": str(script),
        "Hashes": expected,
        "InputsDigest": digest,
    }, done.stderr


def _installer_block() -> str:
    text = (TOOLS / "install-windows.ps1").read_text(encoding="ascii")
    (block,) = [part for part in text.split("@'\n")[1:] if "__DESKTOP__" in part.split("\n'@")[0]]
    return block.split("\n'@")[0]


def test_the_installer_carries_the_same_first_text() -> None:
    assert _installer_block().count(BOOTSTRAP) == 1


def _long_step(monkeypatch: pytest.MonkeyPatch) -> str:
    monkeypatch.setattr(elevated_inputs, "_sha256", lambda _path: "f" * 64)
    source = "C:\\" + "a" * 257
    arguments = ["-Action", "install", "-Source", source, "-Uv", source]
    arguments += ["-RequesterSid", "S-1-5-21-4294967295-4294967295-4294967295-4294967295"]
    arguments += ["-UnlockDevice", "p" * 64, "-UnlockKeys", ",".join(["K" * 44] * 2)]
    arguments += ["-InputsDigest", "f" * 64]
    script = Path(source + "\\tools\\install-desktop.ps1")
    return elevated_inputs.step_data(script, SCRIPTS, arguments)


def test_the_longest_commands_stay_under_the_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    data = _long_step(monkeypatch)
    assert len(elevated_inputs.pinned_parameters(data)) < COMMAND_LIMIT
    grants = "power-ac,network-card-power,tv-discovery-firewall,direct-channel-firewall"
    rule = "UniOver-Direct-UDP-In-S-1-5-21-4294967295-4294967295-4294967295-4294967295"
    text = _installer_block().replace("\n", "\r\n").replace("__DESKTOP__", data)
    text = text.replace("__GRANTS__", grants).replace("__DIRECT_RULE__", rule)
    text = text.replace("__AGENT_PYTHON__", "C:\\" + "a" * 257)
    length = len(b64encode(text.encode("utf-16-le")))
    assert length < COMMAND_LIMIT, length


# Stands in for `install-desktop.ps1`: a marker with where it ran, what it received and who may
# write there.
STAND_IN = r"""param([string]$Action, [string]$Source, [switch]$AllowInsecure)
$rules = (Get-Item -LiteralPath $PSScriptRoot).GetAccessControl().GetAccessRules($true, $true,
    [Security.Principal.SecurityIdentifier])
$said = @{ folder = $PSScriptRoot; source = $Source; insecure = [bool]$AllowInsecure
    sids = @($rules | ForEach-Object { $_.IdentityReference.Value })
    files = @(Get-ChildItem -LiteralPath $PSScriptRoot | ForEach-Object { $_.Name }) }
[IO.File]::WriteAllText('MARKER', (ConvertTo-Json $said))
exit 4
"""
VALUE = "C:\\it's $(throw 'ran') \u00e7"


class Step:
    """The first text over a test folder in place of `%ProgramFiles%`, owned by this account."""

    def __init__(self, root: Path) -> None:
        self.root, self.marker = root, root / "marker.json"
        self.programs = root / "program files"
        self.tools = root / "tools"
        for folder in (self.programs, self.tools):
            folder.mkdir()
        text = STAND_IN.replace("MARKER", str(self.marker))
        (self.tools / "install-desktop.ps1").write_text(text, encoding="ascii")
        (self.tools / "install-presence.ps1").write_text("# loaded\n", encoding="ascii")
        arguments = ["-Action", "install", "-Source", VALUE, "-AllowInsecure"]
        script = self.tools / "install-desktop.ps1"
        self.data = elevated_inputs.step_data(script, ["install-presence.ps1"], arguments)

    def run(self) -> int:
        encoded = elevated_inputs.pinned_parameters(self.data).split()[-1]
        text = b64decode(encoded).decode("utf-16-le")
        folder = f"$root = '{self.programs}'"
        for old, new in {
            "$root = [Environment]::GetFolderPath('ProgramFiles')": folder,
            "'S-1-5-32-544'": f"'{_current_user_sid()}'",
        }.items():
            assert text.count(old) == 1
            text = text.replace(old, new)
        return _powershell(self.root, text).returncode


@pytest.fixture
def step(tmp_path: Path) -> Step:
    return Step(tmp_path)


@on_windows
def test_only_the_protected_copies_run_and_they_leave_by_name(step: Step) -> None:
    assert step.run() == elevated_inputs.EXIT_HELPER_LATE  # the code of the script itself
    said = json.loads(step.marker.read_text(encoding="utf-8"))
    assert Path(said["folder"]).parent == step.programs / "UniOver" / "elevated"
    assert said["source"] == VALUE
    assert said["insecure"] is True
    assert sorted(said["files"]) == ["install-desktop.ps1", "install-presence.ps1"]
    assert set(said["sids"]) == {_current_user_sid(), "S-1-5-18"}
    assert list(step.programs.iterdir()) == []


@on_windows
@pytest.mark.parametrize("name", ["install-desktop.ps1", "install-presence.ps1"])
@pytest.mark.parametrize("change", ["other", "missing"])
def test_a_script_changed_after_the_check_never_runs(step: Step, name: str, change: str) -> None:
    script = step.tools / name
    if change == "missing":
        script.unlink()
    else:
        script.write_text(script.read_text(encoding="ascii") + "\n", encoding="ascii")
    assert step.run() == elevated_inputs.EXIT_CHANGED
    assert not step.marker.exists()
    assert list(step.programs.iterdir()) == []


@on_windows
def test_a_link_where_the_copies_go_is_refused(step: Step) -> None:
    import _winapi  # noqa: PLC0415

    outside = step.root / "outside"
    outside.mkdir()
    _winapi.CreateJunction(str(outside), str(step.programs / "UniOver"))
    assert step.run() == 1
    assert not step.marker.exists()
    assert not list(outside.rglob("*.ps1"))
