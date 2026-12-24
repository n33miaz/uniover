r"""Auto-atualização do agente instalado em `%LOCALAPPDATA%\UniOver\app`.

O fluxo é: consultar o ramo de produção e seu commit atual no GitHub, comparar com o gravado em
`app\.version` e, se mudou, baixar **o zip daquele commit** (e não o da branch, que poderia
andar entre uma chamada e outra), montar a pasta nova ao lado, validá-la e trocar por renomeação,
guardando a anterior para o wrapper do Windows voltar atrás.

Qualquer falha (sem rede, GitHub limitando, zip estranho, pasta travada) deixa a instalação
como estava e é só um aviso: quem chama segue para rodar o agente que já existe.

Por que trocar por renomeação: no Windows não se apaga nem se sobrescreve uma pasta em uso, mas
renomeá-la e pôr outra no lugar vale, desde que ninguém tenha a pasta aberta. O instalador, por
isso, deixa o ambiente virtual **fora** dela (`UV_PROJECT_ENVIRONMENT`) e roda o `uv` com
`--project` (sem mudar o diretório corrente): o próprio processo que atualiza não a trava.
"""

import base64
import contextlib
import functools
import hashlib
import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
import time
import tomllib
import zipfile
from collections.abc import Callable
from dataclasses import asdict, dataclass, replace
from pathlib import Path, PurePosixPath
from typing import Any
from urllib.parse import urlsplit

import httpx
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from uniover_agent.adapters import current_pointer
from uniover_agent.adapters.current_pointer import base_of
from uniover_agent.adapters.process import run_hidden
from uniover_agent.adapters.update_basics import (
    CHANNELS,
    DEFAULT_CHANNEL,
    DRILL_ENV,
    SAME_FILES_FILE,
    VERSION_FILE,
    SameFiles,
    UpdateResult,
    current_version,
    read_same_files,
    read_version,
)

_log = logging.getLogger(__name__)

REPOSITORY = "n33miaz/uniover"
# `CHANNELS`, `DEFAULT_CHANNEL`, `DRILL_ENV`, `VERSION_FILE`, `read_version` e `UpdateResult` moram
# em `update_basics` (sem httpx nem cryptography): quem não atualiza nada importa de lá.
PRODUCTION_ALIASES = ("main", "develop")


def _production_ref() -> str:
    path = Path(__file__).resolve().parents[3] / "tools" / "update-channel.json"
    try:
        ref = json.loads(path.read_text(encoding="utf-8"))["production_ref"]
        if isinstance(ref, str) and ref in CHANNELS:
            return ref
    except OSError, ValueError, KeyError, TypeError:
        pass
    return "develop"


PRODUCTION_REF = _production_ref()
PRODUCTION_REF_URL = (
    f"https://raw.githubusercontent.com/{REPOSITORY}/main/apps/agent/tools/update-channel.json"
)
COMMIT_URL = f"https://api.github.com/repos/{REPOSITORY}/commits/{{channel}}"
TREE_URL = f"https://api.github.com/repos/{REPOSITORY}/git/trees/{{sha}}"
ARCHIVE_URL = f"https://github.com/{REPOSITORY}/archive/{{sha}}.zip"
MANIFEST_NAME = "uniover-agent-manifest.json"
MANIFEST_URL = f"https://github.com/{REPOSITORY}/releases/latest/download/{MANIFEST_NAME}"
# Chaves públicas Ed25519 em que o agente confia para o manifesto do Release (lista, para haver
# rotação com sobreposição). A exigência de assinatura depende desta lista, e não do que o Release
# traz: enquanto ela estiver vazia (a assinatura ainda não foi ativada) vale o caminho sem
# manifesto, com a árvore do commit conferida; a partir da versão que embutir uma chave real, o
# manifesto válido é obrigatório e a falta dele recusa a instalação. Ver `adr/0018`.
MANIFEST_PUBLIC_KEYS: tuple[str, ...] = ()
# Ensaio de atualização: ver `DRILL_ENV` em `update_basics`.
DRILL_SOURCE_ENV = "UNIOVER_UPDATE_SOURCE_URL"
_DRILL_HOSTS = frozenset({"127.0.0.1", "localhost"})
BLOCKED_VERSIONS_FILE = ".blocked-versions"
# Beside it, and only for this module: the digest of the installed files of each blocked commit.
BLOCKED_FILES_FILE = ".blocked-files.json"
AGENT_PREFIX = ("apps", "agent")
# The only file from outside `AGENT_PREFIX` that `extract_agent` installs.
APP_ICON = "apps/web/public/icons/icon-192.png"
# Tipo de arquivo nos bits altos do `external_attr` do zip (modo Unix).
_FILE_TYPE_MASK = 0o170000
_SYMLINK = 0o120000
_SHA = re.compile(r"[0-9a-f]{40}")
_DIGEST = re.compile(r"[0-9a-f]{64}")
_TIMEOUT = httpx.Timeout(connect=15.0, read=60.0, write=15.0, pool=15.0)
# O repositório inteiro compactado tem poucos MB; este teto só barra resposta absurda.
_MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024
_MAX_EXTRACTED_BYTES = 500 * 1024 * 1024
# O tempo de cada leitura é limitado por `_TIMEOUT`, mas um servidor que pinga um byte a cada 59 s
# nunca estoura nenhuma: o download inteiro tem um prazo só.
DOWNLOAD_DEADLINE_SECONDS = 300.0
# Abaixo disto de espaço livre a atualização nem começa: o pacote, a pasta nova e o ambiente
# descartável dela somam centenas de MB, e uma atualização que enche o disco no meio piora o que
# já estava ruim.
MIN_FREE_BYTES = 600 * 1024 * 1024
# Uma versão que o supervisor devolveu por falta de espaço só deixa de estar adiada quando o disco
# volta com folga (o limiar do aviso de pouco espaço do agente): expirar exatamente em
# `MIN_FREE_BYTES` repetiria o ciclo de instalar, não caber e voltar, e cada volta custa o agente
# fora do ar.
DISK_RESUME_BYTES = 2 * 1024 * 1024 * 1024
# A TV conta como em uso se alguém a usou há menos disto (a marca `runtime\tv-last-use`, ver
# `tv_in_use`), e a atualização espera até este teto antes de ir assim mesmo.
# A atualização é aplicada logo; a espera só existe porque a troca por reinício derruba o agente
# por uns 5 a 15 s (com a TV ou o PC em uso, espera ficar 60 s parado, no máximo 10 min).
TV_IDLE_SECONDS = 60.0
TV_MAX_DEFER_SECONDS = 600.0
TV_LAST_USE_FILE = "tv-last-use"
# A mesma marca para o controle do PC (ver `pc_in_use`): a atualização espera por qualquer uma.
PC_LAST_USE_FILE = "pc-last-use"
TV_WAIT_FILE = ".update-waiting-for-tv"
TV_AGAIN_FLAG = "again"
# Limites de cada passo (usados por quem os executa e somados em `WORST_CASE_SECONDS`).
FETCH_TIMEOUT_SECONDS = (
    120.0  # a consulta do commit mais recente (várias leituras, cada uma com prazo)
)
EXTRACT_SECONDS = 120.0  # extrair e conferir o pacote, com o disco no limite
SYNC_TIMEOUT_SECONDS = 600
SYNC_ATTEMPTS = 2
SYNC_PAUSE_SECONDS = 3.0
CHECK_TIMEOUT_SECONDS = 120
# Conferência da árvore do commit no GitHub (ver `fetch_git_tree`): o prazo das novas tentativas
# mais uma consulta que comece dentro dele (conexão e leitura de `_TIMEOUT`).
TREE_RETRY_BUDGET_SECONDS = 60.0
TREE_CHECK_SECONDS = TREE_RETRY_BUDGET_SECONDS + 75.0
# The comparison with the installed and the blocked versions gives up sooner.
SAME_FILES_BUDGET_SECONDS = 20.0
SAME_FILES_SECONDS = SAME_FILES_BUDGET_SECONDS + 75.0
# O pior caso de uma atualização que ainda anda: tudo isto, em série. O teto de quem a executa por
# fora (o supervisor, em `run-agent.ps1`) tem de passar disto, senão mata uma atualização lenta
# mas legítima, e a próxima tentativa recomeça do zero. A soma vale também por dentro: a consulta
# e a extração não têm prazo próprio, então `self_update` confere o orçamento inteiro entre os
# passos e desiste (antes de trocar as pastas) se ele acabou, em vez de deixar o supervisor matar
# no meio.
WORST_CASE_SECONDS = (
    FETCH_TIMEOUT_SECONDS
    + DOWNLOAD_DEADLINE_SECONDS
    + EXTRACT_SECONDS
    + SAME_FILES_SECONDS
    + TREE_CHECK_SECONDS
    + SYNC_ATTEMPTS * SYNC_TIMEOUT_SECONDS
    + (SYNC_ATTEMPTS - 1) * SYNC_PAUSE_SECONDS
    + CHECK_TIMEOUT_SECONDS
)


