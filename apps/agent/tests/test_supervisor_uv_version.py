"""Supervisor: um `uv` anterior a 0.9.8 (que não entende o `exclude-dependencies` do pyproject) é avisado e atualizado.

Os mesmos scripts de verdade dos outros testes do supervisor (Windows PowerShell 5.1, `uv` e `winget` falsos, instalação
falsa em pasta temporária). Medido com o `uv` de verdade: da 0.4.30 à 0.9.7 o `uv sync --frozen` sincroniza o lock do agente
normalmente (só avisa da chave desconhecida); da 0.9.8 em diante a chave é entendida. O que um `uv` antigo faria errado é
qualquer comando SEM --frozen refazer a resolução, trazendo de volta o pacote `av`.
"""

import time
from pathlib import Path

import pytest

from .test_supervisor_guardrails import POWERSHELL, Pc, heartbeat, wait_for

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")

CHECK_SOON = {"UNIOVER_SUPERVISOR_UV_CHECK_SECONDS": "0.5"}


@pytest.fixture
def pc(tmp_path: Path) -> Pc:
    return Pc(tmp_path)


def fake_winget(pc: Pc, *, installed: bool) -> Path:
    """`winget list` diz se o uv veio dele; `winget upgrade` só anota que foi chamado."""
    marker = pc.bin.parent / "winget-upgrades.txt"
    list_line = (
        "echo astral-sh.uv 0.8.0 & exit /b 0" if installed else "echo Nenhum pacote & exit /b 1"
    )
    (pc.bin / "winget.cmd").write_text(
        "\n".join(
            [
                "@echo off",
                f'if "%~1"=="list" ({list_line})',
                f'if "%~1"=="upgrade" (echo %* >>"{marker}" & exit /b 0)',
                "exit /b 0",
                "",
            ]
        ),
        encoding="ascii",
    )
    return marker


def settle_agent(pc: Pc) -> None:
    assert wait_for(lambda: pc.starts() >= 1, 40), pc.supervisor_log()


def diagnostic_kinds(pc: Pc) -> list[str]:
    return [entry["kind"] for entry in pc.diagnostics()]


def test_an_old_uv_is_reported_and_winget_is_asked_to_update_it(pc: Pc) -> None:
    marker = fake_winget(pc, installed=True)
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    with heartbeat(pc.alive), pc.running(UNIOVER_TEST_UV_VERSION="0.8.0", **CHECK_SOON):
        settle_agent(pc)
        assert wait_for(marker.exists, 40), pc.supervisor_log()
        time.sleep(2)
    assert "supervisor.old_uv" in diagnostic_kinds(pc)
    detail = next(e["detail"] for e in pc.diagnostics() if e["kind"] == "supervisor.old_uv")
    assert "0.8.0" in detail
    assert "0.9.8" in detail
    assert "astral-sh.uv" in marker.read_text("ascii")
    # Uma vez só por execução, e o agente nunca esperou por isso.
    assert marker.read_text("ascii").count("upgrade") == 1
    assert pc.starts() == 1


def test_the_agent_starts_before_the_uv_is_checked(pc: Pc) -> None:
    fake_winget(pc, installed=True)
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    # Prazo longo: a conferência nem chega a rodar, e o agente já está de pé.
    with (
        heartbeat(pc.alive),
        pc.running(UNIOVER_TEST_UV_VERSION="0.8.0", UNIOVER_SUPERVISOR_UV_CHECK_SECONDS="600"),
    ):
        settle_agent(pc)
        time.sleep(3)
    assert "supervisor.old_uv" not in diagnostic_kinds(pc)


def test_an_old_uv_that_did_not_come_from_winget_is_reported_but_left_alone(pc: Pc) -> None:
    marker = fake_winget(pc, installed=False)
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    with heartbeat(pc.alive), pc.running(UNIOVER_TEST_UV_VERSION="0.7.0", **CHECK_SOON):
        settle_agent(pc)
        assert wait_for(lambda: "supervisor.old_uv" in diagnostic_kinds(pc), 40), (
            pc.supervisor_log()
        )
        time.sleep(2)
    assert not marker.exists()
    assert "nao veio do winget" in pc.supervisor_log()
    assert pc.starts() == 1


@pytest.mark.parametrize("version", ["0.9.8", "0.11.19", "1.0.0"])
def test_a_uv_that_understands_the_project_is_left_alone(pc: Pc, version: str) -> None:
    marker = fake_winget(pc, installed=True)
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    with heartbeat(pc.alive), pc.running(UNIOVER_TEST_UV_VERSION=version, **CHECK_SOON):
        settle_agent(pc)
        time.sleep(4)
    assert "supervisor.old_uv" not in diagnostic_kinds(pc)
    assert not marker.exists()


