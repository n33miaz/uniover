"""Only a person's command or click may open the administrator request (#1044, requirement 4).

Reads the shipped sources and scripts and fails when an elevation appears outside `ALLOWED`. Three
rules, from the call itself up to whoever starts it:

- `VERB`: the `runas` verb (`ShellExecuteEx*`, `os.startfile`, `Start-Process -Verb RunAs`);
- `ELEVATOR`: a use of `ShellElevator`;
- `COMMAND`: a use of an agent command that asks for elevation (`presence install`, ...).

Python is read with `ast`, so comments and docstrings never count. Scripts lose their comments
before the search.
"""

import ast
import re
from collections import defaultdict
from collections.abc import Iterator
from dataclasses import dataclass
from itertools import pairwise
from pathlib import Path
from typing import Final

import pytest

AGENT: Final = Path(__file__).resolve().parents[1]

VERB: Final = "the `runas` verb opens an administrator request"
ELEVATOR: Final = "`ShellElevator` opens an administrator request"
COMMAND: Final = "this agent command opens an administrator request"

PRESENCE: Final = "src/uniover_agent/composition/presence.py"
DESKTOP: Final = "src/uniover_agent/composition/secure_desktop.py"
PRELOGON: Final = "src/uniover_agent/composition/secure_desktop_prelogon.py"
WHOLE_SCRIPT: Final = "script"

# (rule, file, function) -> how many uses. The count makes a new use inside an allowed function show
# up too: `main` also starts the agent by itself, so being in `main` is not enough.
ALLOWED: Final[dict[tuple[str, str, str], int]] = {
    # The only call to Windows, and the two places that build it.
    (VERB, "src/uniover_agent/adapters/presence_elevation.py", "ShellElevator.run"): 1,
    (ELEVATOR, PRESENCE, "_default_elevator"): 2,
    (ELEVATOR, DESKTOP, "_default_elevator"): 2,
    # The commands a person types: `presence` and `secure-desktop`.
    (COMMAND, PRESENCE, "install"): 1,
    (COMMAND, PRESENCE, "uninstall"): 1,
    (COMMAND, DESKTOP, "install"): 1,
    (COMMAND, DESKTOP, "uninstall"): 1,
    (COMMAND, DESKTOP, "lock"): 1,
    (COMMAND, PRELOGON, "switch"): 1,
    (COMMAND, "src/uniover_agent/main.py", "main"): 7,
    # The tray item of the lock (ADR 0042): runs the command above, only from the person's click.
    (COMMAND, "src/uniover_agent/adapters/tray.py", "_switch_lock"): 1,
}
# Scripts a person starts; nothing in the agent runs them. Allowed as a whole.
ALLOWED_SCRIPTS: Final = frozenset(
    {
        (VERB, "tools/install-windows.ps1"),
        (VERB, "tools/uninstall-windows.ps1"),
        (COMMAND, "tools/test-secure-desktop.ps1"),  # only names the command in a message
    }
)

SCRIPT_SUFFIXES: Final = frozenset({".ps1", ".psm1", ".vbs", ".cmd", ".bat"})
MODULES: Final = frozenset({"presence", "secure_desktop", "secure_desktop_prelogon"})
ENTRIES: Final = frozenset({"install", "uninstall", "lock", "switch", "_default_elevator"})
ACTIONS: Final = frozenset(
    {"install", "uninstall", "lock-on", "lock-off", "prelogon-on", "prelogon-off"}
)
COMMAND_NAMES: Final = frozenset({"presence", "secure-desktop"})