class SelfUpdateError(Exception):
    """A atualização não pôde ser concluída; a instalação atual ficou intacta."""


class UpdateRejected(SelfUpdateError):  # noqa: N818 - nome do domínio: o pacote foi recusado
    """O pacote baixado não passou na conferência de integridade: não é para ser instalado."""


def drill_origin() -> str | None:
    """Origem local do ensaio de atualização, ou `None` fora do modo ensaio (o normal).

    No modo ensaio a origem precisa ser `http://` de `127.0.0.1`/`localhost` com porta: qualquer
    outra coisa é recusada em vez de cair no GitHub, para o ensaio nunca baixar código de fora."""
    if os.environ.get(DRILL_ENV) != "1":
        return None
    value = os.environ.get(DRILL_SOURCE_ENV, "").strip().rstrip("/")
    try:
        parts = urlsplit(value)
        valid = parts.scheme == "http" and parts.hostname in _DRILL_HOSTS and parts.port is not None
    except ValueError:
        valid = False
    if not valid or parts.path:
        raise SelfUpdateError("modo ensaio sem origem local válida (http://127.0.0.1:porta)")
    return value


def active_production_ref() -> str:
    """Lê o canal publicado na main; usa a cópia instalada se a consulta falhar."""
    if drill_origin() is not None:
        return PRODUCTION_REF
    try:
        response = httpx.get(
            PRODUCTION_REF_URL,
            headers={"Accept": "application/json", "User-Agent": "uniover-agent"},
            timeout=_TIMEOUT,
        )
        response.raise_for_status()
        ref = response.json()["production_ref"]
        if isinstance(ref, str) and ref in CHANNELS:
            return ref
    except httpx.HTTPError, ValueError, KeyError, TypeError:
        pass
    return PRODUCTION_REF


def commit_url(channel: str = DEFAULT_CHANNEL, *, production_ref: str = PRODUCTION_REF) -> str:
    origin = drill_origin()
    branch = production_ref if channel in PRODUCTION_ALIASES else channel
    return COMMIT_URL.format(channel=branch) if origin is None else f"{origin}/commit"


def tree_url(sha: str, *, recursive: bool = True) -> str:
    origin = drill_origin()
    if origin is not None:
        return f"{origin}/tree/{sha}"
    return TREE_URL.format(sha=sha) + ("?recursive=1" if recursive else "")


def archive_url(sha: str) -> str:
    origin = drill_origin()
    return ARCHIVE_URL.format(sha=sha) if origin is None else f"{origin}/archive/{sha}.zip"


_inactive_logged = False


def signature_required() -> bool:
    """O agente exige manifesto assinado quando há alguma chave pública embutida."""
    return bool(MANIFEST_PUBLIC_KEYS)


def _note_signature_inactive() -> None:
    """Registra, uma vez por processo, que a assinatura ainda não vale (sem chave embutida)."""
    global _inactive_logged  # noqa: PLW0603 - aviso único do processo
    if not _inactive_logged:
        _inactive_logged = True
        _log.info("assinatura do manifesto ainda não ativa: nenhuma chave pública embutida")


def manifest_url() -> str:
    """URL do manifesto do último Release, ou a origem local do ensaio."""
    origin = drill_origin()
    return MANIFEST_URL if origin is None else f"{origin}/manifest"


@dataclass(frozen=True, slots=True)
class SignedManifest:
    """Metadados autenticados que prendem um Release ao arquivo que o agente instala."""

    version: str
    commit: str
    archive_sha256: str
    archive_url: str
    # Número crescente (segundos Unix da assinatura): o agente persiste o maior aceito e recusa
    # manifesto de outro commit com número menor ou igual, o que barra o rebaixamento para um
    # Release antigo, ainda criptograficamente válido.
    sequence: int = 0
    # Segundos Unix até quando se espera um Release mais novo. Passar da data só gera aviso.
    expires: int = 0


_MANIFEST_FIELDS = frozenset(
    {
        "format",
        "version",
        "commit",
        "archiveSha256",
        "archiveUrl",
        "sequence",
        "expires",
        "signature",
    }
)
_RELEASE_VERSION = re.compile(r"(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})")
_SHA256 = re.compile(r"[0-9a-f]{64}")


def _manifest_message(fields: dict[str, Any]) -> bytes:
    """Representação canônica pequena e igual no publicador e no agente."""
    return json.dumps(fields, ensure_ascii=True, separators=(",", ":"), sort_keys=True).encode(
        "ascii"
    )


def version_key(version: str) -> tuple[int, ...] | None:
    """A versão `X.Y.Z` em números, para comparar; `None` se não for desse formato."""
    match = _RELEASE_VERSION.fullmatch(version)
    return tuple(int(part) for part in match.groups()) if match else None


def _positive_integer(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def _signed_by_known_key(signature: object, message: bytes) -> bool:
    """Alguma das chaves embutidas assinou exatamente esta mensagem?"""
    if not isinstance(signature, str):
        return False
    for encoded_key in MANIFEST_PUBLIC_KEYS:
        try:
            public_key = Ed25519PublicKey.from_public_bytes(
                base64.b64decode(encoded_key, validate=True)
            )
            public_key.verify(base64.b64decode(signature, validate=True), message)
        except ValueError, InvalidSignature:
            continue
        return True
    return False


def read_manifest(data: bytes, expected_sha: str | None = None) -> SignedManifest:
    """Lê e autentica o manifesto antes de baixar ou preparar uma candidata.

    A chave vem somente do programa instalado. O manifesto não pode acrescentar uma chave própria,
    pois isso trocaria a raiz de confiança junto com o conteúdo que ela deveria proteger. A
    assinatura é conferida antes de qualquer campo ser usado. Com `expected_sha`, o manifesto
    precisa ser daquele commit; sem ele, o commit é o que o manifesto indica.
    """
    try:
        document = json.loads(data.decode("utf-8"))
    except (ValueError, RecursionError) as exc:
        raise UpdateRejected("o manifesto assinado não é um JSON válido") from exc
    if not isinstance(document, dict):
        raise UpdateRejected("o manifesto assinado não é um objeto")
    if set(document) != _MANIFEST_FIELDS:
        raise UpdateRejected("o manifesto assinado tem campos inesperados")
    signature = document.pop("signature")
    if not _signed_by_known_key(signature, _manifest_message(document)):
        raise UpdateRejected("a assinatura do manifesto não confere")
    version = document["version"]
    commit = document["commit"]
    archive_hash = document["archiveSha256"]
    archive = document["archiveUrl"]
    sequence = document["sequence"]
    expires = document["expires"]
    if (
        document["format"] != 1
        or not _positive_integer(sequence)
        or not _positive_integer(expires)
        or not isinstance(version, str)
        or version_key(version) is None
        or not isinstance(commit, str)
        or not isinstance(archive_hash, str)
        or not isinstance(archive, str)
    ):
        raise UpdateRejected("o manifesto assinado tem formato inválido")
    if not _SHA.fullmatch(commit) or (expected_sha is not None and commit != expected_sha):
        raise UpdateRejected("o manifesto assinado não é do commit esperado")
    if not _SHA256.fullmatch(archive_hash):
        raise UpdateRejected("o manifesto assinado não tem hash válido")
    if archive != archive_url(commit):
        raise UpdateRejected("o manifesto assinado aponta para um pacote inesperado")
    return SignedManifest(version, commit, archive_hash, archive, sequence, expires)


def installed_version(source: Path) -> tuple[int, ...] | None:
    """A versão do `pyproject.toml` instalado, que a publicação mantém igual ao `VERSION`."""
    try:
        with (source / "pyproject.toml").open("rb") as handle:
            version = tomllib.load(handle)["project"]["version"]
    except OSError, ValueError, KeyError, TypeError:
        return None
    return version_key(version) if isinstance(version, str) else None


def is_newer_release(source: Path, manifest: SignedManifest) -> bool:
    """O Release assinado tem versão maior que a instalada?

    O PC pode estar num commit posterior ao último Release, e nesse caso espera o próximo. Sem uma
    versão instalada legível não há o que preservar: vale o Release assinado."""
    installed = installed_version(source)
    offered = version_key(manifest.version)
    return installed is None or (offered is not None and offered > installed)


MANIFEST_SEQUENCE_FILE = "manifest-sequence.txt"
EXPIRED_NOTICE = "o manifesto do último Release passou da validade"


def _sequence_path(source: Path) -> Path:
    return base_of(source) / "runtime" / MANIFEST_SEQUENCE_FILE


def accepted_sequence(source: Path) -> tuple[int, str] | None:
    """O maior manifesto já aceito neste PC (`sequência|commit`), ou `None` se não há nenhum."""
    try:
        number, commit = _sequence_path(source).read_text(encoding="ascii").strip().split("|", 1)
        return int(number), commit
    except OSError, ValueError:
        return None


def check_manifest_sequence(source: Path, manifest: SignedManifest) -> None:
    """Recusa manifesto que rebaixa: número menor, ou igual com outro commit, que o maior aceito.

    O mesmo commit com o mesmo número passa: é a nova tentativa de uma atualização que falhou.
    """
    known = accepted_sequence(source)
    if known is None:
        return
    number, commit = known
    if manifest.sequence < number or (manifest.sequence == number and manifest.commit != commit):
        raise UpdateRejected(
            "o manifesto assinado é mais antigo que o já aceito neste PC (rebaixamento recusado)"
        )


def record_manifest_sequence(source: Path, manifest: SignedManifest) -> None:
    """Guarda o manifesto como o maior aceito (só cresce; não grava se for o mesmo ou menor)."""
    known = accepted_sequence(source)
    if known is not None and known[0] >= manifest.sequence:
        return
    path = _sequence_path(source)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"{manifest.sequence}|{manifest.commit}", encoding="ascii")


