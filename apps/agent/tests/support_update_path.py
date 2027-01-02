"""Caminho de atualização: o PC já instalado recebe a versão nova sozinho, sem administrador.

Ninguém tem acesso físico a esse PC: se a atualização quebrar o lançador ou a tarefa, o agente fica
sem controle para sempre. Aqui se prova cada etapa que a atualização executa lá.
"""

import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

from uniover_agent.adapters import installation, power_record

TOOLS = Path(__file__).parents[1] / "tools"
POWERSHELL = os.path.join(
    os.environ["SystemRoot"], "System32", "WindowsPowerShell", "v1.0", "powershell.exe"
)


class FakeSystem:
    """O Windows simulado: grava o que foi chamado e responde como o sistema responderia."""

    def __init__(self, *, wsh: bool = True, task_code: int = 0, power_code: int = 0) -> None:
        self.wsh = wsh
        self.task_code = task_code
        self.power_code = power_code
        self.calls: list[list[str]] = []

    def __call__(self, args: list[str], **_kwargs: object) -> subprocess.CompletedProcess[bytes]:
        self.calls.append(args)
        name = Path(args[0]).name.lower()
        if name == "wscript.exe" and self.wsh:
            # O script de prova só cria o arquivo que recebe como argumento: cria o mesmo.
            script, mark = Path(args[-2]), Path(args[-1])
            assert script.read_bytes() == installation.WSH_PROBE_VBS.encode("ascii")
            mark.write_text("ok", encoding="ascii")
            return subprocess.CompletedProcess(args, 0, b"", b"")
        if name == "powershell.exe":
            return subprocess.CompletedProcess(args, self.task_code, b"", b"")
        if name == "powercfg.exe":
            return subprocess.CompletedProcess(args, self.power_code, b"", b"")
        return subprocess.CompletedProcess(args, 0, b"", b"")

    def names(self) -> list[str]:
        # A leitura do valor de antes (`/qh`) não conta: só o que muda ou abre alguma coisa.
        return [Path(call[0]).name.lower() for call in self.calls if "/qh" not in call]


def installed_pc(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """O PC como a develop o deixa: lançador estável, supervisor, tarefa antiga, config e Cofre."""
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    # Aqui a pasta temporária faz as vezes da instalação real do usuário.
    monkeypatch.setattr(installation, "_is_real_installation", lambda _root: True)
    base = tmp_path / "UniOver"
    (base / "app" / "tools").mkdir(parents=True)
    (base / "app" / "pyproject.toml").write_text("[project]\n", encoding="utf-8")
    for name in ("launcher.ps1", "run-agent.ps1"):
        (base / "app" / "tools" / name).write_bytes((TOOLS / name).read_bytes())
    (base / "launcher.ps1").write_text("# lancador antigo\n", encoding="ascii")
    (base / "run-agent.fallback.ps1").write_text("# supervisor conhecido bom\n", encoding="ascii")
    for folder in ("config", "runtime", "logs", "web"):
        (base / folder).mkdir()
    (base / "config" / "agent.toml").write_text('agent_id = "pc-do-amigo"\n', encoding="utf-8")
    return base


def forbid_real_system(monkeypatch: pytest.MonkeyPatch, system: FakeSystem) -> None:
    monkeypatch.setattr(installation, "run_hidden", system)
    monkeypatch.setattr(power_record, "run_hidden", system)
    monkeypatch.setattr(
        installation,
        "popen_hidden",
        lambda *_a, **_k: pytest.fail("a atualização não deve iniciar outro lançador"),
    )


UPDATE_TESTS_RUN = (
    "test_an_isolated_folder_never_touches_the_machine_wide_task_or_power_plan",
    "test_a_failed_powercfg_does_not_mark_the_adjustment_as_done_and_is_retried_next_start",
)

# Plugin do pytest filho: anota a variável da migração que sobrou depois do teardown de um teste.
ENV_LEAK_PLUGIN = """import os

NAMES = (
    "UNIOVER_CONFIG_FILE",
    "UNIOVER_LOG_FILE",
    "UV_PROJECT_ENVIRONMENT",
    "UNIOVER_LEGACY_TAKEOVER",
)
BEFORE = {}


def pytest_configure(config):
    BEFORE.update({name: os.environ.get(name) for name in NAMES})


def pytest_runtest_logfinish(nodeid, location):
    left = [name for name in NAMES if os.environ.get(name) != BEFORE[name]]
    if left:
        with open(os.environ["UNIOVER_TEST_ENV_LEAKS"], "a", encoding="utf-8") as handle:
            handle.write(nodeid.rsplit("::", 1)[-1] + " " + ",".join(left) + "\\n")
"""


def run_update_tests_in_a_new_process(
    tmp_path: Path, env_extra: dict[str, str], *options: str
) -> subprocess.CompletedProcess[str]:
    """Roda alguns testes deste arquivo num pytest novo, com o ambiente de fora que o teste dá."""
    agent = Path(__file__).parents[1]
    env = {
        name: value
        for name, value in os.environ.items()
        if not name.startswith(("COV_CORE_", "PYTEST_"))
    }
    env |= {"PYTHONPATH": str(agent / "src"), "UNIOVER_TEST_TASK_SWEEP": "0", **env_extra}
    return subprocess.run(  # noqa: S603 - o próprio pytest, só com nós fixos deste arquivo
        [
            sys.executable,
            "-m",
            "pytest",
            *(f"tests/test_update_path_migration.py::{name}" for name in UPDATE_TESTS_RUN),
            "-p",
            "no:cacheprovider",
            "--no-cov",
            "-q",
            f"--basetemp={tmp_path / 'inner'}",
            *options,
        ],
        cwd=agent,
        env=env,
        capture_output=True,
        text=True,
        timeout=300,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        check=False,
    )


def lock_swaps_of(monkeypatch: pytest.MonkeyPatch, target: Path, failures: int) -> list[Path]:
    """Another process holds `target`: its first `failures` swaps are refused, as by antivirus."""
    real = os.replace
    refused: list[Path] = []

    def locked(source: str | os.PathLike[str], destination: str | os.PathLike[str]) -> None:
        if Path(destination) == target and len(refused) < failures:
            refused.append(target)
            raise PermissionError("file in use")
        real(source, destination)

    monkeypatch.setattr(os, "replace", locked)
    monkeypatch.setattr(time, "sleep", lambda _seconds: None)
    return refused


def system_installation_folder() -> Path:
    """A instalação de verdade, pela pasta que o registro do Windows informa. Só lê."""
    import winreg  # noqa: PLC0415 - só existe no Windows

    key = r"Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders"
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key) as handle:
        return Path(str(winreg.QueryValueEx(handle, "Local AppData")[0])) / "UniOver"


def watch_counter_removal(
    monkeypatch: pytest.MonkeyPatch, counter: Path, *, held: bool
) -> list[Path]:
    """Records each removal of the failed attempts counter; `held` refuses it, as an antivirus."""
    unlink = Path.unlink
    requested: list[Path] = []

    def watched(path: Path, missing_ok: bool = False) -> None:
        if path == counter:
            requested.append(path)
            if held:
                raise PermissionError(32, "file in use", str(path))
        unlink(path, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", watched)
    return requested
