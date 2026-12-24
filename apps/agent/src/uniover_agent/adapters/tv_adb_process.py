"""Onde está o `adb` do PC e como rodá-lo: um processo por comando, sem shell e sem janela."""

import asyncio
import os
import shutil
import sys
from collections.abc import Awaitable, Callable, Sequence
from pathlib import Path
from typing import Final

from uniover_agent.adapters.process import exec_hidden
from uniover_agent.adapters.tv_adb_parsing import AdbOutput

_ADB_EXECUTABLE: Final = "adb.exe" if sys.platform == "win32" else "adb"

Runner = Callable[[Sequence[str], float], Awaitable[AdbOutput]]


def locate_adb(configured: str | None, base: Path | None = None) -> Path | None:
    """Acha o `adb`: o caminho configurado, senão o `PATH`, senão os lugares conhecidos.

    Os lugares conhecidos, nesta ordem: o `platform-tools` que o instalador do UniOver baixa para
    a pasta de instalação (`tools/platform-tools`), o do Android SDK e o pacote do winget. Caminho
    configurado que não existe **não** cai nos outros: foi uma escolha explícita errada.
    """
    if configured:
        path = Path(configured)
        return path if path.is_file() else None
    on_path = shutil.which("adb")
    if on_path:
        return Path(on_path)
    for candidate in _known_adb_places(base):
        if candidate.is_file():
            return candidate
    return None


def _known_adb_places(base: Path | None) -> list[Path]:
    places: list[Path] = []
    root = base if base is not None else _installation_base()
    if root is not None:
        places.append(root / "tools" / "platform-tools" / _ADB_EXECUTABLE)
    local = os.environ.get("LOCALAPPDATA")
    if local:
        places.append(Path(local) / "Android" / "Sdk" / "platform-tools" / _ADB_EXECUTABLE)
        packages = Path(local) / "Microsoft" / "WinGet" / "Packages"
        try:
            found = sorted(packages.glob("Google.PlatformTools_*"), reverse=True)
        except OSError:
            found = []
        places.extend(folder / "platform-tools" / _ADB_EXECUTABLE for folder in found)
    return places


def _installation_base() -> Path | None:
    from uniover_agent.adapters.installation import installation_base  # noqa: PLC0415

    try:
        return installation_base()
    except OSError:
        return None


async def run_process(argv: Sequence[str], seconds: float) -> AdbOutput:
    """Roda o processo sem shell e devolve a saída; tempo estourado mata e levanta `TimeoutError`.

    O `adb` pode ter de subir o servidor dele na primeira chamada; o tempo vale para tudo isso.
    """
    # Sem janela: o `adb` não pode piscar um console a cada comando.
    process = await exec_hidden(
        *argv,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        stdout, stderr = await asyncio.wait_for(process.communicate(), seconds)
    except BaseException:
        # Tempo estourado ou cancelamento: não deixa o processo (nem o servidor que ele subiu)
        # segurando os canos.
        if process.returncode is None:
            process.kill()
        await asyncio.shield(process.wait())
        raise
    text = (
        stdout.decode("utf-8", errors="replace") + "\n" + stderr.decode("utf-8", errors="replace")
    )
    return AdbOutput(process.returncode if process.returncode is not None else -1, text)