def fetch_manifest() -> bytes:
    """Baixa o manifesto publicado; a assinatura é conferida antes de qualquer preparo."""
    try:
        response = httpx.get(
            manifest_url(),
            headers={"Accept": "application/json", "User-Agent": "uniover-agent"},
            timeout=_TIMEOUT,
        )
        response.raise_for_status()
    except httpx.HTTPError as exc:
        raise SelfUpdateError(
            f"não consegui obter o manifesto assinado ({type(exc).__name__})"
        ) from None
    return response.content


def latest_commit(channel: str = DEFAULT_CHANNEL) -> str:
    """Commit atual do ramo do canal (40 hexadecimais)."""
    ref = active_production_ref() if channel in PRODUCTION_ALIASES else PRODUCTION_REF
    url = commit_url(channel, production_ref=ref)
    try:
        response = httpx.get(
            url,
            headers={"Accept": "application/vnd.github+json", "User-Agent": "uniover-agent"},
            timeout=_TIMEOUT,
        )
        response.raise_for_status()
        sha = response.json().get("sha")
    except (httpx.HTTPError, ValueError, AttributeError) as exc:
        raise SelfUpdateError(f"não consegui consultar o GitHub ({type(exc).__name__})") from None
    if not isinstance(sha, str) or not _SHA.fullmatch(sha):
        raise SelfUpdateError("resposta do GitHub fora do esperado")
    return sha


def disk_free_bytes(folder: Path) -> int | None:
    """Espaço livre no disco de `folder`; `None` se não deu para saber (não bloqueia)."""
    try:
        return shutil.disk_usage(folder).free
    except OSError:
        return None


def download_archive(
    sha: str,
    destination: Path,
    *,
    deadline: float = DOWNLOAD_DEADLINE_SECONDS,
    monotonic: Callable[[], float] = time.monotonic,
) -> None:
    """Baixa o zip do commit para `destination` (arquivo), no máximo em `deadline` segundos."""
    total = 0
    url = archive_url(sha)
    give_up_at = monotonic() + deadline
    try:
        with (
            httpx.stream(
                "GET",
                url,
                headers={"User-Agent": "uniover-agent"},
                follow_redirects=True,
                timeout=_TIMEOUT,
            ) as response,
            destination.open("wb") as handle,
        ):
            response.raise_for_status()
            for chunk in response.iter_bytes():
                total += len(chunk)
                if total > _MAX_DOWNLOAD_BYTES:
                    raise SelfUpdateError("o pacote baixado é grande demais")
                if monotonic() > give_up_at:
                    raise SelfUpdateError(f"o download passou de {deadline:.0f} s")
                handle.write(chunk)
    except httpx.HTTPError as exc:
        raise SelfUpdateError(f"não consegui baixar o pacote ({type(exc).__name__})") from None


def update_in_trial(source: Path) -> bool:
    """A versão instalada ainda está em prova (o supervisor não a confirmou)?

    Enquanto está, a pasta `app.previous` é a última versão que se provou boa: atualizar de novo a
    trocaria por uma versão que ainda ninguém viu funcionar. O arquivo é do supervisor do Windows.
    """
    try:
        text = (base_of(source) / "runtime" / "update-trial.txt").read_text(encoding="ascii")
    except OSError, ValueError:
        return False
    version = read_version(source)
    return version is not None and text.strip().split("|", 1)[0] == version


def trial_marker(source: Path) -> Path:
    return base_of(source) / "runtime" / "update-trial.txt"


def write_trial_marker(source: Path, sha: str) -> None:
    """Grava a prova da versão `sha` (`sha|quedas`), no formato que o supervisor lê.

    Vai ANTES da troca das pastas: uma versão nova nunca fica no ar sem a prova (e sem a volta atrás
    que vem com ela). Se não der para gravar (disco cheio), a troca nem acontece."""
    marker = trial_marker(source)
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.write_text(f"{sha}|0", encoding="ascii")


def verify_archive(archive: Path, sha: str) -> None:
    """O zip está inteiro (CRC de cada arquivo) e é mesmo do commit pedido.

    O GitHub grava o commit no comentário do zip: um pacote de outro commit, ou de outro lugar, não
    passa. É a conferência que não depende de a rede ser confiável.
    """
    try:
        with zipfile.ZipFile(archive) as bundle:
            damaged = bundle.testzip()
            comment = bundle.comment.decode("ascii", errors="replace").strip()
    except zipfile.BadZipFile, OSError:
        raise UpdateRejected("o pacote baixado não é um zip válido") from None
    if damaged is not None:
        raise UpdateRejected("o pacote baixado está corrompido")
    if comment != sha:
        raise UpdateRejected("o pacote baixado não é do commit esperado")


def verify_manifest_archive(manifest: SignedManifest, archive: Path) -> None:
    """Confere o arquivo baixado contra o hash que a assinatura autenticou."""
    try:
        with archive.open("rb") as handle:
            digest = hashlib.file_digest(handle, "sha256").hexdigest()
    except OSError as exc:
        raise SelfUpdateError(f"não consegui ler o pacote baixado ({type(exc).__name__})") from None
    if digest != manifest.archive_sha256:
        raise UpdateRejected("o pacote baixado não confere com o manifesto assinado")


def _git_blob_sha1(data: bytes) -> str:
    return hashlib.sha1(b"blob %d\0" % len(data) + data, usedforsecurity=False).hexdigest()


def agent_blob_hashes(archive: Path) -> dict[str, tuple[str, str]]:
    """Arquivo de `apps/agent` -> (hash do git dos bytes do zip, o mesmo com fins de linha LF).

    O zip de `git archive` converte fins de linha conforme o `.gitattributes` (os `.ps1` saem em
    CRLF); o hash no repositório é o do texto normalizado em LF. Aceita-se qualquer um dos dois.
    """
    found: dict[str, tuple[str, str]] = {}
    with zipfile.ZipFile(archive) as bundle:
        for info in bundle.infolist():
            parts = PurePosixPath(info.filename).parts
            is_agent_file = len(parts) >= len(AGENT_PREFIX) + 2 and parts[1:3] == AGENT_PREFIX
            if not is_agent_file or info.is_dir():
                continue
            if (info.external_attr >> 16) & _FILE_TYPE_MASK == _SYMLINK:
                continue
            data = bundle.read(info)
            found["/".join(parts[3:])] = (
                _git_blob_sha1(data),
                _git_blob_sha1(data.replace(b"\r\n", b"\n")),
            )
    return found


# Conferência da árvore no GitHub: o limite da API pública sem autenticação é de 60 consultas por
# hora por IP, e uma queda de rede passageira não deve deixar o PC numa versão velha até a próxima
# volta. Só erro transitório tem nova tentativa; as esperas vêm de `Retry-After`/`X-RateLimit-Reset`
# quando o GitHub as manda (nunca abaixo do recuo) e o conjunto todo cabe em um prazo.
TREE_BACKOFF_SECONDS = (2.0, 8.0)
# Teto de consultas de uma conferência (o caminho de árvore truncada abre uma por diretório).
_TREE_MAX_REQUESTS = 40
_AGENT_DIR = "/".join(AGENT_PREFIX) + "/"


