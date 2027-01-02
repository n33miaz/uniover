"""O que a configuração, a bandeja e o registro leem da atualização, sem a rede dela.

`self_update` importa httpx e cryptography; quem só precisa saber o canal, a versão gravada ou se
é um ensaio importa daqui e o processo não as carrega (a bandeja é o caso que pesa). O
`self_update` reexporta tudo, com os mesmos objetos.
"""

import json
import re
from dataclasses import dataclass, field
from pathlib import Path

# `main` e `develop` em agent.toml são valores legados do canal de produção. A branch ativa
# fica em um arquivo, sem precisar alterar cada PC ao migrar para main ou homolog.
CHANNELS = ("main", "develop", "homolog")
DEFAULT_CHANNEL = "develop"
# Ensaio de atualização (`tools/upgrade-drill.ps1`): com `UNIOVER_UPDATE_DRILL=1`, as duas
# consultas da atualização vão para um servidor local em vez do GitHub. Sem a variável de modo
# nada disso é lido, e em produção ela nunca existe.
DRILL_ENV = "UNIOVER_UPDATE_DRILL"
VERSION_FILE = ".version"
# Beside `.version`: the newest commit known to carry the very files of the installed one. The
# supervisor restarts the agent when `.version` changes, so that file only names the package.
SAME_FILES_FILE = ".same-files.json"
_SHA = re.compile(r"[0-9a-f]{40}")


def read_version(source: Path) -> str | None:
    try:
        text = (source / VERSION_FILE).read_text(encoding="utf-8").strip()
    except OSError:
        return None
    return text or None


@dataclass(frozen=True, slots=True)
class SameFiles:
    """`current` has the same installed files as `installed`; `files` is their digest."""

    installed: str
    current: str
    files: str


def read_same_files(source: Path) -> SameFiles | None:
    """The record beside the installed version, or `None` if it is missing or not about it."""
    try:
        data = json.loads((source / SAME_FILES_FILE).read_text(encoding="utf-8"))
        record = SameFiles(data["installed"], data["current"], data["files"])
    except OSError, ValueError, KeyError, TypeError:
        return None
    values = (record.installed, record.current, record.files)
    if not all(isinstance(value, str) for value in values) or not _SHA.fullmatch(record.current):
        return None
    return record if record.installed == read_version(source) else None


def current_version(source: Path) -> str | None:
    """The commit the installation is up to date with: the installed one or a later equal one."""
    record = read_same_files(source)
    return record.current if record is not None else read_version(source)


@dataclass(frozen=True, slots=True)
class UpdateResult:
    updated: bool
    message: str
    # Para o estado que a tela do dono mostra (`update-status.json`); `None` = nada a registrar.
    # Fora da comparação: quem compara resultados olha só `updated` e `message`.
    outcome: str | None = field(default=None, compare=False)
    latest: str | None = field(default=None, compare=False)
    blocked: str | None = field(default=None, compare=False)
    # A conferência de integridade recusou o pacote (e não uma falha comum de rede ou de disco).
    rejected: bool = field(default=False, compare=False)
    # Epoch at which the interval between automatic swaps lets `latest` in.
    waiting_until: float | None = field(default=None, compare=False)
