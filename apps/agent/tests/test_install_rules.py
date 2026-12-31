# ruff: noqa: E501 - PowerShell scripts as text
"""One way to decide that a process is ours and that a path stays inside its folder.

`tools/install-rules.ps1` holds both rules. A script that runs alone (downloaded by itself, copied to
the fixed folder, or started when `app` is missing) cannot load a file beside it, so it carries the
same text between two marks, compared here. The other tests read the scripts and refuse a place that
stops a process, or that deletes, moves or writes to a joined path, outside those rules.
"""

import os
import re
import subprocess
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import pytest

TOOLS = Path(__file__).parents[1] / "tools"
RULES = TOOLS / "install-rules.ps1"
CARRIERS = ("install-windows.ps1", "launcher.ps1", "run-agent.ps1", "uninstall-windows.ps1")
# The scripts of the user that remove a whole folder.
REMOVERS = ("install-windows.ps1", "run-agent.ps1")
START = "# --- install-rules.ps1: start ---"
END = "# --- install-rules.ps1: end ---"
REMOVAL = tuple(mark.replace(".ps1:", ".ps1 (removal):") for mark in (START, END))
MAIN = "(script)"
# The installer runs alone, so it carries the access functions of the elevated step.
JUDGES = ("install-windows.ps1", "install-presence.ps1")

PROCESS_RULE = re.compile(r"\b(?:Test-OwnProcess|Test-RunsFrom)\b")
PATH_RULE = re.compile(
    r"\b(?:Test-InsideRoot|Resolve-InsideRoot|Assert-InsideRoot|Test-OwnShortcut)\b"
)

# (script, function): why the place needs no rule. A place that is gone has to leave the list.
PROCESS_EXCEPTIONS = {
    ("install-presence.ps1", "Stop-PresenceService"): "a service of ours, by its fixed name",
    ("install-windows.ps1", "Test-AgentProgram"): "the probe it started, by its handle",
    ("launcher.ps1", "Stop-SupervisorTree"): "the supervisor it started, by its handle",
    ("run-agent.ps1", "Invoke-Bounded"): "the child it started, by its handle and job",
    ("run-agent.ps1", "Stop-ProcessTrees"): "trees of roots already chosen, by id and start time",
    ("run-agent.ps1", "Stop-TrackedAgent"): "the agent it started, by its handle",
    ("run-agent.ps1", "Stop-Tree"): "a process it started, by its handle",
    ("run-agent.ps1", "Test-TrayProgram"): "the check it started, by its handle",
}
_ELEVATED = "elevated script with a list of its own (Remove-ProgramFolder), links refused"
PATH_EXCEPTIONS = {
    ("install-presence.ps1", "New-ProtectedFolder"): _ELEVATED,
    ("install-presence.ps1", "Remove-TreeNoFollow"): _ELEVATED,
    ("install-presence.ps1", "Remove-EmptyFolder"): _ELEVATED,
    ("install-presence.ps1", "Remove-DataFile"): _ELEVATED,
    ("install-presence.ps1", "Move-Entry"): _ELEVATED,
    ("install-presence.ps1", "Copy-AgentCode"): _ELEVATED,
    ("install-presence.ps1", "Copy-ProtectedScripts"): _ELEVATED,
    ("install-presence.ps1", "Write-NewFile"): _ELEVATED,
    ("install-windows.ps1", "Write-Config"): "always the fixed $config",
    ("install-windows.ps1", "Test-InstallFolder"): "the folder being chosen: there is no root yet",
    ("launcher.ps1", "Send-Beacon"): "a mark whose name comes from fixed codes",
    ("run-agent.ps1", "Send-Beacon"): "a mark whose name comes from fixed codes",
    ("run-agent.ps1", "Move-FileOver"): "both names are fixed by the callers",
    ("run-agent.ps1", "Remove-StaleChildOutputs"): "files listed from $runtime itself",
    ("uninstall-windows.ps1", "Remove-OwnedItems"): "the root itself, only when it is empty",
}