def _rate_limited(response: httpx.Response) -> bool:
    """403/429 que é o limite de consultas (e não uma recusa de permissão)."""
    if response.status_code == httpx.codes.TOO_MANY_REQUESTS:
        return True
    if response.status_code != httpx.codes.FORBIDDEN:
        return False
    if response.headers.get("x-ratelimit-remaining") == "0" or "retry-after" in response.headers:
        return True
    return "rate limit" in response.text.lower()


def _server_wait(response: httpx.Response, wall: Callable[[], float]) -> float:
    """Quanto o GitHub pediu para esperar (0 se não pediu)."""
    retry_after = response.headers.get("retry-after", "")
    if retry_after.isdigit():
        return float(retry_after)
    reset = response.headers.get("x-ratelimit-reset", "")
    if response.headers.get("x-ratelimit-remaining") == "0" and reset.isdigit():
        return max(0.0, float(reset) - wall())
    return 0.0


@dataclass
class _Transient:
    """Falha que vale outra tentativa: o motivo (sem URL nem endereço) e a espera pedida."""

    reason: str
    wait: float = 0.0


@dataclass
class _TreeClient:
    """Consultas da árvore ao GitHub, com nova tentativa só nos erros transitórios."""

    sleep: Callable[[float], None]
    monotonic: Callable[[], float]
    wall: Callable[[], float]
    started: float = 0.0
    requests: int = 0
    budget: float = TREE_RETRY_BUDGET_SECONDS

    def get_json(self, url: str) -> dict[str, Any] | None:
        """O JSON da resposta, ou `None` quando não dá para obter (a recusa é de quem chama)."""
        if self.requests == 0:
            self.started = self.monotonic()
        elif self.monotonic() - self.started >= self.budget:
            _log.warning(
                "conferência da árvore: o prazo de %.0f s acabou, desisto",
                self.budget,
            )
            return None
        self.requests += 1
        if self.requests > _TREE_MAX_REQUESTS:
            _log.warning("conferência da árvore: consultas demais, desisto")
            return None
        attempts = len(TREE_BACKOFF_SECONDS) + 1
        for attempt in range(1, attempts + 1):
            outcome = self._attempt(url)
            if not isinstance(outcome, _Transient):
                if outcome is not None and attempt > 1:
                    _log.info("conferência da árvore: tentativa %d/%d deu certo", attempt, attempts)
                return outcome
            if attempt == attempts:
                _log.warning(
                    "conferência da árvore: tentativa %d/%d falhou (%s)",
                    attempt,
                    attempts,
                    outcome.reason,
                )
                return None
            pause = max(TREE_BACKOFF_SECONDS[attempt - 1], outcome.wait)
            if self.monotonic() - self.started + pause > self.budget:
                _log.warning(
                    "conferência da árvore: tentativa %d/%d falhou (%s); a espera de %.0f s "
                    "passa do prazo, desisto",
                    attempt,
                    attempts,
                    outcome.reason,
                    pause,
                )
                return None
            _log.warning(
                "conferência da árvore: tentativa %d/%d falhou (%s); nova tentativa em %.0f s",
                attempt,
                attempts,
                outcome.reason,
                pause,
            )
            self.sleep(pause)
        return None

    def _attempt(self, url: str) -> dict[str, Any] | _Transient | None:
        """Uma consulta: o JSON, `_Transient` (vale tentar de novo) ou `None` (definitivo)."""
        try:
            response = httpx.get(
                url,
                headers={"Accept": "application/vnd.github+json", "User-Agent": "uniover-agent"},
                timeout=_TIMEOUT,
            )
        except httpx.TransportError as exc:
            return _Transient(f"rede, {type(exc).__name__}")
        except httpx.HTTPError:
            return None
        return self._classify(response)

    def _classify(self, response: httpx.Response) -> dict[str, Any] | _Transient | None:
        status = response.status_code
        if status >= httpx.codes.INTERNAL_SERVER_ERROR:
            return _Transient(f"HTTP {status}")
        if _rate_limited(response):
            return _Transient(
                f"limite de consultas, HTTP {status}", _server_wait(response, self.wall)
            )
        if not response.is_success:
            _log.warning(
                "conferência da árvore: o GitHub respondeu HTTP %d, sem nova tentativa", status
            )
            return None
        try:
            data = response.json()
        except ValueError:
            return None
        return data if isinstance(data, dict) else None


def _tree_entries(data: dict[str, Any], base: str) -> list[dict[str, Any]] | None:
    """Itens da resposta com o caminho completo (`base` + caminho), ou `None` se malformada."""
    tree = data.get("tree")
    if not isinstance(tree, list):
        return None
    entries: list[dict[str, Any]] = []
    for entry in tree:
        if not isinstance(entry, dict):
            return None
        path = entry.get("path")
        if isinstance(path, str):
            entries.append({**entry, "path": base + path})
    return entries


def _collect_agent_blobs(entries: list[dict[str, Any]], files: dict[str, str]) -> bool:
    """Acrescenta a `files` os blobs de `apps/agent`; `False` se algum item for inválido."""
    for entry in entries:
        path, kind, blob = entry["path"], entry.get("type"), entry.get("sha")
        if not path.startswith(_AGENT_DIR) or kind != "blob" or entry.get("mode") == "120000":
            continue
        if not isinstance(blob, str):
            return False
        files[path.removeprefix(_AGENT_DIR)] = blob
    return True


def _walk_truncated(client: _TreeClient, sha: str, base: str, files: dict[str, str]) -> bool:
    """Árvore truncada pela API: desce diretório a diretório, só pelo caminho do agente."""
    data = client.get_json(tree_url(sha, recursive=False))
    entries = _tree_entries(data, base) if data is not None else None
    if data is None or entries is None or data.get("truncated"):
        return False
    if not _collect_agent_blobs(entries, files):
        return False
    for entry in entries:
        if entry.get("type") != "tree":
            continue
        directory = entry["path"] + "/"
        if not (_AGENT_DIR.startswith(directory) or directory.startswith(_AGENT_DIR)):
            continue
        sub = entry.get("sha")
        if not isinstance(sub, str) or not _SHA.fullmatch(sub):
            return False
        # Só o que está dentro do agente tem chance de caber numa consulta recursiva; os
        # ancestrais (`apps`) carregam o resto do repositório e se leem por diretório.
        inside = directory.startswith(_AGENT_DIR)
        walked = (
            _fetch_subtree(client, sub, directory, files)
            if inside
            else _walk_truncated(client, sub, directory, files)
        )
        if not walked:
            return False
    return True


def _fetch_subtree(client: _TreeClient, sha: str, base: str, files: dict[str, str]) -> bool:
    data = client.get_json(tree_url(sha))
    if data is None:
        return False
    if data.get("truncated"):
        return _walk_truncated(client, sha, base, files)
    entries = _tree_entries(data, base)
    return entries is not None and _collect_agent_blobs(entries, files)


def fetch_git_tree(
    sha: str,
    *,
    sleep: Callable[[float], None] = time.sleep,
    monotonic: Callable[[], float] = time.monotonic,
    wall: Callable[[], float] = time.time,
) -> dict[str, str] | None:
    """Os arquivos de `apps/agent` do commit segundo o GitHub (caminho -> hash do git).

    Erro transitório (rede, 5xx, limite de consultas) tem até três tentativas com recuo; 404,
    resposta malformada e árvore que não bate não têm. Árvore truncada pela API é lida por
    diretório, só no caminho do agente. `None` quando mesmo assim não dá para conferir: quem chama
    transforma isso em recusa (fail-closed), sem preparar o pacote só com o zip.
    """
    client = _TreeClient(sleep=sleep, monotonic=monotonic, wall=wall)
    data = client.get_json(tree_url(sha))
    if data is None:
        return None
    files: dict[str, str] = {}
    if data.get("truncated"):
        if not _SHA.fullmatch(sha) or not _walk_truncated(client, sha, "", files):
            return None
    else:
        entries = _tree_entries(data, "")
        if entries is None or not _collect_agent_blobs(entries, files):
            return None
    return files or None


def install_files_digest(sha: str, client: _TreeClient) -> str | None:
    """One hash for every file the installation takes from the commit; `None` in any doubt."""
    data = client.get_json(tree_url(sha))
    if data is None or data.get("truncated") is not False:
        return None
    entries = _tree_entries(data, "")
    files: dict[str, str] = {}
    if entries is None or not _collect_agent_blobs(entries, files) or not files:
        return None
    icon = next((entry.get("sha") for entry in entries if entry["path"] == APP_ICON), None)
    if not isinstance(icon, str):
        return None
    listing = json.dumps([icon, sorted(files.items())])
    return hashlib.sha256(listing.encode()).hexdigest()


