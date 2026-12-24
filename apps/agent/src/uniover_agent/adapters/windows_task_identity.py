"""Rótulos do Windows e prioridade da tarefa, lidos de `tools/windows-startup.json`."""

import json
from pathlib import Path

DEFAULT_WINDOWS_NAME = "uniover"
MAX_WINDOWS_NAME_LENGTH = 80


def _valid_windows_name(name: object) -> bool:
    return (
        isinstance(name, str)
        and bool(name)
        and name == name.strip()
        and name.isprintable()
        and len(name) <= MAX_WINDOWS_NAME_LENGTH
        and not any(char in name for char in "\\/:*?\"<>|'[]")
    )


def _startup_names() -> tuple[str, str]:
    """Rótulos do Windows, lidos do mesmo arquivo que o instalador e o supervisor usam."""
    path = Path(__file__).resolve().parents[3] / "tools" / "windows-startup.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        names = (data["startup_app_name"], data["scheduled_task_name"])
        if all(_valid_windows_name(name) for name in names):
            return names
    except OSError, ValueError, KeyError, TypeError:
        pass
    return DEFAULT_WINDOWS_NAME, DEFAULT_WINDOWS_NAME


STARTUP_APP_NAME, TASK_NAME = _startup_names()

# Prioridade da tarefa no Agendador: 1 é a classe alta (0 é tempo real e pode travar mouse e
# teclado; 7, o padrão do Windows, deixa CPU, memória e E/S baixas em tudo que a tarefa abre).
DEFAULT_TASK_PRIORITY = 1
# O Windows recusa 0 e 1 a quem não é administrador (acesso negado, medido): a seguinte aceita vale.
TASK_PRIORITY_FALLBACKS = (2, 4, 7)


def _task_priority() -> int:
    """A prioridade pedida, do mesmo arquivo dos rótulos; fora de 1 a 7 vale o padrão."""
    path = Path(__file__).resolve().parents[3] / "tools" / "windows-startup.json"
    try:
        value = json.loads(path.read_text(encoding="utf-8"))["scheduled_task_priority"]
    except OSError, ValueError, KeyError, TypeError:
        return DEFAULT_TASK_PRIORITY
    valid = type(value) is int and 1 <= value <= TASK_PRIORITY_FALLBACKS[-1]
    return value if valid else DEFAULT_TASK_PRIORITY


TASK_PRIORITY = _task_priority()