STOPS = re.compile(
    r"\bStop-Process\s+-|\btaskkill(?:\.exe)?\s+/|\.Kill\(|::TerminateJobObject\(|\bStop-Service\b",
    re.IGNORECASE,
)
CMDLET = re.compile(
    r"\b(?:Remove-Item|Move-Item|Rename-Item|Copy-Item|New-Item|Set-Content|Add-Content|Out-File)\b"
    r"|-OutFile\b",
    re.IGNORECASE,
)
METHOD = re.compile(
    r"\[(?:System\.)?IO\.(?:File|Directory|Compression\.ZipFile(?:Extensions)?)\]::"
    r"(Delete|Move|Copy|Replace|Create\w*|WriteAll\w+|AppendAll\w+|ExtractTo\w+)\(",
    re.IGNORECASE,
)
# A folder that goes or moves whole takes everything in it: a fixed name does not excuse it.
WHOLE_FOLDER = re.compile(
    r"\bRemove-Item\b.*-Recurse\b|\[(?:System\.)?IO\.Directory\]::(?:Move|Delete)\(", re.IGNORECASE
)
TARGET_OPTION = re.compile(r"-(?:LiteralPath|Path|Destination|FilePath|OutFile)\s+", re.IGNORECASE)
# The install folder and the fixed folder are the roots themselves, not a name joined to one.
FIXED = ("env", "null", "true", "false", "base", "anchor")
# Names that come from the disk are not written in the script.
READ = re.compile(r"\b(?:Get-ChildItem|Get-Content|ConvertFrom-Json)\b|::ReadAll")
PIPED = re.compile(r"\|\s*(?:Remove|Move|Copy)-Item\b", re.IGNORECASE)
VARIABLE = re.compile(r"\$(?:script:)?(\w+)", re.IGNORECASE)


@dataclass(frozen=True)
class Place:
    script: str
    function: str
    line: int
    text: str

    @property
    def key(self) -> tuple[str, str]:
        return self.script, self.function

    def __str__(self) -> str:
        return f"{self.script}:{self.line} {self.function}: {self.text}"


@dataclass(frozen=True)
class Body:
    """The code of one function, or what a script runs outside its functions."""

    script: str
    name: str
    lines: tuple[tuple[int, str], ...]

    @property
    def text(self) -> str:
        return "\n".join(line for _, line in self.lines)


def bodies(name: str, source: str) -> list[Body]:
    """The functions of a script (closed by a `}` in the first column) and the rest of it."""
    found: list[Body] = []
    outside: list[tuple[int, str]] = []
    inside: list[tuple[int, str]] = []
    current = ""
    here_string = False
    for number, line in enumerate(source.splitlines(), 1):
        if here_string:
            here_string = not line.startswith(("'@", '"@'))
            continue
        here_string = line.rstrip().endswith(("@'", '@"'))
        opened = re.match(r"function ([\w-]+)", line)
        if opened and not current:
            current, inside = opened[1], []
        if not line.lstrip().startswith("#"):
            (inside if current else outside).append((number, line))
        if current and (line == "}" or (opened and line.rstrip().endswith("}"))):
            found.append(Body(name, current, tuple(inside)))
            current = ""
    assert not current, f"{name}: {current} is not closed in the first column"
    return [*found, Body(name, MAIN, tuple(outside))]


def argument(text: str) -> str:
    """The first argument at the start of `text`, with its parentheses and quotes whole."""
    depth, quote = 0, ""
    for index, char in enumerate(text):
        if quote:
            quote = "" if char == quote else quote
        elif char in "'\"":
            quote = char
        elif char in "([{":
            depth += 1
        elif char in ")]}":
            if depth == 0:
                return text[:index]
            depth -= 1
        elif depth == 0 and char in " ,;|":
            return text[:index]
    return text


