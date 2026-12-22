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
    (COMMAND, "src/uniover_agent/main.py", "main"): 6,
    # The tray item of the lock (ADR 0042): runs the command above, only from the person's click.
    (COMMAND, "src/uniover_agent/adapters/tray.py", "_switch_lock"): 1,
}
# Scripts a person starts; nothing in the agent runs them. Allowed as a whole.
ALLOWED_SCRIPTS: Final = frozenset(
    {
        (VERB, "tools/install-windows.ps1"),
        (VERB, "tools/uninstall-windows.ps1"),
        (COMMAND, "tools/install-windows.ps1"),
        (COMMAND, "tools/uninstall-windows.ps1"),
        (COMMAND, "tools/test-secure-desktop.ps1"),  # only names the command in a message
    }
)

SCRIPT_SUFFIXES: Final = frozenset({".ps1", ".psm1", ".vbs", ".cmd", ".bat"})
MODULES: Final = frozenset({"presence", "secure_desktop"})
ENTRIES: Final = frozenset({"install", "uninstall", "lock", "_default_elevator"})
ACTIONS: Final = frozenset({"install", "uninstall", "lock-on", "lock-off"})
COMMAND_NAMES: Final = frozenset({"presence", "secure-desktop"})

_VERB = re.compile(r"\brunas\b", re.IGNORECASE)
_COMMAND_LINE = re.compile(
    r"\b(?:presence|secure-desktop)['\",\s]+(?:install|uninstall|lock-on|lock-off)\b", re.IGNORECASE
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