_VERB = re.compile(r"\brunas\b", re.IGNORECASE)
_COMMAND_LINE = re.compile(
    r"\b(?:presence|secure-desktop)['\",\s]+(?:install|uninstall|(?:lock|prelogon)-(?:on|off))\b",
    re.IGNORECASE,
)
# Strings come first, so a `#` inside one is not taken for a comment.
_POWERSHELL = re.compile(
    r"""(?P<keep>@'[ \t]*\r?\n.*?\n'@|@"[ \t]*\r?\n.*?\n"@|'(?:[^']|'')*'|"(?:[^"`]|`.|"")*"|`.)"""
    r"""|<\#.*?\#>|(?<![^\s;(){}|,&])\#[^\n]*""",
    re.DOTALL,
)
_VBSCRIPT = re.compile(
    r"""(?P<keep>"[^"\n]*")|'[^\n]*|^[ \t]*rem\b[^\n]*""", re.IGNORECASE | re.MULTILINE
)
_BATCH = re.compile(r"(?P<keep>(?!))|^[ \t]*@?(?:rem\b|::)[^\n]*", re.IGNORECASE | re.MULTILINE)
_COMMENTS: Final = {
    ".ps1": _POWERSHELL,
    ".psm1": _POWERSHELL,
    ".vbs": _VBSCRIPT,
    ".cmd": _BATCH,
    ".bat": _BATCH,
}


@dataclass(frozen=True)
class Use:
    rule: str
    file: str
    place: str
    line: int

    def __str__(self) -> str:
        return f"{self.file}:{self.line} (in {self.place}): {self.rule}"


class _PythonUses(ast.NodeVisitor):
    def __init__(self, file: str) -> None:
        self.file = file
        self.uses: list[Use] = []
        self._scope: list[str] = []
        self._modules: set[str] = set()
        # Inside the two modules the commands are plain names.
        self._commands = ENTRIES if file in {PRESENCE, DESKTOP} else frozenset[str]()

    def _add(self, rule: str, node: ast.expr | ast.stmt) -> None:
        place = ".".join(self._scope) or "module"
        self.uses.append(Use(rule, self.file, place, node.lineno))

    def _enter(self, node: ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef) -> None:
        self._scope.append(node.name)
        self.generic_visit(node)
        self._scope.pop()

    def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
        self._enter(node)

    def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> None:
        self._enter(node)

    def visit_ClassDef(self, node: ast.ClassDef) -> None:
        self._enter(node)

    def visit_Expr(self, node: ast.Expr) -> None:
        if not isinstance(node.value, ast.Constant):  # a docstring or a loose string runs nothing
            self.generic_visit(node)

    def visit_Constant(self, node: ast.Constant) -> None:
        value = node.value
        text = value.decode("latin-1") if isinstance(value, bytes) else value
        if not isinstance(text, str):
            return
        if _VERB.search(text):
            self._add(VERB, node)
        if text == "ShellElevator":  # getattr(module, "ShellElevator")
            self._add(ELEVATOR, node)

    def visit_Import(self, node: ast.Import) -> None:
        for alias in node.names:
            package, _, name = alias.name.rpartition(".")
            if alias.asname and name in MODULES and package.endswith("composition"):
                self._modules.add(alias.asname)

    def visit_ImportFrom(self, node: ast.ImportFrom) -> None:
        source = node.module or ""
        package, _, module = source.rpartition(".")
        from_package = source.endswith("composition") or (node.level > 0 and not source)
        from_module = module in MODULES and (package.endswith("composition") or node.level > 0)
        for alias in node.names:
            if alias.name == "ShellElevator":
                self._add(ELEVATOR, node)
            elif from_package and alias.name in MODULES:
                self._modules.add(alias.asname or alias.name)
            elif from_module and alias.name in ENTRIES:
                self._add(COMMAND, node)

    def visit_Name(self, node: ast.Name) -> None:
        if node.id == "ShellElevator":
            self._add(ELEVATOR, node)
        elif node.id in self._commands and isinstance(node.ctx, ast.Load):
            self._add(COMMAND, node)

    def visit_Attribute(self, node: ast.Attribute) -> None:
        if node.attr == "ShellElevator":
            self._add(ELEVATOR, node)
        elif node.attr in ENTRIES and self._is_command_module(node.value):
            self._add(COMMAND, node)
        self.generic_visit(node)

    def _is_command_module(self, node: ast.expr) -> bool:
        if isinstance(node, ast.Name):
            return node.id in self._modules
        return (
            isinstance(node, ast.Attribute)
            and node.attr in MODULES
            and ast.unparse(node.value).endswith("composition")
        )

    def visit_List(self, node: ast.List) -> None:
        self._command_line(node)

    def visit_Tuple(self, node: ast.Tuple) -> None:
        self._command_line(node)

    def _command_line(self, node: ast.List | ast.Tuple) -> None:
        words = [item.value if isinstance(item, ast.Constant) else None for item in node.elts]
        for name, action in pairwise(words):
            # An action that is not written there (`f"lock-{state}"`) may be any of them.
            if name in COMMAND_NAMES and (action is None or action in ACTIONS):
                self._add(COMMAND, node)
        self.generic_visit(node)


