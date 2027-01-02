"""Estado da auto-atualização para a tela do dono: limpeza dos dados e aviso quando a checagem roda.

O `self-update` roda em outro processo (o supervisor o chama) e deixa o resultado num arquivo; o
agente conectado lê esse arquivo para o `hello` e vigia mudanças para mandar
`agent.update.status.v1` na hora. Tudo o que sai passa por aqui: um valor fora do contrato
derrubaria o `hello` no portão de saída e o agente nunca conectaria, então o que não cabe é
descartado em vez de enviado.
"""

import asyncio
import logging
import re
import unicodedata
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, Literal

from uniover_agent.core.redaction import redact_line
from uniover_agent.ports import Clock, Transport, TransportError
from uniover_agent.ports.remote_care import UpdateStatus, UpdateStatusSource

if TYPE_CHECKING:
    # Só o tipo: a bandeja importa este módulo e não monta mensagens.
    from uniover_agent.core.envelopes import EnvelopeFactory

_log = logging.getLogger(__name__)

# `waiting` stays on this PC (see `update_body`); the others are the ones of the contract.
OUTCOMES: Final = frozenset(
    {
        "not_checked",
        "updating",
        "updated",
        "up_to_date",
        "waiting",
        "failed",
        "blocked",
        "rolled_back",
    }
)
REASON_LIMIT: Final = 200
# Passou disto sem terminar: o processo morreu no meio, e isso conta como falha. Tem de passar do
# teto que o supervisor dá ao `self-update` (`run-agent.ps1`, que passa de `WORST_CASE_SECONDS`).
UPDATING_STALE_AFTER: Final = timedelta(minutes=50)
POLL_SECONDS: Final = 30.0
STALE_REASON: Final = "a atualização foi interrompida e não terminou"

FailureKind = Literal["no_internet", "disk_full", "file_blocked", "server_busy", "unknown"]

_TIME_LIMIT = 40
_SHA = re.compile(r"[0-9a-f]{40}")
# Os grupos de `Get-FailureKind` (`tools/install-windows.ps1`), na mesma ordem, mais o servidor que
# respondeu com recusa. Os números do sistema vêm como o `uv` (`os error N`) ou o Python
# (`WinError N`) os escrevem; os nomes entre parênteses são as exceções que o `self-update` grava.
# O texto chega sem acento: o supervisor grava assim.
_FAILURE_PATTERNS: Final[tuple[tuple[FailureKind, re.Pattern[str]], ...]] = (
    (
        "disk_full",
        re.compile(
            r"(?i)(os error |winerror )(112|39)\b|\[errno 28\]|not enough space|no space left"
            r"|espaco (in)?suficiente|pouco espaco"
        ),
    ),
    (
        "file_blocked",
        re.compile(
            r"(?i)(os error |winerror )(5|32|225|226|577|1260|4551)\b|\[errno 13\]"
            r"|\(PermissionError\)|contains a virus|contem um virus|access is denied|acesso negado"
            r"|blocked by|pasta do agente esta em uso"
        ),
    ),
    (
        "server_busy",
        re.compile(r"(?i)\(HTTPStatusError\)|HTTP status|conferir a arvore do pacote"),
    ),
    (
        "no_internet",
        re.compile(
            r"(?i)(os error |winerror )(100\d\d|110\d\d|12\d\d\d)\b"
            r"|\(((Connect|Read|Write|Close)(Error|Timeout)|PoolTimeout|ProxyError"
            r"|RemoteProtocolError)\)|dns error|failed to (lookup|fetch|download)"
            r"|error sending request|request failed|timed out"
            r"|connection (refused|reset|closed|error|failed)|connect error|peer certificate"
            r"|could not be resolved|unable to connect|o download passou de"
        ),
    ),
)


def clean_sha(value: object) -> str | None:
    if isinstance(value, str) and _SHA.fullmatch(value.strip().lower()):
        return value.strip().lower()
    return None


def parse_time(value: object) -> datetime | None:
    if not isinstance(value, str) or not value or len(value) > _TIME_LIMIT:
        return None
    try:
        parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return None
    return parsed.astimezone(UTC)


def format_time(moment: datetime) -> str:
    return moment.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _time(value: object) -> str | None:
    parsed = parse_time(value)
    return format_time(parsed) if parsed is not None else None


def clean_reason(value: object) -> str | None:
    """Motivo curto, em uma linha, sem segredos e dentro do limite do contrato."""
    if not isinstance(value, str):
        return None
    text = " ".join(redact_line(value).split())
    return text[:REASON_LIMIT] or None