def files_reader() -> Callable[[str], str | None]:
    """Digest of the installed files of a commit, asked once; every read shares one deadline."""
    client = _TreeClient(time.sleep, time.monotonic, time.time, budget=SAME_FILES_BUDGET_SECONDS)
    return functools.cache(lambda sha: install_files_digest(sha, client))


def write_same_files(source: Path, record: SameFiles) -> None:
    current_pointer.replace_text(source / SAME_FILES_FILE, json.dumps(asdict(record)))


def keeps_installed_files(source: Path, sha: str, files_of: Callable[[str], str | None]) -> bool:
    """Does `sha` install the very files already in use? If so, records it as the current commit.

    Nothing is downloaded or installed here: the integrity checks belong to the package, and there
    is none. Any failure answers no, and the update goes on as for any new version."""
    installed = read_version(source)
    if installed is None or not _SHA.fullmatch(installed) or not _SHA.fullmatch(sha):
        return False
    known = read_same_files(source)
    files = known.files if known is not None else files_of(installed)
    if files is None or files_of(sha) != files:
        return False
    try:
        write_same_files(source, SameFiles(installed, sha, files))
    except OSError:
        _log.warning("não consegui registrar o commit %s como atual", sha[:12])
        return False
    _log.info("o commit %s não muda os arquivos do agente; nada a instalar", sha[:12])
    return True


def read_blocked_files(source: Path) -> dict[str, str]:
    """The digests already read (commit -> digest); a broken record counts as an empty one."""
    path = base_of(source) / "runtime" / BLOCKED_FILES_FILE
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except OSError, ValueError:
        return {}
    if not isinstance(data, dict):
        return {}
    return {
        sha: files
        for sha, files in data.items()
        if _SHA.fullmatch(sha) and isinstance(files, str) and _DIGEST.fullmatch(files)
    }


def carries_blocked_files(source: Path, sha: str, files_of: Callable[[str], str | None]) -> bool:
    """Does `sha` install the very files of a blocked commit? Any doubt answers no.

    The digests of the blocked commits are kept for the next checks."""
    blocked = blocked_versions(source)
    files = files_of(sha) if blocked else None
    if files is None:
        return False
    known = read_blocked_files(source)
    digests = {commit: known[commit] for commit in blocked if commit in known}
    # Newest first: if the deadline ends, the older ones wait for the next check.
    for commit in reversed(blocked):
        if files in digests.values():
            break
        digest = digests.get(commit) or files_of(commit)
        if digest is not None:
            digests[commit] = digest
    if digests != known:
        try:
            current_pointer.replace_text(
                base_of(source) / "runtime" / BLOCKED_FILES_FILE, json.dumps(digests)
            )
        except OSError:
            _log.warning("não consegui guardar os arquivos das versões bloqueadas")
    if files not in digests.values():
        return False
    _log.info("o commit %s traz os mesmos arquivos de uma versão bloqueada", sha[:12])
    return True


class TreeUnavailable(UpdateRejected):
    """A árvore do commit não foi obtida (rede, limite de consultas): não há divergência provada."""


def verify_tree(
    archive: Path, sha: str, fetch: Callable[[str], dict[str, str] | None] | None = None
) -> bool:
    """Confere cada arquivo do pacote contra a árvore do commit no GitHub.

    Árvore indisponível levanta `TreeUnavailable` e divergência levanta `UpdateRejected`. Sem
    assinatura ativa ambas recusam o pacote; com ela, o manifesto é a raiz de confiança e só a
    divergência recusa (ver `self_update`).
    """
    # Resolvido na chamada (e não no padrão do parâmetro): quem troca `fetch_git_tree` vale.
    expected = (fetch or fetch_git_tree)(sha)
    if expected is None:
        raise TreeUnavailable("não consegui conferir a árvore do pacote")
    try:
        actual = agent_blob_hashes(archive)
    except zipfile.BadZipFile, OSError:
        raise UpdateRejected("o pacote baixado não é um zip válido") from None
    if set(actual) != set(expected):
        raise UpdateRejected("os arquivos do pacote não são os do commit")
    for path, blob in expected.items():
        if blob not in actual[path]:
            raise UpdateRejected("um arquivo do pacote difere do commit")
    return True


def extract_agent(archive: Path, destination: Path) -> None:
    """Extrai `apps/agent` e o ícone público para `destination`.

    Cada caminho é conferido para ficar dentro do destino (zip malicioso com `..` ou caminho
    absoluto não escreve fora) e o que não é arquivo comum é ignorado.
    """
    root = destination.resolve()
    extracted = 0
    try:
        with zipfile.ZipFile(archive) as bundle:
            for info in bundle.infolist():
                parts = PurePosixPath(info.filename).parts
                agent_file = len(parts) >= len(AGENT_PREFIX) + 2 and parts[1:3] == AGENT_PREFIX
                app_icon = parts[1:] == PurePosixPath(APP_ICON).parts
                if not agent_file and not app_icon:
                    continue
                if info.is_dir() or (info.external_attr >> 16) & _FILE_TYPE_MASK == _SYMLINK:
                    continue
                relative = parts[3:] if agent_file else ("assets", "uniover.png")
                target = (root.joinpath(*relative)).resolve()
                if not target.is_relative_to(root):
                    raise SelfUpdateError("o pacote baixado tem um caminho inválido")
                extracted += info.file_size
                if extracted > _MAX_EXTRACTED_BYTES:
                    raise SelfUpdateError("o pacote baixado é grande demais")
                target.parent.mkdir(parents=True, exist_ok=True)
                with bundle.open(info) as source, target.open("wb") as out:
                    shutil.copyfileobj(source, out)
    except zipfile.BadZipFile:
        raise SelfUpdateError("o pacote baixado não é um zip válido") from None
    if not (root / "pyproject.toml").is_file():
        raise SelfUpdateError("o pacote baixado não contém apps/agent")
    png, ico = root / "assets" / "uniover.png", root / "assets" / "uniover.ico"
    if png.is_file():
        try:
            from PIL import Image  # noqa: PLC0415 - Pillow só é necessário ao preparar o ícone opcional

            with Image.open(png) as image:
                image.save(ico, sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64)])
        except OSError, ValueError:
            _log.warning("não consegui preparar o ícone da bandeja")
        finally:
            try:
                png.unlink(missing_ok=True)
            except OSError:
                _log.warning("não consegui remover a imagem temporária da bandeja")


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


def swap_directories(current: Path, new: Path, *, keep_previous: bool = False) -> None:
    """Troca `current` por `new` por renomeação, com volta atrás se a segunda falhar.

    No Windows instalado, mantém uma cópia anterior para o wrapper poder voltar se a versão
    nova morrer logo após iniciar. Os testes e outros chamadores podem pedir a troca efêmera.
    """
    old = current.with_name(current.name + (".previous" if keep_previous else ".old"))
    shutil.rmtree(old, ignore_errors=True)
    try:
        current.rename(old)
    except OSError:
        raise SelfUpdateError("a pasta do agente está em uso; fica para a próxima vez") from None
    try:
        new.rename(current)
    except OSError:
        old.rename(current)
        raise SelfUpdateError("não consegui pôr a versão nova no lugar") from None
    if not keep_previous:
        shutil.rmtree(old, ignore_errors=True)


def candidate_env(source: Path) -> Path:
    """Ambiente virtual da candidata, fora da pasta dela.

    Versão preparada (`app.staging\\<sha>`): o ambiente é GUARDADO (`runtime\\venv-<sha>`), porque
    é o que o processo novo vai usar na troca, sem refazer nada com o agente fora do ar. Fora
    disso (modo clássico) é **descartável**, ao lado dela.

    O ambiente do agente em execução (`UV_PROJECT_ENVIRONMENT`, `runtime\\venv`) não serve para
    validar a candidata: o `uv sync` de um projeto em outro caminho reinstala o próprio pacote
    nele (inclusive `Scripts\\uniover-agent.exe`, que o agente e esta atualização estão usando) e
    o Windows recusa trocar arquivo em uso. Foi o que fez `uv sync` falhar com `CalledProcessError`.
    """
    if source.parent.name == current_pointer.STAGING_DIR:
        return current_pointer.staged_venv(base_of(source), source.name)
    return source.with_name(source.name + ".venv")


def _discard(source: Path) -> None:
    """Removes a candidate that failed and its environment; a folder that is now a link is skipped,
    so the error that led here is the one reported."""
    for folder in (source, candidate_env(source)):
        with contextlib.suppress(OSError):
            current_pointer.remove_tree(base_of(source), folder)


