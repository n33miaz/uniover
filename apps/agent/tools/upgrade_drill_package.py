"""Pacote da candidata do ensaio de atualização: o que o zip do GitHub traria.

Lê `apps/agent` e o ícone da árvore local ou de um commit, gera o zip no formato do GitHub e as
variantes (seguinte, sem índice, quebrada, com defeito plantado). Só o `upgrade_drill.py` o usa.
"""

import hashlib
import io
import re
import shutil
import subprocess
import tarfile
import zipfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
AGENT_REL = "apps/agent"
ICON_REL = "apps/web/public/icons/icon-192.png"
MAIN_REL = "apps/agent/src/uniover_agent/main.py"
GIT = shutil.which("git") or "git"


def git(*args: str) -> bytes:
    done = subprocess.run(  # noqa: S603 - git com argumentos fixos
        [GIT, "-C", str(REPO), *args], check=True, capture_output=True
    )
    return done.stdout


def working_tree_files() -> dict[str, bytes]:
    """`apps/agent` e o ícone, como estão na árvore local (inclui o que ainda não foi commitado)."""
    listing = git("ls-files", "-z", "-c", "-o", "--exclude-standard", "--", AGENT_REL, ICON_REL)
    files: dict[str, bytes] = {}
    for name in listing.decode("utf-8").split("\0"):
        path = REPO / name
        if name and path.is_file():
            files[name] = path.read_bytes()
    return files


def ref_files(ref: str) -> dict[str, bytes]:
    """`apps/agent` e o ícone como estão num commit."""
    data = git("archive", "--format=tar", ref, "--", AGENT_REL, ICON_REL)
    files: dict[str, bytes] = {}
    with tarfile.open(fileobj=io.BytesIO(data)) as bundle:
        for member in bundle.getmembers():
            handle = bundle.extractfile(member) if member.isfile() else None
            if handle is not None:
                files[member.name] = handle.read()
    return files


def fake_sha(files: dict[str, bytes], tag: str) -> str:
    """Identificador de 40 hexadecimais do conteúdo (a candidata não tem commit publicado)."""
    digest = hashlib.sha1(tag.encode(), usedforsecurity=False)
    for name in sorted(files):
        digest.update(name.encode())
        digest.update(hashlib.sha1(files[name], usedforsecurity=False).digest())
    return digest.hexdigest()


def zip_bytes(files: dict[str, bytes], sha: str) -> bytes:
    """Zip no formato do GitHub: tudo dentro de `uniover-<sha>/`."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as bundle:
        # O GitHub grava o commit no comentario do zip, e a atualizacao confere.
        bundle.comment = sha.encode("ascii")
        for name in sorted(files):
            bundle.writestr(f"uniover-{sha}/{name}", files[name])
    return buffer.getvalue()


_TRAY_START = b"return Start-Process -FilePath $Uv -ArgumentList $arguments -PassThru -WindowStyle"
DEFECTS = {
    # Prova de que o ensaio pega defeito: o icone da bandeja passa a abrir janela.
    "window": (
        f"{AGENT_REL}/tools/run-agent.ps1",
        _TRAY_START + b" Hidden",
        _TRAY_START + b" Normal",
    ),
    # O agente da versao nova cai logo ao iniciar (comando que nao existe).
    "crash": (
        f"{AGENT_REL}/tools/run-agent.ps1",
        b"uniover-agent run'",
        b"uniover-agent inexistente'",
    ),
}


def with_defect(files: dict[str, bytes], name: str) -> dict[str, bytes]:
    """A candidata com um defeito conhecido plantado (`--inject-defect`), para provar o ensaio."""
    path, old, new = DEFECTS[name]
    if old not in files[path]:
        raise SystemExit(f"o defeito '{name}' nao se aplica mais a {path}")
    return {**files, path: files[path].replace(old, new)}


def next_variant(files: dict[str, bytes]) -> dict[str, bytes]:
    """A candidata seguinte: a mesma árvore com mais uma linha num arquivo do ensaio.

    Cada passo muda o conteúdo: o agente não instala um commit com os arquivos que já usa."""
    name = f"{AGENT_REL}/DRILL-NEXT.txt"
    return {**files, name: files.get(name, b"") + b"candidata seguinte do ensaio\n"}


def offline_variant(files: dict[str, bytes]) -> dict[str, bytes]:
    """A mesma candidata com outro conteúdo (outro commit), para a fase sem acesso ao índice."""
    return {**files, f"{AGENT_REL}/DRILL-OFFLINE.txt": b"candidata sem acesso ao indice\n"}


def lock_packages(lock: bytes) -> set[str]:
    """Nomes dos pacotes de um `uv.lock` (o que um sync precisa ter em mãos)."""
    text = lock.decode("utf-8", errors="replace")
    return set(re.findall(r'^name = "([^"]+)"', text, re.MULTILINE))


def broken_variant(files: dict[str, bytes]) -> dict[str, bytes]:
    """Candidata que não importa: `main.py` levanta erro ao ser carregado."""
    return {**files, MAIN_REL: files[MAIN_REL] + b"\nraise RuntimeError('quebrada de proposito')\n"}
