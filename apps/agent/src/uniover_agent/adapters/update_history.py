"""What the update remembers about earlier versions: deferred, last attempted and blocked ones.

`self_update` re-exports everything, with the same objects.
"""

import logging
import re
from pathlib import Path

from uniover_agent.adapters import current_pointer
from uniover_agent.adapters.current_pointer import base_of
from uniover_agent.adapters.update_basics import read_version
from uniover_agent.config import Settings

_log = logging.getLogger("uniover_agent.adapters.self_update")

BLOCKED_VERSIONS_FILE = ".blocked-versions"
_SHA = re.compile(r"[0-9a-f]{40}")
DEFERRED_VERSIONS_FILE = ".deferred-versions"
DEFERRED_LOWDISK_FILE = ".deferred-lowdisk"
# O adiamento cresce a cada devolução do mesmo commit: 24 h, 72 h, uma semana. Num PC que segue
# lento, tentar de novo todo dia custaria uns 50 min fora do ar por dia (o sync em prova, 3 vezes).
DEFER_STEPS_SECONDS = (24 * 3600.0, 72 * 3600.0, 7 * 24 * 3600.0)


def lowdisk_deferred(source: Path) -> set[tuple[str, float]]:
    """As devoluções por falta de espaço (`.deferred-lowdisk`, uma linha `sha|epoch` por devolução).

    O `epoch` é o da linha da mesma devolução em `.deferred-versions`: só assim se sabe se a
    devolução MAIS RECENTE de um commit foi por disco. Arquivo à parte de propósito:
    `.deferred-versions` mantém o formato `sha|epoch` que a versão anterior (a que volta numa
    devolução) sabe ler. Uma linha com campo a mais seria ignorada por ela, e a versão devolvida
    seria reinstalada na hora."""
    try:
        text = (base_of(source) / "runtime" / DEFERRED_LOWDISK_FILE).read_text(encoding="utf-8")
    except OSError:
        return set()
    marks: set[tuple[str, float]] = set()
    for line in text.splitlines():
        sha, _, stamp = line.strip().partition("|")
        try:
            moment = float(stamp)
        except ValueError:
            continue
        if _SHA.fullmatch(sha):
            marks.add((sha, moment))
    return marks


def deferred_versions(source: Path, now: float, *, disk_ok: bool = False) -> set[str]:
    """Commits que o supervisor devolveu por culpa do PC (demora, disco) e não por defeito deles.

    Não são bloqueados, mas voltar a instalar o mesmo commit a cada checagem seria um laço de
    atualizar e voltar: ficam adiados (`sha|epoch`, uma linha por devolução), cada vez por mais
    tempo (`DEFER_STEPS_SECONDS`), contado da última devolução.

    Com `disk_ok` (o disco voltou com folga), pula-se SÓ o primeiro degrau (as 24 h) de um commit
    cuja única devolução foi por falta de espaço: a causa passou, e a primeira falha por disco não
    deve segurar a versão por um dia. A partir da segunda devolução vale o adiamento que cresce
    (72 h, uma semana) mesmo com o disco livre, e uma devolução mais recente por outro motivo
    (demora, prova que não gravou com disco sobrando) também volta ao adiamento normal: sem isso o
    PC fraco repetiria o ciclo de instalar e voltar a cada checagem."""
    try:
        path = base_of(source) / "runtime" / DEFERRED_VERSIONS_FILE
        entries = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return set()
    returns: dict[str, list[float]] = {}
    for line in entries:
        sha, _, stamp = line.strip().partition("|")
        try:
            since = float(stamp)
        except ValueError:
            continue
        if _SHA.fullmatch(sha):
            returns.setdefault(sha, []).append(since)
    deferred: set[str] = set()
    by_disk = lowdisk_deferred(source) if disk_ok else set()
    for sha, stamps in returns.items():
        if len(stamps) == 1 and (sha, stamps[0]) in by_disk:
            continue
        period = DEFER_STEPS_SECONDS[min(len(stamps), len(DEFER_STEPS_SECONDS)) - 1]
        # Um carimbo no futuro (o relógio voltou) conta como adiado, até um período à frente. Os
        # que passam disso são falsos (a pilha do CMOS acabou e o relógio voltou anos): só eles
        # saem, e vale o maior dos que sobram. Inválido o conjunto todo, a versão nunca mais seria
        # adiada (as devoluções novas levam a data antiga) e voltaria ao laço de instalar e
        # devolver.
        valid = [stamp for stamp in stamps if stamp <= now + period]
        if valid and now - max(valid) < period:
            deferred.add(sha)
    return deferred


# `sha|epoch` of the last version whose update began. It is the version in use only if that update
# got in and stayed, whoever made the swap: a failure, a return to the previous version and a new
# installation leave another one in use, and then nothing waits.
LAST_ATTEMPT_FILE = ".last-update-attempt"


def record_attempt(source: Path, sha: str, now: float) -> None:
    try:
        current_pointer.replace_text(
            base_of(source) / "runtime" / LAST_ATTEMPT_FILE, f"{sha}|{now:.0f}"
        )
    except OSError:
        _log.warning("não consegui registrar o começo da atualização")


def min_interval_seconds() -> int:
    """The configured interval; the default when the configuration is refused."""
    try:
        return Settings().update_min_interval_seconds
    except ValueError:
        return int(Settings.model_fields["update_min_interval_seconds"].default)


def interval_end(source: Path) -> float | None:
    """When the interval counted from the last attempt ends; None without a readable record."""
    try:
        text = (base_of(source) / "runtime" / LAST_ATTEMPT_FILE).read_text(encoding="utf-8")
        return float(text.partition("|")[2]) + min_interval_seconds()
    except OSError, ValueError:
        return None


def swapped_recently(source: Path, now: float) -> bool:
    """Did the version in use get in less than the interval ago? A clock that went back says no."""
    try:
        text = (base_of(source) / "runtime" / LAST_ATTEMPT_FILE).read_text(encoding="utf-8")
        sha, _, stamp = text.strip().partition("|")
        elapsed = now - float(stamp)
    except OSError, ValueError:
        return False
    return sha == read_version(source) and 0 <= elapsed < min_interval_seconds()


def blocked_versions(source: Path) -> list[str]:
    """Commits recusados pelo monitor do Windows depois de uma queda repetida, do mais antigo ao
    mais novo."""
    try:
        runtime_file = base_of(source) / "runtime" / BLOCKED_VERSIONS_FILE
        path = runtime_file if runtime_file.exists() else base_of(source) / BLOCKED_VERSIONS_FILE
        entries = path.read_text(encoding="utf-8").splitlines()
        return [line.strip() for line in entries if _SHA.fullmatch(line.strip())]
    except OSError:
        return []