def targets(line: str) -> Iterator[str]:
    """What a line deletes, moves or writes to."""
    for call in METHOD.finditer(line):
        rest = line[call.end() :]
        first = argument(rest)
        if call[1].lower() not in ("copy", "extracttofile", "extracttodirectory"):
            yield first
        if call[1].lower() in ("copy", "move", "extracttofile", "extracttodirectory"):
            yield argument(rest[len(first) :].lstrip(", "))
    for call in CMDLET.finditer(line):
        rest = line[call.start() :].split("|", maxsplit=1)[0]
        copies = rest.lower().startswith("copy-item")
        for option in TARGET_OPTION.finditer(rest):
            if not copies or option[0].lower().startswith("-destination"):
                yield argument(rest[option.end() :])


def computed(expression: str, body: Body, seen: frozenset[str] = frozenset()) -> bool:
    """The path ends in a name that is not written in the script: joined with a variable, received
    as a parameter, or taken from a list that is not of fixed names."""
    joined = re.search(r"\bJoin-Path\s+", expression)
    if joined:
        rest = expression[joined.end() :]
        parent = argument(rest)
        child = rest[len(parent) :].lstrip()
        names = {name.lower() for name in VARIABLE.findall(argument(child))}
        return computed(parent, body, seen) or any(
            name not in seen and listed(name, body, seen | {name}) for name in names
        )
    head, *tail = re.split(r"\s\+\s", expression)
    if any("$" in part for part in tail):
        return True
    return any(
        name not in seen and listed(name, body, seen | {name})
        for name in (found.lower() for found in VARIABLE.findall(head))
    )


def listed(name: str, body: Body, seen: frozenset[str] = frozenset()) -> bool:
    """The variable was not given a fixed value in this body."""
    if name in FIXED:
        return False
    text = body.text
    first = body.lines[0][1] if body.lines else ""
    if body.name != MAIN and re.search(rf"\$?{name}\b", first.partition("(")[2], re.IGNORECASE):
        return True
    values = re.findall(rf"foreach \(\${name} in (.*)", text, re.IGNORECASE)
    values += re.findall(rf"(?m)\$(?:script:)?{name} \+?= (.*)$", text, re.IGNORECASE)
    return any(bool(READ.search(value)) or computed(value, body, seen | {name}) for value in values)


def path_places(body: Body) -> Iterator[Place]:
    for number, line in body.lines:
        if "'Env:" in line:
            continue
        whole = WHOLE_FOLDER.search(line) or PIPED.search(line)
        if whole or any(computed(target, body) for target in targets(line)):
            yield Place(body.script, body.name, number, line.strip())


def stop_places(body: Body) -> Iterator[Place]:
    for number, line in body.lines:
        if STOPS.search(line):
            yield Place(body.script, body.name, number, line.strip())


def all_bodies() -> list[Body]:
    return [
        body
        for path in sorted(TOOLS.glob("*.ps1"))
        for body in bodies(path.name, path.read_text(encoding="utf-8-sig"))
    ]


def shared_text(path: Path, start: str = START, end: str = END) -> str:
    text = path.read_text(encoding="ascii")
    assert (text.count(start), text.count(end)) == (1, 1), path.name
    return text[text.index(start) : text.index(end)]


@pytest.mark.parametrize("name", CARRIERS)
def test_every_script_carries_the_same_rules(name: str) -> None:
    assert shared_text(TOOLS / name) == shared_text(RULES), f"copy the rules of {RULES.name}"


@pytest.mark.parametrize("name", [*REMOVERS, "uninstall-windows.ps1"])
def test_every_script_that_removes_a_folder_carries_the_same_removal(name: str) -> None:
    copy = shared_text(TOOLS / name, *REMOVAL)
    assert copy == shared_text(RULES, *REMOVAL), f"copy the removal of {RULES.name}"
    assert not re.search(r"\bRemove-Item\b.*-Recurse\b", (TOOLS / name).read_text("ascii"))


