"""O que os arquivos de teste do ensaio de atualização dividem."""

import importlib.util
import sys
from pathlib import Path
from types import ModuleType

TOOLS = Path(__file__).resolve().parents[1] / "tools"


def load(name: str, path: Path) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


drill = load("upgrade_drill", TOOLS / "upgrade_drill.py")


def proc(  # noqa: PLR0913 - horario e sessao por nome, so nos casos que importam
    pid: int, ppid: int, name: str, cmd: str, *, created: int = 100, session: int = 1
) -> object:
    return drill.Proc(pid, ppid, name, "", cmd, created, session)