def record_version_calls(pc: Pc) -> Path:
    """Faz o `uv` falso, já escrito, anotar cada `--version` pedido."""
    seen = pc.bin.parent / "version-calls.txt"
    script = pc.bin / "uv.cmd"
    text = script.read_text("ascii")
    assert "\n:version\n" in text
    script.write_text(
        text.replace("\n:version\n", f'\n:version\necho x>>"{seen}"\n'), encoding="ascii"
    )
    return seen


def test_build_metadata_is_not_part_of_an_old_uv_version(pc: Pc) -> None:
    fake_winget(pc, installed=False)
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    version = "0.9.7+5 (85b1b6a4e 2025-11-07)"
    with heartbeat(pc.alive), pc.running(UNIOVER_TEST_UV_VERSION=version, **CHECK_SOON):
        settle_agent(pc)
        assert wait_for(lambda: "supervisor.old_uv" in diagnostic_kinds(pc), 40), (
            pc.supervisor_log()
        )
    detail = next(e["detail"] for e in pc.diagnostics() if e["kind"] == "supervisor.old_uv")
    assert "(0.9.7)" in detail
    assert "85b1b6a4e" not in detail


@pytest.mark.parametrize(
    "version", ["0.9.8+5 (85b1b6a4e 2025-11-07)", "0.11.19 (85b1b6a4e 2025-11-07)"]
)
def test_build_metadata_does_not_make_a_current_uv_old(pc: Pc, version: str) -> None:
    marker = fake_winget(pc, installed=True)
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    seen = record_version_calls(pc)
    with heartbeat(pc.alive), pc.running(UNIOVER_TEST_UV_VERSION=version, **CHECK_SOON):
        settle_agent(pc)
        assert wait_for(seen.exists, 40), pc.supervisor_log()
        time.sleep(2)
    assert "supervisor.old_uv" not in diagnostic_kinds(pc)
    assert not marker.exists()


def test_a_uv_that_does_not_say_its_version_is_left_alone(pc: Pc) -> None:
    marker = fake_winget(pc, installed=True)
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    with heartbeat(pc.alive), pc.running(**CHECK_SOON):
        settle_agent(pc)
        time.sleep(4)
    assert "supervisor.old_uv" not in diagnostic_kinds(pc)
    assert not marker.exists()


def test_every_uv_command_of_the_supervisor_runs_frozen(pc: Pc, tmp_path: Path) -> None:
    # `UV_FROZEN`: um `uv run` não refaz a resolução (que, num uv antigo, traria o `av` de volta).
    # `UV_COMPILE_BYTECODE`: o sync deixa as dependências compiladas (partida fria mais curta).
    seen = tmp_path / "frozen.txt"
    pc.uv(
        [
            'echo [%UV_FROZEN%][%UV_COMPILE_BYTECODE%]>>"%UNIOVER_TEST_FROZEN%"',
            "ping -n 300 127.0.0.1 > nul",
            "exit /b 0",
        ]
    )
    with heartbeat(pc.alive), pc.running(UNIOVER_TEST_FROZEN=str(seen)):
        settle_agent(pc)
        assert wait_for(seen.exists, 20)
    assert seen.read_text("ascii").split()[0] == "[1][1]"


def test_no_uv_command_of_the_supervisor_brings_the_dev_group(pc: Pc, tmp_path: Path) -> None:
    # O grupo `dev` do pyproject (pytest, mypy, ruff...) nunca vai para o PC: `--no-dev` em cada
    # `uv sync` e `uv run` (uv antigos ignoram `UV_NO_DEV`, que fica só como reforço).
    seen = tmp_path / "calls.txt"
    record = 'echo [%UV_NO_DEV%] %*>>"%UNIOVER_TEST_CALLS%"'
    waiting = "ping -n 300 127.0.0.1 > nul"
    pc.uv(
        [record, waiting, "exit /b 0"],
        sync_lines=[record, "exit /b 0"],
        tray_lines=[record, waiting, "exit /b 0"],
        update_lines=[record, "exit /b 0"],
    )
    with heartbeat(pc.alive), pc.running(UNIOVER_TEST_CALLS=str(seen)):
        settle_agent(pc)
        assert wait_for(lambda: pc.tray_starts() >= 1, 20), pc.supervisor_log()
        time.sleep(1)
    calls = seen.read_text("ascii").splitlines()
    assert {line.split()[1] for line in calls} >= {"sync", "run"}
    assert any(line.rstrip().endswith("uniover-agent tray") for line in calls)
    assert [line for line in calls if not line.startswith("[1] ") or "--no-dev" not in line] == []