def test_the_launcher_checks_a_folder_with_the_text_of_the_installer() -> None:
    marks = [mark.replace(RULES.name, "install-windows.ps1") for mark in (START, END)]
    copies = [shared_text(TOOLS / name, *marks) for name in ("install-windows.ps1", "launcher.ps1")]
    assert copies[0] == copies[1]
    assert "function Protect-InstallFolder(" in copies[0]


def function_text(name: str, function: str) -> str:
    text = (TOOLS / name).read_text(encoding="ascii")
    start = text.index(f"\nfunction {function}(") + 1
    return text[start : text.index("\n}\n", start)]


def test_creation_and_removal_own_a_shortcut_by_the_same_text() -> None:
    assert function_text("run-agent.ps1", "Test-OwnShortcut") == function_text(
        "uninstall-windows.ps1", "Test-OwnShortcut"
    )


@pytest.mark.parametrize(
    ("name", "scripts"),
    [
        ("Test-BroadAccess", (*JUDGES, "uninstall-windows.ps1", "launcher.ps1")),
        ("Test-OpenToOthers", (*JUDGES, "uninstall-windows.ps1", "launcher.ps1")),
        ("Get-InputAncestors", (*JUDGES, "launcher.ps1")),
    ],
)
def test_every_script_judges_a_folder_like_the_elevated_step(
    name: str, scripts: tuple[str, ...]
) -> None:
    assert len({function_text(script, name) for script in scripts}) == 1


@pytest.mark.parametrize("rights", ["SwapRights", "WriteRights"])
def test_the_installer_and_the_elevated_step_count_the_same_rights(rights: str) -> None:
    line = re.compile(rf"(?m)^\s*(\${rights} = .+)$")
    found = [line.findall((TOOLS / name).read_text(encoding="ascii")) for name in JUDGES]
    assert len(found[0]) == 1
    assert found[0] == found[1]


def test_the_removal_of_the_installer_runs_after_the_functions_it_needs() -> None:
    text = (TOOLS / "install-windows.ps1").read_text(encoding="ascii")
    removal = text.index("\nif ($Uninstall) {")
    for name in ("Test-BroadAccess", "Test-OpenToOthers", "Test-AdministratorsPath"):
        assert text.index(f"\nfunction {name}(") < removal, name


@pytest.mark.parametrize(
    "name",
    [
        "Get-OwnTask",
        "Test-AdministratorsPath",
        "Get-ServiceScript",
        "Get-PowerNow",
        "Get-AdapterValue",
        "Read-PowerRecord",
        "Get-AdapterRestore",
        "Restore-PowerSettings",
        "Remove-SystemParts",
    ],
)
def test_both_removals_carry_the_same_text(name: str) -> None:
    copies = [function_text(f"{script}-windows.ps1", name) for script in ("install", "uninstall")]
    assert copies[0] == copies[1]


# Registering and reading a task by name are fine; these change one, so they need the one search.
CHANGES_A_TASK = re.compile(r"\b(?:Stop|Unregister|Set|Register|Start)-ScheduledTask\b")


@pytest.mark.parametrize("script", ["install-windows.ps1", "uninstall-windows.ps1"])
def test_a_task_is_only_changed_after_the_one_search_and_in_the_root_folder(script: str) -> None:
    text = (TOOLS / script).read_text(encoding="ascii")
    places = [
        (body, line)
        for body in bodies(script, text)
        for _number, line in body.lines
        if CHANGES_A_TASK.search(line)
    ]
    assert places
    for body, line in places:
        assert "-TaskPath '\\'" in line, line
        # The task that `Start-AgentTask` starts is the one just registered.
        searched = re.search(r"\b(?:Get-OwnTask|Get-InstalledTasks)\b", body.text)
        assert searched or body.name == "Start-AgentTask", body.name


