"""Onde está o `adb` do PC e como rodá-lo: um processo por comando, sem shell e sem janela."""

import asyncio
import contextlib
import os
import shutil
import sys
from collections.abc import Awaitable, Callable, Sequence
from pathlib import Path
from typing import Final

from uniover_agent.adapters.process import exec_hidden
from uniover_agent.adapters.tv_adb_parsing import AdbOutput

_ADB_EXECUTABLE: Final = "adb.exe" if sys.platform == "win32" else "adb"

# As duas saídas de um processo, somadas. A maior é a de `aapt2 dump resources`: 16 MB no APK do
# próprio Android, que tem mais recursos que os apps de TV.
PROCESS_OUTPUT_MAX_BYTES: Final = 64 * 1024 * 1024
_CHUNK_BYTES: Final = 64 * 1024

# Quanto se espera pelo fim dos canos de um processo morto: outro que ele iniciou, como o servidor
# do `adb`, pode segurá-los enquanto viver.
PROCESS_PIPES_SECONDS: Final = 1.0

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


class ProcessOutputTooLarge(OSError):  # noqa: N818
    """O processo escreveu mais que o limite e foi encerrado."""


async def _read_output(process: asyncio.subprocess.Process) -> tuple[bytearray, bytearray]:
    """`communicate()` com um limite para a soma das duas saídas."""
    assert process.stdout is not None and process.stderr is not None  # noqa: S101 - são canos
    left = PROCESS_OUTPUT_MAX_BYTES

    async def read(stream: asyncio.StreamReader) -> bytearray:
        nonlocal left
        data = bytearray()
        while chunk := await stream.read(_CHUNK_BYTES):
            left -= len(chunk)
            if left < 0:
                raise ProcessOutputTooLarge("saída grande demais")
            data += chunk
        return data

    try:
        # Grupo e não `gather`: o erro de uma leitura encerra a outra, e os canos ficam livres.
        async with asyncio.TaskGroup() as group:
            stdout = group.create_task(read(process.stdout))
            stderr = group.create_task(read(process.stderr))
    except ExceptionGroup as failed:
        raise failed.exceptions[0] from None
    await process.wait()
    return stdout.result(), stderr.result()


async def _kill(process: asyncio.subprocess.Process) -> None:
    """Mata o processo e esvazia os canos, sem guardar, por até `PROCESS_PIPES_SECONDS`."""
    assert process.stdout is not None and process.stderr is not None  # noqa: S101 - são canos
    if process.returncode is None:
        process.kill()

    async def discard(stream: asyncio.StreamReader) -> None:
        while await stream.read(_CHUNK_BYTES):
            pass

    with contextlib.suppress(TimeoutError):
        async with asyncio.timeout(PROCESS_PIPES_SECONDS):
            await asyncio.gather(discard(process.stdout), discard(process.stderr))
            # Só com os canos no fim: `wait` também pode esperar por eles.
            await process.wait()


async def run_process(argv: Sequence[str], seconds: float) -> AdbOutput:
    """Roda o processo sem shell e devolve a saída; tempo estourado mata e levanta `TimeoutError`.

    Saída além de `PROCESS_OUTPUT_MAX_BYTES` também mata, e levanta `ProcessOutputTooLarge`.

    O `adb` pode ter de subir o servidor dele na primeira chamada; o tempo vale para tudo isso, e
    o erro sai no máximo `PROCESS_PIPES_SECONDS` depois, seja quem for que ainda segure os canos.
    """
    # Sem janela: o `adb` não pode piscar um console a cada comando.
    process = await exec_hidden(
        *argv,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        stdout, stderr = await asyncio.wait_for(_read_output(process), seconds)
    except BaseException:
        # Tempo estourado, saída demais ou cancelamento: o processo não fica vivo.
        await asyncio.shield(_kill(process))
        raise
    text = (
        stdout.decode("utf-8", errors="replace") + "\n" + stderr.decode("utf-8", errors="replace")
    )
    return AdbOutput(process.returncode if process.returncode is not None else -1, text)