def _python_uses(path: Path, file: str) -> list[Use]:
    visitor = _PythonUses(file)
    tree = ast.parse(path.read_text(encoding="utf-8-sig"), filename=file)
    # Imports first: a function may use an alias bound further down.
    for node in ast.walk(tree):
        if isinstance(node, ast.Import | ast.ImportFrom):
            visitor.visit(node)
    visitor.uses.clear()
    visitor.visit(tree)
    return visitor.uses


def _script_uses(path: Path, file: str) -> list[Use]:
    def blank(match: re.Match[str]) -> str:
        return match["keep"] or "\n" * match[0].count("\n")

    text = path.read_text(encoding="utf-8-sig")
    code = _COMMENTS[path.suffix.lower()].sub(blank, text)
    return [
        Use(rule, file, WHOLE_SCRIPT, code.count("\n", 0, match.start()) + 1)
        for rule, pattern in ((VERB, _VERB), (COMMAND, _COMMAND_LINE))
        for match in pattern.finditer(code)
    ]


def _shipped(root: Path) -> Iterator[Path]:
    for folder in ("src", "tools"):
        for path in sorted((root / folder).rglob("*")):
            suffix = path.suffix.lower()
            if path.is_file() and (suffix == ".py" or suffix in SCRIPT_SUFFIXES):
                yield path


def uses(root: Path) -> list[Use]:
    found: list[Use] = []
    for path in _shipped(root):
        file = path.relative_to(root).as_posix()
        read = _python_uses if path.suffix.lower() == ".py" else _script_uses
        found += read(path, file)
    return found


def _grouped(root: Path) -> dict[tuple[str, str, str], list[Use]]:
    groups: dict[tuple[str, str, str], list[Use]] = defaultdict(list)
    for use in uses(root):
        groups[use.rule, use.file, use.place].append(use)
    return groups


def refused(root: Path) -> list[str]:
    """Every use outside the allowed places. Where there are more uses than allowed, all of them
    are shown: which one is new only the author can tell."""
    return [
        str(use)
        for (rule, file, place), group in _grouped(root).items()
        if not (place == WHOLE_SCRIPT and (rule, file) in ALLOWED_SCRIPTS)
        and len(group) > ALLOWED.get((rule, file, place), 0)
        for use in group
    ]


def test_only_the_allowed_places_open_an_administrator_request() -> None:
    found = refused(AGENT)
    assert not found, (
        "Elevation outside the allowed places. After installation only a person's command may open "
        "the administrator request; expose the missing grant as a status item instead:\n"
        + "\n".join(found)
    )


def test_every_allowed_python_place_is_still_in_use() -> None:
    # Also proves that the reader sees the real calls: a blind reader would find none of them.
    groups = _grouped(AGENT)
    assert {key: len(groups.get(key, [])) for key in ALLOWED} == ALLOWED


def test_the_installation_opens_exactly_one_request() -> None:
    text = (AGENT / "tools/install-windows.ps1").read_text(encoding="ascii")
    code = re.sub(r"(?s)@'\n.*?\n'@", "''", _COMMENTS[".ps1"].sub(lambda m: m["keep"] or "", text))
    bodies = {
        part.split("(")[0].split()[0]: part.split("\n}\n")[0]
        for part in re.split(r"(?m)^function ", code)[1:]
    }
    asking = {name for name, body in bodies.items() if _VERB.search(body)}
    # The other one belongs to the removal.
    assert asking == {"Set-SystemSettings", "Remove-SystemParts"}
    assert len(_VERB.findall(bodies["Set-SystemSettings"])) == 1
    flow = bodies["Invoke-AutomaticInstall"]
    assert flow.count("Set-SystemSettings") == 1
    assert "Remove-SystemParts" not in flow
    assert not _COMMAND_LINE.search(code)
    # The presence service goes in that request, prepared by a command that asks for nothing.
    assert "uniover-agent presence plan" in bodies["Get-PresencePlan"]
    assert flow.index("Get-PresencePlan $uv") < flow.index("Set-SystemSettings")