def _find_uv() -> str:
    uv = os.environ.get("UV") or shutil.which("uv")
    if uv is None:
        raise SelfUpdateError("uv não encontrado para sincronizar as dependências")
    return uv


_SECRET_PAIR = re.compile(
    r"(?i)\b(token|password|passwd|secret|authorization|api[_-]?key|bearer)\b(\s*[=:]\s*|\s+)\S+"
)
_URL_CREDENTIALS = re.compile(r"(?i)(\w+://)[^/\s:@]+(?::[^/\s@]*)?@")
_LONG_TOKEN = re.compile(r"\b[A-Za-z0-9_\-]{32,}\b")
_REASON_LINES = 4
_REASON_LIMIT = 400


def summarize_failure(text: str) -> str:
    """O fim da saída de erro do `uv`, curto e sem segredos (para o registro dizer o motivo).

    Tira credenciais de URL, pares `token=...` e sequências longas que parecem chave."""
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    tail = " | ".join(lines[-_REASON_LINES:])
    tail = _URL_CREDENTIALS.sub(r"\1***@", tail)
    tail = _SECRET_PAIR.sub(lambda m: f"{m.group(1)}=***", tail)
    tail = _LONG_TOKEN.sub("***", tail)
    return tail[:_REASON_LIMIT]


def _run_uv(  # noqa: PLR0913 - cada argumento é um limite ou um caminho, todos por nome
    arguments: list[str],
    *,
    what: str,
    timeout: int,
    cwd: Path,
    environment: Path,
    pause: float,
    attempts: int = 1,
    app_dir: Path | None = None,
) -> None:
    """Roda o `uv` sem janela, com o ambiente da candidata, e diz o motivo se falhar.

    `app_dir` é a pasta da candidata: o supervisor deixa `UNIOVER_APP_DIR` apontando para a versão
    em uso, e a candidata não pode se achar nela."""
    uv = _find_uv()
    env = {**os.environ, "UV_PROJECT_ENVIRONMENT": str(environment)}
    if app_dir is not None:
        env["UNIOVER_APP_DIR"] = str(app_dir)
    reason = ""
    for attempt in range(1, attempts + 1):
        if attempt > 1:
            time.sleep(pause)
        try:
            done = run_hidden(
                [uv, *arguments],
                check=False,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout,
                cwd=cwd,
                env=env,
            )
        except subprocess.TimeoutExpired:
            reason = f"passou de {timeout} s"
            continue
        except OSError as exc:
            reason = f"não consegui executar o uv ({type(exc).__name__})"
            continue
        if done.returncode == 0:
            return
        detail = summarize_failure(f"{done.stderr}\n{done.stdout}")
        reason = f"código {done.returncode}" + (f": {detail}" if detail else "")
    raise SelfUpdateError(f"{what} falhou ({reason})")


def run_uv_sync(source: Path, *, pause: float = SYNC_PAUSE_SECONDS) -> None:
    """Sincroniza a candidata, num ambiente só dela, antes de ela substituir a instalação.

    Tenta de novo uma vez (arquivo preso por antivírus, cache do `uv` em uso, rede) e, se ainda
    falhar, a mensagem leva o motivo (final do erro do `uv`, sem segredos)."""
    environment = candidate_env(source)
    current_pointer.remove_tree(base_of(source), environment)
    _run_uv(
        # `--compile-bytecode`: a versão nova sobe sem compilar as dependências na primeira partida
        # (o supervisor também liga `UV_COMPILE_BYTECODE`; isto vale para o `self-update` à mão).
        # `--no-dev`: o grupo `dev` do pyproject (pytest, mypy...) é do repositório, nunca do PC.
        [
            "sync",
            "--frozen",
            "--compile-bytecode",
            "--project",
            str(source),
            "--quiet",
            "--no-dev",
        ],
        what="a sincronização das dependências",
        timeout=SYNC_TIMEOUT_SECONDS,
        cwd=base_of(source),
        environment=environment,
        pause=pause,
        attempts=SYNC_ATTEMPTS,
        app_dir=source,
    )


def run_uv_check(source: Path) -> None:
    """Ensaio da candidata antes de ela ser promovida: roda o auto-diagnóstico dela.

    O diagnóstico (`uniover_agent.selfcheck`) importa o código, carrega os contratos e lê a
    configuração **real** deste PC com as regras da versão nova: uma candidata que não aceita o
    `agent.toml` de hoje nunca subiria, e é melhor descobrir isso aqui do que depois da troca. Usa o
    mesmo ambiente
    descartável, sem sincronizar de novo (`--no-sync`), e não toca em nada da instalação."""
    _run_uv(
        [
            "run",
            "--no-sync",
            "--project",
            str(source),
            "--no-dev",
            "python",
            "-m",
            "uniover_agent.selfcheck",
        ],
        what="o auto-diagnóstico da versão nova",
        timeout=CHECK_TIMEOUT_SECONDS,
        cwd=base_of(source),
        environment=candidate_env(source),
        pause=0.0,
        app_dir=source,
    )


def promote(source: Path, new: Path, sha: str, record_trial: Callable[[Path, str], None]) -> None:
    """Põe `new` no lugar de `source`, com a prova gravada ANTES (sem ela, a troca não acontece)."""
    try:
        record_trial(source, sha)
    except OSError as exc:
        raise SelfUpdateError(
            f"não consegui registrar a prova da versão nova ({type(exc).__name__})"
        ) from None
    try:
        swap_directories(source, new, keep_previous=True)
    except BaseException:
        # A troca não houve: a prova da versão que não entrou não vale.
        trial_marker(source).unlink(missing_ok=True)
        raise


def _used_within(path: Path, now: float, idle_seconds: float) -> bool:
    if idle_seconds <= 0:
        return False
    try:
        stamp = path.stat().st_mtime
    except OSError:
        return False
    return -idle_seconds < now - stamp < idle_seconds


def pc_in_use(source: Path, now: float, idle_seconds: float = TV_IDLE_SECONDS) -> bool:
    r"""Alguém controlou o PC (touchpad, teclado, mídia) há menos de `idle_seconds`?

    O agente em execução grava o instante do último comando `pc.*` executado como a data de
    `runtime\pc-last-use`, do mesmo jeito que faz com a TV. Sem o arquivo conta como parado."""
    return _used_within(base_of(source) / "runtime" / PC_LAST_USE_FILE, now, idle_seconds)


def control_in_use(source: Path, now: float, idle_seconds: float = TV_IDLE_SECONDS) -> bool:
    """A TV ou o controle do PC foram usados há pouco? É o que adia a atualização do agente."""
    return tv_in_use(source, now, idle_seconds) or pc_in_use(source, now, idle_seconds)


def tv_in_use(source: Path, now: float, idle_seconds: float = TV_IDLE_SECONDS) -> bool:
    """Alguém usou a TV há menos de `idle_seconds`?

    O agente em execução grava o instante do último uso real (comando, toque na tela do controle)
    como a data de `runtime\\tv-last-use`; aqui só se lê essa data. Sem o arquivo (agente sem TV,
    agente antigo, supervisor que ainda não o criou) a TV conta como parada, como antes. Uma data
    no futuro além da janela é relógio errado e também não prova uso."""
    if idle_seconds <= 0:
        return False
    try:
        stamp = (base_of(source) / "runtime" / TV_LAST_USE_FILE).stat().st_mtime
    except OSError:
        return False
    return -idle_seconds < now - stamp < idle_seconds


def _clear_tv_wait(source: Path) -> None:
    try:
        (base_of(source) / "runtime" / TV_WAIT_FILE).unlink(missing_ok=True)
    except OSError:
        _log.debug("não consegui apagar a marca de espera pela TV")


def _read_tv_wait(path: Path) -> tuple[str, float, bool] | None:
    """O relógio da espera: (commit, início, a TV voltou a ser usada na checagem anterior)."""
    try:
        sha, _, rest = path.read_text(encoding="utf-8").strip().partition("|")
        stamp, _, flag = rest.partition("|")
        return sha, float(stamp), flag == TV_AGAIN_FLAG
    except OSError, ValueError:
        return None


def _write_tv_wait(path: Path, sha: str, since: float, *, again: bool) -> bool:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        flag = f"|{TV_AGAIN_FLAG}" if again else ""
        path.write_text(f"{sha}|{since:.0f}{flag}\n", encoding="utf-8")
    except OSError:
        return False
    return True