def test_no_script_writes_a_rule_of_its_own() -> None:
    rules = {body.name for body in bodies(RULES.name, RULES.read_text(encoding="ascii"))} - {MAIN}
    removal = {body.name for body in bodies(RULES.name, shared_text(RULES, *REMOVAL))} - {MAIN}
    assert {"Test-OwnProcess", "Assert-InsideRoot", "Resolve-InsideRoot"} <= rules - removal
    assert "Remove-OwnedTree" in removal
    for path in TOOLS.glob("*.ps1"):
        names = [body.name for body in bodies(path.name, path.read_text(encoding="utf-8-sig"))]
        carried = rules if path.name in CARRIERS or path == RULES else set()
        if path.name == "launcher.ps1":
            carried = rules - removal
        assert {name: names.count(name) for name in rules} == {
            name: int(name in carried) for name in rules
        }, path


def test_a_process_is_only_stopped_by_the_rule() -> None:
    places = [
        place
        for body in all_bodies()
        if not PROCESS_RULE.search(body.text)
        for place in stop_places(body)
    ]
    assert [str(place) for place in places if place.key not in PROCESS_EXCEPTIONS] == []
    assert set(PROCESS_EXCEPTIONS) - {place.key for place in places} == set()


def test_a_joined_path_is_only_changed_by_the_rule() -> None:
    places = [
        place
        for body in all_bodies()
        if not PATH_RULE.search(body.text)
        for place in path_places(body)
    ]
    assert [str(place) for place in places if place.key not in PATH_EXCEPTIONS] == []
    assert set(PATH_EXCEPTIONS) - {place.key for place in places} == set()


@pytest.mark.parametrize(
    ("line", "found"),
    [
        ("Remove-Item -LiteralPath (Join-Path $base $name) -Force", True),
        ("Remove-Item -LiteralPath (Join-Path $base 'fixed.txt') -Force", False),
        ("Remove-Item -LiteralPath (Join-Path $base 'app') -Recurse -Force", True),
        ("[System.IO.File]::WriteAllText((Join-Path $base $name), 'x')", True),
        ("[System.IO.File]::WriteAllText((Join-Path $base 'fixed.txt'), $name)", False),
        ("[System.IO.File]::Move((Join-Path $base 'a'), (Join-Path $base $name))", True),
        ("Copy-Item -LiteralPath $name -Destination (Join-Path $base 'b') -Force", False),
        ("Copy-Item -LiteralPath (Join-Path $base 'b') -Destination $name -Force", True),
        ("$path = Join-Path $base ('a-' + $name)\n    Remove-Item -LiteralPath $path", True),
        ("$path = Join-Path $base 'a'\n    Remove-Item -LiteralPath $path", False),
        ("Get-ChildItem -LiteralPath $base | Remove-Item -Force", True),
    ],
)
def test_the_reader_tells_a_joined_path_from_a_fixed_one(line: str, found: bool) -> None:
    source = f"function Sample([string]$Name) {{\n    {line}\n}}\n"
    places = [place for body in bodies("x.ps1", source) for place in path_places(body)]
    assert bool(places) is found


@pytest.mark.parametrize(
    "line",
    [
        "Stop-Process -Id $id -Force",
        "& taskkill.exe /PID $id /T /F *> $null",
        "$process.Kill()",
    ],
)
def test_the_reader_sees_every_way_to_stop_a_process(line: str) -> None:
    source = f"function Sample($Id) {{\n    {line}\n}}\n"
    assert [place for body in bodies("x.ps1", source) for place in stop_places(body)]


SYSTEM32 = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32"
POWERSHELL = SYSTEM32 / "WindowsPowerShell" / "v1.0" / "powershell.exe"
windows_only = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


def answers(tmp_path: Path, script: Path, body: str) -> list[str]:
    """What `body` prints with every function of `script` loaded and nothing else of it run."""
    wrapper = tmp_path / "rules.ps1"
    wrapper.write_text(
        r"""
$ErrorActionPreference = 'Stop'
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:UNIOVER_TEST_SCRIPT, [ref]$null, [ref]$null)
$kind = [System.Management.Automation.Language.FunctionDefinitionAst]
foreach ($found in $ast.FindAll({ param($node) $node -is $kind }, $true)) { Invoke-Expression $found.Extent.Text }
$root = $env:UNIOVER_TEST_ROOT
$base = $root
"""
        + body,
        encoding="ascii",
    )
    done = subprocess.run(  # noqa: S603 - system PowerShell running the test's own script
        [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(wrapper)],
        capture_output=True,
        check=False,
        text=True,
        timeout=120,
        env=os.environ
        | {"UNIOVER_TEST_SCRIPT": str(script), "UNIOVER_TEST_ROOT": str(tmp_path / "UniOver")},
    )
    assert done.returncode == 0, done.stderr
    return done.stdout.split()