def test_the_scripts_that_start_by_themselves_are_read() -> None:
    names = {path.relative_to(AGENT).as_posix() for path in _shipped(AGENT)}
    assert {"tools/launcher.ps1", "tools/launcher.vbs", "tools/run-agent.ps1"} <= names


def _write(root: Path, file: str, text: str) -> None:
    path = root / file
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


ADAPTER = "src/uniover_agent/adapters/sample.py"
_FROM_COMPOSITION = "from uniover_agent.composition import"


@pytest.mark.parametrize(
    ("file", "text", "line", "rule"),
    [
        (ADAPTER, "def f(info):\n    info.lpVerb = 'runas'\n    ShellExecuteExW(info)\n", 2, VERB),
        (ADAPTER, "\nshell.ShellExecuteW(None, 'RunAs', exe, None, None, 0)\n", 2, VERB),
        (ADAPTER, "os.startfile(exe, 'runas')\n", 1, VERB),
        (ADAPTER, "info.lpVerb = b'runas'\n", 1, VERB),
        (ADAPTER, "run(['powershell', '-Command', 'Start-Process x -Verb RunAs'])\n", 1, VERB),
        (ADAPTER, "run(f'Start-Process {exe} -Verb RunAs')\n", 1, VERB),
        (ADAPTER, "from .presence_elevation import ShellElevator as E\n", 1, ELEVATOR),
        (ADAPTER, "import x\nx.ShellElevator().run(script, [])\n", 2, ELEVATOR),
        (ADAPTER, "getattr(x, 'ShellElevator')()\n", 1, ELEVATOR),
        (ADAPTER, f"{_FROM_COMPOSITION} presence\npresence.install(a, b)\n", 2, COMMAND),
        (ADAPTER, f"{_FROM_COMPOSITION} secure_desktop as d\nd.lock('on')\n", 2, COMMAND),
        (ADAPTER, f"def f():\n    d.install()\n{_FROM_COMPOSITION} presence as d\n", 2, COMMAND),
        (ADAPTER, "import uniover_agent.composition.presence as p\np.uninstall()\n", 2, COMMAND),
        (ADAPTER, "import a.composition.presence\na.composition.presence.install()\n", 2, COMMAND),
        (ADAPTER, "from uniover_agent.composition.presence import install\n", 1, COMMAND),
        (ADAPTER, "popen_hidden([python, 'secure-desktop', 'install'])\n", 1, COMMAND),
        (ADAPTER, "run([python, 'secure-desktop', f'lock-{state}'])\n", 1, COMMAND),
        (ADAPTER, "run([python, 'secure-desktop', 'prelogon-on'])\n", 1, COMMAND),
        (
            ADAPTER,
            f"{_FROM_COMPOSITION} secure_desktop_prelogon as p\np.switch('on')\n",
            2,
            COMMAND,
        ),
        ("tools/launcher.ps1", "& $uv run uniover-agent secure-desktop prelogon-on\n", 1, COMMAND),
        (DESKTOP, "async def lock_watch():\n    await lock('on')\n", 2, COMMAND),
        ("src/uniover_agent/main.py", "def main():\n    x = 'runas'\n", 2, VERB),
        ("tools/run-agent.ps1", "# start\nStart-Process x -Verb RunAs\n", 2, VERB),
        ("tools/run-agent.ps1", "Start-Process x -verb:'runas'\n", 1, VERB),
        ("tools/run-agent.ps1", "Start-Process x `\n  -Verb `\n  RunAs\n", 3, VERB),
        ("tools/run-agent.ps1", '$i = @{ Verb = "RunAs" }\n', 1, VERB),
        ("tools/run-agent.ps1", "<# a\nb #>\n$i.Verb = 'runas' # why\n", 3, VERB),
        ("tools/run-agent.ps1", "Say 'a # b'; Start-Process x -Verb RunAs\n", 1, VERB),
        ("tools/run-agent.ps1", "$c = @'\n# it's\nStart-Process x -Verb RunAs\n'@\n", 3, VERB),
        ("tools/launcher.ps1", "& $uv run uniover-agent secure-desktop install\n", 1, COMMAND),
        ("tools/launcher.vbs", 'app.ShellExecute "x", "", "", "runas", 0\n', 1, VERB),
        ("tools/start.cmd", "rem note\npowershell Start-Process x -Verb RunAs\n", 2, VERB),
    ],
)
def test_an_elevation_elsewhere_is_refused_with_file_line_and_rule(
    tmp_path: Path, file: str, text: str, line: int, rule: str
) -> None:
    _write(tmp_path, file, text)
    found = refused(tmp_path)
    assert len(found) == 1
    assert found[0].startswith(f"{file}:{line} ")
    assert found[0].endswith(rule)