def settle_tv_wait(source: Path, *, in_use: bool, max_defer_seconds: float) -> None:
    """Começo de toda checagem: a TV parada fecha ou mantém o relógio da espera.

    Aplicada uma vez, ANTES de qualquer desfecho antecipado da checagem (consulta que falha, versão
    bloqueada ou adiada, pouco espaço), senão uma TV que já parou deixaria o relógio velho para
    sempre. Com a TV em uso nada muda. Parada, o relógio é apagado, salvo se a checagem anterior
    terminou com a TV voltando a ser usada durante a preparação (`mark_tv_busy_again`): então só a
    marca `again` cai, o início continua valendo até a troca, e a TV já precisou ficar parada pela
    janela inteira (`tv_in_use`) para este ponto ser alcançado."""
    if in_use and max_defer_seconds > 0:
        return
    path = base_of(source) / "runtime" / TV_WAIT_FILE
    state = _read_tv_wait(path)
    if state is None:
        return
    if state[2]:
        _write_tv_wait(path, state[0], state[1], again=False)
    else:
        _clear_tv_wait(source)


def should_wait_for_tv(
    source: Path,
    now: float,
    *,
    sha: str,
    in_use: bool,
    max_defer_seconds: float = TV_MAX_DEFER_SECONDS,
) -> bool:
    """A atualização para `sha` deve esperar a TV parar? Espera no máximo `max_defer_seconds`.

    O relógio da espera começa na primeira checagem em que havia atualização e a TV estava em uso,
    e fica em `runtime\\.update-waiting-for-tv` (`sha|epoch[|again]`; um reinício do agente não o
    zera, senão reinícios seguidos adiariam para sempre). Vale o início MAIS ANTIGO: outro commit
    no meio da espera só troca o `sha` (informativo), e uma checagem que falha não o apaga, senão
    uma TV usada o tempo todo nunca deixaria o teto de 24 h chegar. Só se apaga com a versão atual
    em dia, depois da troca ou pela regra de `settle_tv_wait`. Se o relógio não puder ser gravado
    (disco), não espera: sem como contar, o teto não se faria valer."""
    if not in_use or max_defer_seconds <= 0:
        return False
    path = base_of(source) / "runtime" / TV_WAIT_FILE
    state = _read_tv_wait(path)
    since = state[1] if state is not None and state[1] <= now else now
    if state is None or state[1] > now or state[0] != sha:
        if not _write_tv_wait(path, sha, since, again=state is not None and state[2]):
            return False
    return now - since < max_defer_seconds


def mark_tv_busy_again(source: Path, sha: str) -> None:
    """A TV voltou a ser usada enquanto a candidata era preparada: a próxima checagem não pode
    apagar o relógio só porque a TV já estava parada quando ela começou."""
    path = base_of(source) / "runtime" / TV_WAIT_FILE
    state = _read_tv_wait(path)
    if state is not None:
        _write_tv_wait(path, sha, state[1], again=True)


class _TvBusyAgain(SelfUpdateError):  # noqa: N818 - não é um erro: é o adiamento
    """A TV voltou a ser usada enquanto a candidata era preparada: não se troca a versão agora."""


def _low_disk_result(free: int | None, minimum: int, sha: str) -> UpdateResult | None:
    """Sem espaço para baixar e montar a versão nova: adia (volta sozinha na checagem seguinte)."""
    if free is None or free >= minimum:
        return None
    _log.warning("auto-atualização adiada: pouco espaço no disco (%d MB livres)", free >> 20)
    return UpdateResult(
        False,
        f"pouco espaço no disco ({free >> 20} MB livres); a atualização espera ter espaço",
        "failed",
        latest=sha,
    )


def _drop_prepared(base: Path, sha: str) -> None:
    """A versão bloqueada ou adiada deixa de esperar a troca (o supervisor só age no preparado)."""
    prepared = current_pointer.read_prepared(base)
    if prepared is not None and prepared.sha == sha:
        current_pointer.clear_prepared(base)


def _blocked_result(base: Path, sha: str) -> UpdateResult:
    _drop_prepared(base, sha)
    return UpdateResult(
        False,
        "a versão nova caiu repetidamente; aguardando outro commit",
        "blocked",
        latest=sha,
        blocked=sha,
    )


def _prepared_result(sha: str) -> UpdateResult:
    return UpdateResult(
        False, "a versão nova está preparada e entra sem derrubar o agente", "prepared", latest=sha
    )


