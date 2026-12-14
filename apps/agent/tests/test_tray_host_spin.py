"""A animação de "atualizando" do host da bandeja, rodando o trecho real do `tray-host.ps1`.

Cada caso monta os estados que o agente grava, chama `Set-SpinPlan` e dá os tiques do temporizador
um a um, sem a bandeja de verdade: o que importa é qual `.ico` fica no ícone a cada tique.
"""

import json
import subprocess
from pathlib import Path

import pytest

from uniover_agent.adapters import tray_host
from uniover_agent.adapters.tray_assets import assets_dir
from uniover_agent.core.tray_model import fade_in_files, fade_out_files, spin_files

from .test_tray_comes_back import POWERSHELL

View = dict[str, object]

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows PowerShell")

_START = "$script:spinPlaylist = @()"
_END = "$lastState = ''"
_TICK = "$spinTimer.add_Tick("
_SHOW = "[Console]::Out.WriteLine('SHOWN ' + [IO.Path]::GetFileName([string]$script:currentIcon))"


def _view(icon: str, *, spin: list[str] | None = None, folder: Path | None = None) -> View:
    base = folder or assets_dir()
    return {
        "icon": str(assets_dir() / icon),
        "spin": [str(base / name) for name in spin or []],
        "spin_in": [str(assets_dir() / name) for name in fade_in_files()],
        "spin_out": [str(assets_dir() / name) for name in fade_out_files()],
        "spin_ms": 40,
        "fade_ms": 60,
    }


UPDATING = _view("updating-00.ico", spin=list(spin_files()))
CONNECTED = _view("connected.ico")
ERROR = _view("error.ico")


def _run(tmp_path: Path, steps: list[View | int]) -> list[str]:
    """Roda a sequência: um dict é um estado novo (`Set-SpinPlan`), um número é quantos tiques dar.

    Devolve o nome do `.ico` no ícone depois de cada tique."""
    host = tray_host.host_script().read_text(encoding="ascii")
    block = host[host.index(_START) : host.index(_END)]
    assert block.count(_TICK) == 1
    block = block.replace(_TICK, "$script:spinTick = (")
    lines = [
        "$ErrorActionPreference = 'Stop'",
        "Add-Type -AssemblyName System.Windows.Forms, System.Drawing",
        "$icon = [pscustomobject]@{ Icon = $null }",
        "$script:currentIcon = ''",
        block,
    ]
    for step in steps:
        if isinstance(step, dict):
            encoded = json.dumps(step).replace("'", "''")
            lines.append(f"Set-SpinPlan ('{encoded}' | ConvertFrom-Json)")
        else:
            lines.extend(f"& $script:spinTick; {_SHOW}" for _ in range(step))
    script = tmp_path / "spin.ps1"
    script.write_text("\n".join(lines), encoding="ascii")
    result = subprocess.run(  # noqa: S603 - executável fixo; trecho do script do repositório
        [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
        check=False,
        capture_output=True,
        text=True,
        creationflags=0x08000000,
        timeout=60,
    )
    assert result.returncode == 0, result.stderr or result.stdout
    return [line[6:] for line in result.stdout.splitlines() if line.startswith("SHOWN")]


def test_a_new_update_starts_its_turn_at_the_first_frame(tmp_path: Path) -> None:
    fades = len(fade_in_files())
    shown = _run(
        tmp_path,
        [UPDATING, fades + 5, CONNECTED, fades + 1, UPDATING, fades + 1],
    )

    # A volta anterior parou no meio; a nova abre o recorte e segue do quadro 0, sem salto.
    assert shown[-1] == "updating-00.ico", shown


def test_a_state_that_arrives_while_the_cutout_closes_is_where_it_ends(tmp_path: Path) -> None:
    fades = len(fade_in_files())
    shown = _run(tmp_path, [UPDATING, fades + 2, CONNECTED, 1, ERROR, fades + 1])

    assert shown[-1] == "error.ico", shown
    # O fechamento nunca passa por um verde parado no caminho para o vermelho.
    assert "connected.ico" not in shown, shown


def test_the_cutout_closes_into_the_icon_of_the_state_that_arrived(tmp_path: Path) -> None:
    fades = len(fade_in_files())
    shown = _run(tmp_path, [UPDATING, fades + 2, ERROR, fades + 1])

    assert shown[-fades - 1 : -1] == list(fade_out_files()), shown
    assert shown[-1] == "error.ico", shown
    assert "connected.ico" not in shown, shown


@pytest.mark.parametrize("broken", ["missing", "corrupt"])
def test_a_frame_that_cannot_load_falls_back_to_the_state_icon(tmp_path: Path, broken: str) -> None:
    frames = tmp_path / "frames"
    frames.mkdir()
    if broken == "corrupt":
        (frames / "bad.ico").write_bytes(b"not an icon")
    view = _view("updating-00.ico", spin=["bad.ico"], folder=frames)
    view["spin_in"] = []
    shown = _run(tmp_path, [view, 2])

    assert shown == ["updating-00.ico", "updating-00.ico"], shown