@windows_only
def test_only_a_path_strictly_below_the_root_is_inside(tmp_path: Path) -> None:
    body = r"""
foreach ($path in @("$root\app", "$root\app\..\runtime", ($root.ToUpper() + '\APP'),
        $root, "$root\", "${root}2\app", "$root\..\app", 'app', '', "$root\a|b\..\..\..\x")) {
    Test-InsideRoot $path $root
}
foreach ($relative in @('app', 'app.staging/abc', '..', 'app\..\..\x', 'app\..\runtime', 'C:\x', '\x', '', ('a' * 261))) {
    [bool](Resolve-InsideRoot $relative $root)
}
"""
    assert (
        answers(tmp_path, RULES, body)
        == ["True"] * 3 + ["False"] * 7 + ["True"] * 2 + ["False"] * 7
    )


@windows_only
@pytest.mark.parametrize("name", ["install-windows.ps1", "run-agent.ps1"])
def test_a_folder_behind_a_link_is_not_removed(tmp_path: Path, name: str) -> None:
    root, outside = tmp_path / "UniOver", tmp_path / "outside"
    for folder in (root / "app" / "old", outside / "venv"):
        folder.mkdir(parents=True)
        (folder / "keep.txt").write_text("x", encoding="ascii")
    body = r"""
function Write-InstallLog { }
function Write-SupLog { }
New-Item -ItemType Junction -Path (Join-Path $root 'runtime') -Target $env:UNIOVER_TEST_OUTSIDE | Out-Null
Remove-InstallFolder (Join-Path $root 'runtime\venv')
Remove-InstallFolder (Join-Path $root '..\outside\venv')
Remove-InstallFolder $root
Remove-InstallFolder (Join-Path $root 'app\old')
"""
    body = body.replace("$env:UNIOVER_TEST_OUTSIDE", f"'{outside}'")
    assert answers(tmp_path, TOOLS / name, body) == []
    assert (outside / "venv" / "keep.txt").is_file()
    assert (root / "app").is_dir()
    assert not (root / "app" / "old").exists()


@windows_only
@pytest.mark.parametrize("compiler", ["", "function Add-Type { throw 'blocked' }"])
@pytest.mark.parametrize("place", ["venv", r"venv\Lib\linked"])
@pytest.mark.parametrize("name", REMOVERS)
def test_a_link_leaves_and_what_is_behind_it_stays(
    tmp_path: Path, name: str, place: str, compiler: str
) -> None:
    root, outside = tmp_path / "UniOver", tmp_path / "outside"
    (outside / "sub").mkdir(parents=True)
    for kept in (outside / "keep.txt", outside / "sub" / "keep.txt"):
        kept.write_text("x", encoding="ascii")
    link = root / "runtime" / place
    link.parent.mkdir(parents=True)
    (link.parent / "old.txt").write_text("x", encoding="ascii")
    body = rf"""
function Write-InstallLog {{ }}
function Write-SupLog {{ }}
{compiler}
New-Item -ItemType Junction -Path '{link}' -Target '{outside}' | Out-Null
Remove-InstallFolder (Join-Path $root 'runtime\venv')
"""
    assert answers(tmp_path, TOOLS / name, body) == []
    assert not os.path.lexists(root / "runtime" / "venv")
    assert (outside / "keep.txt").is_file()
    assert (outside / "sub" / "keep.txt").is_file()