@pytest.mark.parametrize(
    ("file", "text"),
    [
        (ADAPTER, "# lpVerb = 'runas' and ShellElevator\nx = 1  # -Verb RunAs\n"),
        (ADAPTER, '"""ShellExecuteExW with runas, by ShellElevator."""\n'),
        (ADAPTER, "class A:\n    'runas'\n    def f(self):\n        '''-Verb RunAs'''\n"),
        (ADAPTER, "runas_count = 1\nx = ['RunAsync', 'runaset', 'prunas']\n"),
        (ADAPTER, "class MyShellElevatorReport: ...\n"),
        (ADAPTER, "from uniover_agent.ports import presence\npresence.install()\n"),
        (ADAPTER, "other.install()\nlock('on')\n"),
        (ADAPTER, "run(['presence', 'status'])\n"),
        (ADAPTER, f"{_FROM_COMPOSITION} presence\npresence.status()\n"),
        ("tools/run-agent.ps1", "# Start-Process x -Verb RunAs\n$a = 1 # runas\n"),
        ("tools/run-agent.ps1", "<#\n -Verb RunAs\n#>\n$a = 1\n"),
        ("tools/run-agent.ps1", "$t.RunAsync()\n$RunAsUser = 1\n"),
        ("tools/launcher.vbs", "' runas\nRem runas\nx = \"it's\"\n"),
        ("tools/start.cmd", "@rem runas\n:: runas\necho ok\n"),
        ("tools/install-windows.ps1", "Start-Process x -Verb RunAs\n"),
    ],
)
def test_words_that_open_nothing_are_accepted(tmp_path: Path, file: str, text: str) -> None:
    _write(tmp_path, file, text)
    assert refused(tmp_path) == []


def test_one_more_use_inside_an_allowed_function_is_refused(tmp_path: Path) -> None:
    head = f"{_FROM_COMPOSITION} presence\ndef main():\n"
    limit = ALLOWED[COMMAND, "src/uniover_agent/main.py", "main"]
    _write(tmp_path, "src/uniover_agent/main.py", head + "    presence.install()\n" * limit)
    assert refused(tmp_path) == []
    _write(tmp_path, "src/uniover_agent/main.py", head + "    presence.install()\n" * (limit + 1))
    assert len(refused(tmp_path)) == limit + 1


# --- What runs elevated starts by choosing where modules come from ---

# Only the module folders of Windows PowerShell itself, with no command: the first command that is
# not built in loads a module from the path in force at that moment.
MODULE_PATH: Final = (
    r"$env:PSModulePath = $PSHOME + '\Modules;' + "
    r"[Environment]::GetFolderPath('ProgramFiles') + '\WindowsPowerShell\Modules'"
)
INSTALLER: Final = AGENT.parent / "windows-installer"

_SCRIPT_NAME = re.compile(r"[\w.-]+\.ps1", re.IGNORECASE)
_SCRIPT_IN_SCRIPT = re.compile(r"['\"\\/]([\w.-]+\.ps1)['\"]", re.IGNORECASE)
_PARAM = re.compile(r"\s*(?:\[[^\]]*\]\s*)*param\s*\(", re.IGNORECASE)
_STRING = re.compile(r"'(?:[^']|'')*'|\"(?:[^\"`]|`.|\"\")*\"", re.DOTALL)
_NOT_LITERAL = re.compile(r"=(?!\s*(?:['\d]|\$true\b|\$false\b))|\{", re.IGNORECASE)
_REQUIRES = re.compile(r"^\s*#requires\b.*-(?:modules?|pssnapin)\b", re.IGNORECASE | re.MULTILINE)
_ENCODED = re.compile(r"-EncodedCommand['\"]?\s*,?\s*\$(\w+)", re.IGNORECASE)
_ELEVATING_PROGRAM = re.compile(
    r"\brunas\b|\brequireAdministrator\b|\bhighestAvailable\b", re.IGNORECASE
)