def self_update(  # noqa: PLR0911, PLR0912, PLR0913, PLR0915 - dependências injetadas deixam a atualização testável sem rede
    source: Path,
    *,
    sync: bool = True,
    channel: str = DEFAULT_CHANNEL,
    fetch_latest: Callable[[], str] | None = None,
    download: Callable[[str, Path], None] = download_archive,
    run_sync: Callable[[Path], None] = run_uv_sync,
    run_check: Callable[[Path], None] = run_uv_check,
    fetch_signed_manifest: Callable[[], bytes] = fetch_manifest,
    parse_manifest: Callable[..., SignedManifest] = read_manifest,
    verify: Callable[[Path, str], None] = verify_archive,
    verify_files: Callable[[Path, str], bool] = verify_tree,
    verify_signed_archive: Callable[[SignedManifest, Path], None] = verify_manifest_archive,
    free_bytes: Callable[[Path], int | None] = disk_free_bytes,
    min_free_bytes: int = MIN_FREE_BYTES,
    record_trial: Callable[[Path, str], None] = write_trial_marker,
    monotonic: Callable[[], float] = time.monotonic,
    wall: Callable[[], float] = time.time,
    ignore_deferral: bool = False,
    resume_free_bytes: int = DISK_RESUME_BYTES,
    tv_idle_seconds: float = TV_IDLE_SECONDS,
    tv_max_defer_seconds: float = TV_MAX_DEFER_SECONDS,
    staged: bool = False,
) -> UpdateResult:
    """Atualiza `source` (a `app` instalada) se há um alvo novo. Nunca levanta por falha de rede nem
    de disco: devolve o motivo em `message`.

    Com chave pública embutida, o alvo é o commit do manifesto assinado do último Release, seja qual
    for o canal, e só uma versão maior que a instalada entra. Sem chave, o alvo é o ramo do canal.

    Antes de trocar a pasta, a candidata passa pelo manifesto Ed25519 do Release, pelo hash do
    pacote autenticado nele, pela conferência do zip e dos arquivos contra a árvore do commit no
    GitHub, `uv sync --frozen` num ambiente só dela e o auto-diagnóstico dela. Qualquer falha deixa
    a instalação como estava.

    Modo clássico: não troca a versão com a TV em uso (`tv_idle_seconds`): espera, no máximo
    `tv_max_defer_seconds` desde a primeira vez que adiou. `ignore_deferral` (o "Atualizar agora" do
    dono) não espera.

    Modo preparado (`staged`, o do dia a dia): monta a versão em `app.staging\\<sha>` com o ambiente
    guardado em `runtime\\venv-<sha>` e para aí (`prepared`), com o agente antigo servindo o tempo
    todo. Quem troca é `apply_prepared` (ponteiro) ou o supervisor (passagem sem queda); por isso
    aqui não se espera a TV nem a prova da versão atual: preparar não derruba nada.
    """
    if not source.is_dir():
        return UpdateResult(False, "agente não instalado pelo instalador; nada a atualizar")
    if not staged and update_in_trial(source):
        # `app.previous` é a última versão que se provou boa: a troca a apagaria.
        return UpdateResult(
            False, "a versão instalada ainda está em prova; atualizo quando ela se confirmar"
        )
    base = base_of(source)
    sha: str | None = None
    manifest: SignedManifest | None = None
    notice = ""
    started = monotonic()

    def noted(result: UpdateResult) -> UpdateResult:
        return replace(result, message=result.message + notice) if notice else result

    def tv_must_wait(candidate: str) -> bool:
        return (
            not staged
            and not ignore_deferral
            and should_wait_for_tv(
                source,
                wall(),
                sha=candidate,
                in_use=control_in_use(source, wall(), tv_idle_seconds),
                max_defer_seconds=tv_max_defer_seconds,
            )
        )

    def up_to_date(current: str) -> UpdateResult:
        _clear_tv_wait(source)
        if staged:
            current_pointer.clear_prepared(base)
        return noted(
            UpdateResult(
                False, "o agente já está na versão mais recente", "up_to_date", latest=current
            )
        )

    def within_budget() -> None:
        if monotonic() - started > WORST_CASE_SECONDS:
            raise SelfUpdateError("a atualização passou do tempo máximo; fica para a próxima vez")

    try:
        if not ignore_deferral and not staged:
            settle_tv_wait(
                source,
                in_use=control_in_use(source, wall(), tv_idle_seconds),
                max_defer_seconds=tv_max_defer_seconds,
            )
        if signature_required():
            # Com chave embutida o manifesto é obrigatório: sem ele, ou inválido, nada é baixado.
            manifest = parse_manifest(fetch_signed_manifest(), None)
            check_manifest_sequence(source, manifest)
            sha = manifest.commit
            if wall() > manifest.expires:
                notice = f" ({EXPIRED_NOTICE})"
                _log.warning("%s; sigo com ele", EXPIRED_NOTICE)
        else:
            _note_signature_inactive()
            sha = (fetch_latest or (lambda: latest_commit(channel)))()
        within_budget()
        if read_version(source) == sha:
            # The branch is back at the installed commit: a later equal one is no longer current.
            (source / SAME_FILES_FILE).unlink(missing_ok=True)
            return up_to_date(sha)
        known = read_same_files(source)
        if known is not None and known.current == sha:
            return up_to_date(sha)
        if manifest is not None and not is_newer_release(source, manifest):
            return up_to_date(current_version(source) or sha)
        if sha in blocked_versions(source):
            return noted(_blocked_result(base, sha))
        free = free_bytes(base)
        disk_ok = free is None or free >= resume_free_bytes
        if not ignore_deferral and sha in deferred_versions(source, wall(), disk_ok=disk_ok):
            _drop_prepared(base, sha)
            # "deferred" é interno (não existe no contrato): quem grava o estado devolve o que
            # havia.
            return noted(
                UpdateResult(
                    False,
                    "esta versão voltou por demora ou disco do PC; tento de novo mais tarde",
                    "deferred",
                    latest=sha,
                )
            )
        already = current_pointer.read_prepared(base) if staged else None
        prepared = already is not None and already.sha == sha
        files_of = files_reader()
        if not prepared and keeps_installed_files(source, sha, files_of):
            return up_to_date(sha)
        # A version prepared before an equal one was blocked is refused here too.
        if carries_blocked_files(source, sha, files_of):
            return noted(_blocked_result(base, sha))
        if prepared:
            return noted(_prepared_result(sha))
        within_budget()
        low = _low_disk_result(free, min_free_bytes, sha)
        if low is not None:
            return noted(low)
        if tv_must_wait(sha):
            _log.info("atualização adiada: a TV foi usada há pouco; espero ela ficar parada")
            return noted(
                UpdateResult(
                    False,
                    "a TV está em uso; a atualização espera ela ficar parada",
                    "deferred_busy",
                    latest=sha,
                )
            )
        if staged:
            # Checked before the download, and again right before each removal.
            for folder in (current_pointer.STAGING_DIR, "runtime"):
                current_pointer.refuse_link(base / folder, "não preparei a versão nova")
        workspace = Path(tempfile.mkdtemp(prefix="uniover-update-", dir=base))
        try:
            archive = workspace / "main.zip"
            download(sha, archive)
            within_budget()
            if manifest is not None:
                verify_signed_archive(manifest, archive)
                record_manifest_sequence(source, manifest)
            verify(archive, sha)
            try:
                if verify_files(archive, sha):
                    _log.info("pacote conferido: os arquivos batem com o commit %s", sha[:12])
            except TreeUnavailable:
                # Com assinatura ativa a árvore do GitHub é conferência extra: sem resposta dela, o
                # pacote já autenticado segue; divergência (UpdateRejected) continua recusando.
                if manifest is None:
                    raise
                _log.warning(
                    "não consegui conferir a árvore no GitHub; sigo pelo manifesto assinado"
                )
            if staged:
                new = current_pointer.staged_app(base, sha)
                new.parent.mkdir(parents=True, exist_ok=True)
            else:
                new = source.with_name(source.name + ".new")
            current_pointer.remove_tree(base, new)
            if staged:
                current_pointer.remove_tree(base, candidate_env(new))
            try:
                new.mkdir()
                extract_agent(archive, new)
                within_budget()
                (new / VERSION_FILE).write_text(sha + "\n", encoding="utf-8")
                if sync:
                    run_sync(new)
                    within_budget()
                run_check(new)
                within_budget()
                if staged:
                    current_pointer.write_prepared(base, sha)
                else:
                    # Baixar e montar leva minutos: a TV pode ter voltado a ser usada nesse tempo.
                    if tv_must_wait(sha):
                        raise _TvBusyAgain(
                            "a TV voltou a ser usada; a troca fica para quando parar"
                        )
                    promote(source, new, sha, record_trial)
                    _clear_tv_wait(source)
            except BaseException:
                _discard(new)
                raise
            finally:
                if not staged:
                    shutil.rmtree(candidate_env(new), ignore_errors=True)
        finally:
            shutil.rmtree(workspace, ignore_errors=True)
    except _TvBusyAgain:
        mark_tv_busy_again(source, sha or "")
        _log.info("atualização adiada: a TV voltou a ser usada enquanto eu preparava a versão nova")
        return noted(
            UpdateResult(
                False,
                "a TV está em uso; a atualização espera ela ficar parada",
                "deferred_busy",
                latest=sha,
            )
        )
    except UpdateRejected as exc:
        _log.error("atualização recusada: %s", exc, extra={"recorded": True})
        return noted(
            UpdateResult(False, f"pacote recusado: {exc}", "failed", latest=sha, rejected=True)
        )
    except (SelfUpdateError, OSError) as exc:
        _log.warning("auto-atualização adiada: %s", exc)
        return noted(UpdateResult(False, f"não atualizei agora: {exc}", "failed", latest=sha))
    if staged:
        # A versão que sobrou de uma preparação anterior (e que o ponteiro não usa) sai agora.
        current_pointer.prune(base, keep_extra=frozenset({sha}))
        _log.info("versão preparada: %s", sha[:12])
        return noted(_prepared_result(sha))
    _log.info("agente atualizado")
    return noted(UpdateResult(True, "agente atualizado", "updated", latest=sha))


def apply_prepared(  # noqa: PLR0911, PLR0913 - dependências injetadas deixam a troca testável
    source: Path,
    *,
    ignore_deferral: bool = False,
    tv_idle_seconds: float = TV_IDLE_SECONDS,
    tv_max_defer_seconds: float = TV_MAX_DEFER_SECONDS,
    record_trial: Callable[[Path, str], None] = write_trial_marker,
    wall: Callable[[], float] = time.time,
) -> UpdateResult:
    """Troca para a versão preparada gravando o ponteiro; quem chama reinicia o agente.

    É o caminho de reserva, para quando a passagem sem queda não é possível (a API ainda não a
    conhece): aqui sim a troca derruba o agente por uns segundos, então ela espera a TV e o controle
    do PC ficarem parados (no máximo `tv_max_defer_seconds`). A prova da versão nova é gravada ANTES
    do ponteiro: uma versão nunca fica no ar sem ela (e sem a volta atrás que vem com ela)."""
    base = base_of(source)
    slot = current_pointer.read_prepared(base)
    if slot is None or slot.sha is None:
        return UpdateResult(False, "não há versão preparada para trocar")
    sha = slot.sha
    if read_version(source) == sha:
        current_pointer.clear_prepared(base)
        return UpdateResult(
            False, "o agente já está na versão mais recente", "up_to_date", latest=sha
        )
    if sha in blocked_versions(source):
        return _blocked_result(base, sha)
    if update_in_trial(source):
        return UpdateResult(
            False, "a versão instalada ainda está em prova; troco quando ela se confirmar"
        )
    if not ignore_deferral:
        settle_tv_wait(
            source,
            in_use=control_in_use(source, wall(), tv_idle_seconds),
            max_defer_seconds=tv_max_defer_seconds,
        )
        if should_wait_for_tv(
            source,
            wall(),
            sha=sha,
            in_use=control_in_use(source, wall(), tv_idle_seconds),
            max_defer_seconds=tv_max_defer_seconds,
        ):
            _log.info("troca adiada: a TV foi usada há pouco; espero ela ficar parada")
            return UpdateResult(
                False,
                "a TV está em uso; a atualização espera ela ficar parada",
                "deferred_busy",
                latest=sha,
            )
    try:
        record_trial(source, sha)
    except OSError as exc:
        return UpdateResult(
            False,
            "não atualizei agora: não consegui registrar a prova da versão nova "
            f"({type(exc).__name__})",
            "failed",
            latest=sha,
        )
    try:
        current_pointer.switch_to(base, slot)
    except OSError as exc:
        # A troca não houve: a prova da versão que não entrou não vale.
        trial_marker(source).unlink(missing_ok=True)
        return UpdateResult(
            False,
            f"não atualizei agora: não consegui gravar o ponteiro ({type(exc).__name__})",
            "failed",
            latest=sha,
        )
    _clear_tv_wait(source)
    current_pointer.clear_prepared(base)
    _log.info("agente atualizado")
    return UpdateResult(True, "agente atualizado", "updated", latest=sha)