def failure_kind(reason: str | None) -> FailureKind:
    """O tipo da falha, pelo motivo gravado; o que não se reconhece fica `unknown`."""
    text = "".join(
        char
        for char in unicodedata.normalize("NFD", reason or "")
        if not unicodedata.combining(char)
    )
    return next((kind for kind, pattern in _FAILURE_PATTERNS if pattern.search(text)), "unknown")


def build_status(
    raw: Mapping[str, Any],
    *,
    installed_sha: str | None,
    installed_at: str | None,
    now: datetime,
    previous_sha: str | None = None,
) -> UpdateStatus:
    """Junta o que o arquivo diz com a versão instalada (lida do `.version`) e limpa tudo."""
    outcome = raw.get("outcome")
    clean_outcome = outcome if isinstance(outcome, str) and outcome in OUTCOMES else "not_checked"
    checked_at = _time(raw.get("checkedAt"))
    reason = clean_reason(raw.get("reason"))
    if clean_outcome == "updating":
        started = parse_time(raw.get("checkedAt"))
        if started is None or now - started > UPDATING_STALE_AFTER:
            clean_outcome, reason = "failed", STALE_REASON
    latest = clean_sha(raw.get("latestSha"))
    if clean_outcome == "waiting" and latest is not None and latest == clean_sha(installed_sha):
        # The version that waited got in and no check ran since.
        clean_outcome, reason = "up_to_date", None
    return UpdateStatus(
        outcome=clean_outcome,
        installed_sha=clean_sha(installed_sha),
        installed_at=_time(installed_at),
        latest_sha=latest,
        checked_at=checked_at,
        next_check_at=_time(raw.get("nextCheckAt")),
        reason=reason,
        blocked_sha=clean_sha(raw.get("blockedSha")),
        previous_sha=clean_sha(previous_sha),
        rolled_back=raw.get("rolledBack") is True,
        waiting_until=_time(raw.get("waitingUntil")) if clean_outcome == "waiting" else None,
    )


def update_body(status: UpdateStatus) -> dict[str, Any]:
    """O objeto `update` do `hello` e o corpo de `agent.update.status.v1` (só o que existe).

    The API refuses an outcome or a field it does not know, and then the PC never connects. So a
    wait goes as `up_to_date` with another `latestSha`, which every version of the API shows as a
    pending update, and the due time goes in `reason`."""
    outcome = "up_to_date" if status.outcome == "waiting" else status.outcome
    body: dict[str, Any] = {"outcome": outcome}
    optional = {
        "installedSha": status.installed_sha,
        "installedAt": status.installed_at,
        "latestSha": status.latest_sha,
        "checkedAt": status.checked_at,
        "nextCheckAt": status.next_check_at,
        "reason": status.reason,
        "blockedSha": status.blocked_sha,
        "previousSha": status.previous_sha,
    }
    body.update({key: value for key, value in optional.items() if value is not None})
    if status.rolled_back:
        body["rolledBack"] = True
    return body


class UpdateStatusWatcher:
    """Manda `agent.update.status.v1` quando o estado da auto-atualização muda.

    Consulta o arquivo a cada `POLL_SECONDS`: o `self-update` é outro processo e não avisa este.
    Sem conexão o envio falha e a mudança fica pendente para a próxima rodada (e o `hello` da
    reconexão já leva o estado atual).
    """

    def __init__(
        self,
        source: UpdateStatusSource,
        transport: Transport,
        envelopes: EnvelopeFactory,
        clock: Clock,
        *,
        interval: float = POLL_SECONDS,
    ) -> None:
        self._source = source
        self._transport = transport
        self._envelopes = envelopes
        self._clock = clock
        self._interval = interval
        self._sent: UpdateStatus | None = None

    async def run(self) -> None:
        self._sent = await asyncio.to_thread(self._source.read)
        while True:
            await self._clock.sleep(self._interval)
            try:
                await self.poll()
            except Exception:
                # Informativo: nunca derruba o agente nem o laço que vigia.
                _log.exception("falha ao avisar o estado da atualização")

    async def poll(self) -> None:
        status = await asyncio.to_thread(self._source.read)
        if status == self._sent:
            return
        try:
            envelope = self._envelopes.agent_update_status(update_body(status))
        except Exception:
            # Fora do contrato: repetir não adianta, então esta leitura é dada como vista.
            _log.exception("não consegui montar o estado da atualização")
            self._sent = status
            return
        try:
            await self._transport.send(envelope)
        except TransportError:
            return
        except Exception:
            # Falha inesperada no envio: a mudança continua pendente para a próxima rodada.
            _log.exception("falha ao enviar o estado da atualização")
            return
        self._sent = status