def _code(text: str) -> str:
    """The PowerShell text without its comments, with the same number of lines."""
    return _POWERSHELL.sub(lambda m: m["keep"] or "\n" * m[0].count("\n"), text)


def _early_code(text: str) -> str | None:
    """What an elevated text runs before it sets the module path, or None when nothing does."""
    if _REQUIRES.search(text):
        return "#Requires loads a module"
    code = _code(text)
    if opening := _PARAM.match(code):
        # Same length, so the positions still hold; no parenthesis of a string is counted.
        plain = _STRING.sub(lambda m: "'" * len(m[0]), code)
        depth, end = 1, opening.end()
        while depth and end < len(plain):
            depth += {"(": 1, ")": -1}.get(plain[end], 0)
            end += 1
        if _NOT_LITERAL.search(plain[opening.end() : end]) or '"' in code[opening.end() : end]:
            return "a parameter that is not a plain value"
        code = code[end:]
    first = code.strip().partition("\n")[0].strip()
    return None if first == MODULE_PATH else first or "nothing sets it"


def _elevated_scripts(root: Path) -> set[Path]:
    """The scripts named by the modules that elevate, and the scripts those name in turn."""
    names: set[str] = set()
    for file in {use.file for use in uses(root) if use.rule in {VERB, ELEVATOR}}:
        if file.endswith(".py"):
            tree = ast.parse((root / file).read_text(encoding="utf-8-sig"))
            names |= {
                node.value
                for node in ast.walk(tree)
                if isinstance(node, ast.Constant)
                and isinstance(node.value, str)
                and _SCRIPT_NAME.fullmatch(node.value)
            }
    found: set[Path] = set()
    while names:
        path = root / "tools" / names.pop()
        if path not in found and path.is_file():
            found.add(path)
            names |= set(_SCRIPT_IN_SCRIPT.findall(_code(path.read_text(encoding="utf-8-sig"))))
    return found


def _inline_block(code: str, verb: int) -> str | None:
    """The text given to the elevated PowerShell opened at `verb`, or None when it is not a literal
    here-string: then nobody can tell from the source what runs."""
    statement = re.match(r"(?:`\r?\n|[^\n])*", code[verb:])
    encoded = _ENCODED.search(statement[0]) if statement else None
    if not encoded:
        return None
    before = code[:verb]
    source = rf"\${encoded[1]}\s*=[^\n]*GetBytes\(\$(\w+)\)"
    made = list(re.finditer(source, before, re.IGNORECASE))
    if not made:
        return None
    before = before[: made[-1].start()]
    # The last here-string of that name; a later assignment may only fill in its own values.
    name = re.escape(made[-1][1])
    values = list(re.finditer(rf"\${name}\s*=(?!=)\s*([^\n]*)", before, re.IGNORECASE))
    while values and re.match(rf"\${name}\.Replace\(", values[-1][1], re.IGNORECASE):
        values.pop()
    if not values:
        return None
    block = re.match(r"@'[ \t]*\r?\n(.*?)\n'@", before[values[-1].start(1) :], re.DOTALL)
    return block[1] if block else None


def _elevated_texts(root: Path) -> dict[str, str | None]:
    """Everything of the agent that runs as administrator: place -> text."""
    texts: dict[str, str | None] = {
        path.relative_to(root).as_posix(): path.read_text(encoding="utf-8-sig")
        for path in _elevated_scripts(root)
    }
    for path in _shipped(root):
        if path.suffix.lower() in {".ps1", ".psm1"}:
            code = _code(path.read_text(encoding="utf-8-sig"))
            for verb in _VERB.finditer(code):
                line = code.count("\n", 0, verb.start()) + 1
                place = f"{path.relative_to(root).as_posix()}:{line}"
                texts[place] = _inline_block(code, verb.start())
    return texts