@windows_only
def test_a_required_removal_that_leaves_something_is_an_error(tmp_path: Path) -> None:
    app = tmp_path / "UniOver" / "app"
    app.mkdir(parents=True)
    for file in ("open.txt", "other.txt"):
        (app / file).write_text("x", encoding="ascii")
    body = r"""
function Write-InstallLog { }
$open = [System.IO.File]::Open("$root\app\open.txt", 'Open', 'Read', 'None')
Remove-InstallFolder "$root\app"
'optional'
try { Remove-InstallFolder "$root\app" -Required } catch { 'required' }
$open.Dispose()
Remove-InstallFolder "$root\app" -Required
"""
    assert answers(tmp_path, TOOLS / "install-windows.ps1", body) == ["optional", "required"]
    assert not app.exists()


# Right after the first check of the path, the folder above it becomes a link to another place.
EXCHANGE = r"""
function Write-InstallLog { }
function Write-SupLog { }
$check = ${function:Assert-InsideRoot}
$script:exchanged = $false
function Assert-InsideRoot([string]$Path, [string]$Root) {
    $full = & $check $Path $Root
    if (-not $script:exchanged) {
        $script:exchanged = $true
        try {
            [System.IO.Directory]::Move("$base\runtime", "$base\moved")
            New-Item -ItemType Junction -Path "$base\runtime" -Target "$base\..\outside" | Out-Null
        } catch { }
    }
    return $full
}
Remove-InstallFolder (Join-Path $base 'runtime\venv')
$script:exchanged
"""


@windows_only
@pytest.mark.parametrize("name", REMOVERS)
def test_a_folder_exchanged_for_a_link_after_the_check_is_not_followed(
    tmp_path: Path, name: str
) -> None:
    outside = tmp_path / "outside" / "venv"
    for folder in (tmp_path / "UniOver" / "runtime" / "venv", outside / "Lib"):
        folder.mkdir(parents=True)
        (folder / "keep.txt").write_text("x", encoding="ascii")
    assert answers(tmp_path, TOOLS / name, EXCHANGE) == ["True"]
    assert (outside / "Lib" / "keep.txt").is_file()


@windows_only
@pytest.mark.parametrize("name", ["install-windows.ps1", "launcher.ps1", "run-agent.ps1"])
def test_a_folder_is_only_moved_inside_the_installation(tmp_path: Path, name: str) -> None:
    app = tmp_path / "UniOver" / "app"
    app.mkdir(parents=True)
    body = r"""
try { Move-Folder (Join-Path $root 'app') "${root}2" } catch { 'refused' }
try { Move-Folder "${root}2" (Join-Path $root 'other') } catch { 'refused' }
Move-Folder (Join-Path $root 'app') (Join-Path $root 'app.previous')
"""
    assert answers(tmp_path, TOOLS / name, body) == ["refused", "refused"]
    assert [path.name for path in app.parent.iterdir()] == ["app.previous"]


@windows_only
def test_the_supervisor_only_owns_what_really_runs_from_the_folder(tmp_path: Path) -> None:
    body = r"""
function Seen($Image, $Line) { Test-RunsFrom ([pscustomobject]@{ ExecutablePath = $Image; CommandLine = $Line }) "$root\runtime\venv" "$root\app" }
Seen "$root\runtime\venv\Scripts\python.exe" ''
Seen 'C:\Python\python.exe' "`"$root\runtime\venv\Scripts\python.exe`" -m x"
Seen 'C:\uv\uv.exe' "uv.exe run --project `"$root\app`" x"
Seen "$root\runtime\venv\..\..\..\other\python.exe" ''
Seen "$root\runtime\venv-old\Scripts\python.exe" ''
Seen 'C:\uv\uv.exe' "uv.exe run --project `"$root\app.previous`" x"
Seen 'C:\Windows\notepad.exe' "notepad.exe `"$root\runtime\venv\x.txt`""
"""
    assert answers(tmp_path, TOOLS / "run-agent.ps1", body) == ["True"] * 3 + ["False"] * 4
