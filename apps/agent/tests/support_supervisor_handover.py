r"""Apoio dos testes da passagem sem queda do supervisor `run-agent.ps1`.

O laço de verdade (Windows PowerShell 5.1) com um `uv` falso numa instalação falsa. O agente antigo
é um processo que só sai quando o teste o manda (arquivo `old-stop`), e o novo, o de
`run --handover`,
faz o que o cenário pede: assume (manda o antigo sair), cai, não conecta ou diz que a API não sabe.
Os tempos curtos vêm das variáveis `UNIOVER_SUPERVISOR_*`, como nos outros testes do supervisor.
"""

import json
from pathlib import Path

import pytest

from .support import read_now, read_text_retrying
from .test_supervisor_guardrails import CURRENT, Pc

NEW = "b" * 40


class HandoverPc(Pc):
    """`Pc` com um `uv` que sabe o `run --handover` e o `self-update --apply`."""

    def __init__(self, tmp_path: Path) -> None:
        super().__init__(tmp_path)
        self.old_stop = tmp_path / "old-stop"
        self.handovers = tmp_path / "passagens.txt"
        self.launched = tmp_path / "agente-ambiente.txt"
        # A versão de sempre (`app` + `runtime\\venv`) inteira: é para onde a volta atrás vai.
        (self.base / "app" / "tools").mkdir(parents=True, exist_ok=True)
        (self.base / "app" / "pyproject.toml").write_text("[project]\n", encoding="utf-8")
        (self.base / "app" / "tools" / "run-agent.ps1").write_text("# antigo\n", encoding="ascii")
        (self.runtime / "venv" / "Scripts").mkdir(parents=True)
        (self.runtime / "venv" / "Scripts" / "python.exe").write_bytes(b"")

    def fake(
        self,
        handover_lines: list[str],
        apply_lines: list[str] | None = None,
        *,
        old_obeys_exit_request: bool = False,
    ) -> None:
        """`old_obeys_exit_request`: o agente antigo atende o pedido de saída ordenada do supervisor
        (`runtime/handover-exit`), como o agente de hoje; sem isto ele o ignora, como uma versão
        que ainda não o conhece."""
        exit_request = (
            [
                r'if exist "%LOCALAPPDATA%\UniOver\runtime\handover-exit" ('
                r'copy /y "%LOCALAPPDATA%\UniOver\runtime\handover-exit" '
                r'"%UNIOVER_TEST_LAUNCHED%.exitreq" >nul & exit /b 0)'
            ]
            if old_obeys_exit_request
            else []
        )
        lines = [
            "@echo off",
            'if "%~1"=="--version" goto version',
            'if "%~1"=="sync" goto sync',
            'if "%~6"=="self-update" goto update',
            'if "%~6"=="tray" goto tray',
            'if "%~6"=="run" goto run',
            "exit /b 0",
            ":version",
            "exit /b 0",
            ":sync",
            "exit /b 0",
            ":update",
            'if "%~7"=="--apply" goto apply',
            "exit /b 0",
            ":apply",
            *(apply_lines or ["exit /b 0"]),
            ":tray",
            'echo x>>"%UNIOVER_TEST_TRAYS%"',
            "ping -n 300 127.0.0.1 > nul",
            "exit /b 0",
            ":run",
            'if "%~7"=="--handover" goto handover',
            'echo x>>"%UNIOVER_TEST_AGENTS%"',
            # O `>` cria o arquivo vazio antes de escrever: quem espera o arquivo existir leria
            # vazio. Grava ao lado e renomeia, já completo.
            "echo %UNIOVER_APP_DIR%^|%UV_PROJECT_ENVIRONMENT%^|%~3"
            ' >"%UNIOVER_TEST_LAUNCHED%.partial"',
            'move /y "%UNIOVER_TEST_LAUNCHED%.partial" "%UNIOVER_TEST_LAUNCHED%" >nul',
            ":oldwait",
            'if exist "%UNIOVER_TEST_OLDSTOP%" exit /b 0',
            *exit_request,
            "ping -n 2 127.0.0.1 > nul",
            "goto oldwait",
            ":handover",
            'echo x>>"%UNIOVER_TEST_HANDOVERS%"',
            'echo %UNIOVER_APP_DIR%^|%UV_PROJECT_ENVIRONMENT%^|%~3 >"%UNIOVER_TEST_LAUNCHED%.new"',
            'echo %UNIOVER_HANDOVER_DEADLINE%>"%UNIOVER_TEST_LAUNCHED%.deadline"',
            *handover_lines,
            "",
        ]
        (self.bin / "uv.cmd").write_text("\n".join(lines), encoding="ascii")

    def stage(self, sha: str) -> None:
        """Uma versão preparada inteira (código, supervisor, marca da versão e ambiente)."""
        app = self.base / "app.staging" / sha
        (app / "tools").mkdir(parents=True)
        (app / "pyproject.toml").write_text("[project]\n", encoding="utf-8")
        (app / "tools" / "run-agent.ps1").write_text("# novo\n", encoding="ascii")
        (app / ".version").write_text(sha + "\n", encoding="ascii")
        venv = self.runtime / f"venv-{sha}" / "Scripts"
        venv.mkdir(parents=True)
        (venv / "python.exe").write_bytes(b"")

    def mark_prepared(self, sha: str) -> None:
        body = {"sha": sha, "app": f"app.staging\\{sha}", "venv": f"runtime\\venv-{sha}"}
        (self.runtime / "prepared.json").write_text(json.dumps(body), encoding="utf-8")

    def write_pointer(self, current: str, *, with_legacy_previous: bool = False) -> None:
        """A versão preparada `current` em uso e, se pedido, a de sempre (`app`) como anterior."""
        body: dict[str, object] = {
            "v": 1,
            "current": {
                "sha": current,
                "app": f"app.staging\\{current}",
                "venv": f"runtime\\venv-{current}",
            },
        }
        if with_legacy_previous:
            body["previous"] = {"sha": None, "app": "app", "venv": "runtime\\venv"}
        (self.runtime / "current.json").write_text(json.dumps(body), encoding="utf-8")

    def pointer(self) -> dict[str, dict[str, str | None]]:
        loaded: dict[str, dict[str, str | None]] = json.loads(
            read_text_retrying(self.runtime / "current.json", encoding="utf-8")
        )
        return loaded

    def pointer_app(self) -> str | None:
        """A pasta da versão em uso segundo o ponteiro, ou `None` se ele não está legível agora
        (para esperar com `wait_for` sem que um instante de troca derrube o teste)."""
        try:
            app = json.loads(read_now(self.runtime / "current.json"))["current"]["app"]
        except ValueError, KeyError, TypeError:
            return None
        return app if isinstance(app, str) else None

    def environment(self, *, handover: bool = True) -> dict[str, str]:
        """O ambiente do supervisor. A passagem (`update_handover`) vem LIGADA aqui: o padrão da
        instalação é desligada, e o teste da reserva a desliga de propósito."""
        return {
            "UNIOVER_UPDATE_HANDOVER": "1" if handover else "0",
            "UNIOVER_TEST_OLDSTOP": str(self.old_stop),
            "UNIOVER_TEST_HANDOVERS": str(self.handovers),
            "UNIOVER_TEST_LAUNCHED": str(self.launched),
        }

    def handover_starts(self) -> int:
        text = self.handovers.read_text(encoding="ascii") if self.handovers.exists() else ""
        return len(text.splitlines())

    def trial(self) -> str | None:
        try:
            return read_text_retrying(self.runtime / "update-trial.txt", encoding="ascii")
        except FileNotFoundError:
            return None

    def write_trial_for_current(self) -> None:
        """A versão de sempre (`app`) está em prova, com a anterior guardada para onde voltar."""
        (self.runtime / "update-trial.txt").write_text(f"{CURRENT}|0", encoding="ascii")
        previous = self.base / "app.previous"
        (previous / "tools").mkdir(parents=True)
        (previous / "pyproject.toml").write_text("[project]\n", encoding="utf-8")
        (previous / "tools" / "run-agent.ps1").write_text("# anterior\n", encoding="ascii")
        (previous / ".version").write_text("c" * 40 + "\n", encoding="ascii")

    def state(self) -> dict[str, object]:
        """`update-status.json` como está agora (vazio se ainda não existe)."""
        try:
            loaded = json.loads(self.text("update-status.json"))
        except json.JSONDecodeError:
            return {}
        return loaded if isinstance(loaded, dict) else {}

    def text(self, name: str) -> str:
        try:
            return read_text_retrying(self.runtime / name, encoding="utf-8").strip()
        except FileNotFoundError:
            return ""


@pytest.fixture
def pc(tmp_path: Path) -> HandoverPc:
    return HandoverPc(tmp_path)


def trigger_update(pc: HandoverPc, sha: str = NEW) -> None:
    """O dono pede "Atualizar agora" com uma versão já preparada (o `self-update` falso é no-op)."""
    pc.stage(sha)
    pc.mark_prepared(sha)
    (pc.runtime / "update-now").write_text("", encoding="ascii")


CONNECTED = '{"token":"%UNIOVER_WINDOW_TOKEN%","connectedAt":"2026-11-10T12:00:00.000Z"}'
READY = (
    '{"token":"%UNIOVER_WINDOW_TOKEN%","connectedAt":"2026-11-10T12:00:00.000Z",'
    '"readyAt":"2026-11-10T12:00:03.000Z"}'
)
MARK_FILE = r'"%LOCALAPPDATA%\UniOver\runtime\connected.json"'