def early(root: Path) -> dict[str, str]:
    found: dict[str, str] = {}
    for place, text in _elevated_texts(root).items():
        reason = "the elevated text cannot be read" if text is None else _early_code(text)
        if reason:
            found[place] = reason
    return found


def test_everything_elevated_sets_the_module_path_before_any_command() -> None:
    found = early(AGENT)
    assert not found, "Set $env:PSModulePath first (see MODULE_PATH):\n" + "\n".join(
        f"{place}: {reason}" for place, reason in sorted(found.items())
    )


def test_the_elevated_texts_are_found() -> None:
    # A blind reader would approve everything.
    places = [place.partition(":")[0] for place in _elevated_texts(AGENT)]
    assert {
        "tools/install-presence.ps1",
        "tools/install-desktop.ps1",
        "tools/unlock-trust.ps1",
        "tools/uninstall-windows.ps1",
    } <= set(places)
    assert places.count("tools/install-windows.ps1") >= 2


def test_the_windows_installer_starts_nothing_elevated() -> None:
    files = [
        path
        for path in INSTALLER.rglob("*")
        if path.suffix.lower() in {".cs", ".ps1", ".manifest"} and path.is_file()
    ]
    assert files
    assert not [
        path.name
        for path in files
        if _ELEVATING_PROGRAM.search(path.read_text(encoding="utf-8-sig"))
    ]


_LAUNCH = (
    "$e = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($c))\n"
    "Start-Process $s -Verb RunAs -ArgumentList @('-EncodedCommand', $e)\n"
)


@pytest.mark.parametrize(
    ("text", "ok"),
    [
        (f"# why\n[CmdletBinding()]\nparam([string]$A = ')')\n\n# why\n{MODULE_PATH}\nX\n", True),
        (f"{MODULE_PATH}\nX\n", True),
        (f"Set-StrictMode -Version Latest\n{MODULE_PATH}\n", False),
        (f"param([string]$A = (Get-Location))\n{MODULE_PATH}\n", False),
        (f'param([string]$A = "$(Get-Location)")\n{MODULE_PATH}\n', False),
        (f"param([ValidateScript({{ Test-Path $_ }})]$A)\n{MODULE_PATH}\n", False),
        (f"#Requires -Modules NetSecurity\n{MODULE_PATH}\n", False),
        (f"# {MODULE_PATH}\nX\n", False),
        (f"{MODULE_PATH} + ';' + (Get-Location)\n", False),
        ("", False),
    ],
)
def test_only_the_module_path_may_come_first(text: str, ok: bool) -> None:
    assert (_early_code(text) is None) is ok


@pytest.mark.parametrize(
    ("script", "ok"),
    [
        (f"$c = @'\n{MODULE_PATH}\nX\n'@\n{_LAUNCH}", True),
        (f"$c = @'\n{MODULE_PATH}\nX __A__\n'@\n$c = $c.Replace('__A__', $a)\n{_LAUNCH}", True),
        (f"$c = @'\nX\n{MODULE_PATH}\n'@\n{_LAUNCH}", False),
        (f"$c = @'\n{MODULE_PATH}\n'@\n$c = 'X; ' + $c\n{_LAUNCH}", False),
        (f"$c = 'X'\n{_LAUNCH}", False),
        ("Start-Process $s -Verb RunAs -ArgumentList @('-File', $f)\n", False),
    ],
)
def test_an_inline_block_is_read_from_its_launch(tmp_path: Path, script: str, ok: bool) -> None:
    _write(tmp_path, "tools/sample.ps1", script)
    assert (early(tmp_path) == {}) is ok


def test_a_new_elevated_script_is_found_by_itself(tmp_path: Path) -> None:
    _write(tmp_path, ADAPTER, "NAME = 'new.ps1'\nShellElevator().run(NAME, [])\n")
    _write(tmp_path, "tools/new.ps1", f"{MODULE_PATH}\n. (Join-Path $PSScriptRoot 'other.ps1')\n")
    _write(tmp_path, "tools/other.ps1", "Get-Item .\n")
    assert early(tmp_path) == {"tools/other.ps1": "Get-Item ."}
