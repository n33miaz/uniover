"""A liberação da tela de bloqueio, do lado do agente (ADR 0041): um pedido por vez.

A API pede os códigos (`pc.unlock.request.v1`); o agente os pede ao ajudante naquele momento, um por
conexão, e os manda (`pc.unlock.codes.v1`). As provas (`pc.unlock.proofs.v1`) só são entregues se
respondem, uma a uma, aos códigos do pedido em andamento, cada uma na conexão que pediu o código.

Códigos e provas nunca vão para o registro, para o disco nem para o diagnóstico.
"""

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import Any, Final, Protocol

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.pc.unlock_gate import NONCE_BYTES
from uniover_agent.ports import Sender, TransportError

_log = logging.getLogger(__name__)

# Declarada só depois de a API listá-la em `features`, e só com a trava ligada neste PC.
PC_UNLOCK_CAPABILITY: Final = "pc.unlock.v1"
REQUEST_TYPE: Final = "pc.unlock.request.v1"
PROOFS_TYPE: Final = "pc.unlock.proofs.v1"
UNLOCK_TYPES: Final = frozenset({REQUEST_TYPE, PROOFS_TYPE})

# As linhas entre o processo do agente e o da tela.
UNLOCK_CODES: Final = "unlock.codes"
UNLOCK_PRESENT: Final = "unlock.present"
UNLOCK_KINDS: Final = frozenset({UNLOCK_CODES, UNLOCK_PRESENT})

# Recusas, com código fixo.
UNLOCK_BUSY: Final = "unlock_busy"
UNLOCK_NO_CODES: Final = "unlock_no_codes"
UNLOCK_UNKNOWN_REQUEST: Final = "unlock_unknown_request"
UNLOCK_MISMATCH: Final = "unlock_mismatch"

MAX_CODES: Final = 4  # do contrato: códigos, provas e chaves por mensagem
# A API espera cada passo por 10 s: uma conexão que não responde não pode segurar as outras.
STEP_SECONDS: Final = 6.0
# Quanto o pedido espera as provas depois de mandar os códigos.
PROOF_WAIT_SECONDS: Final = 20.0


def proof_code(proof: str) -> str:
    """O código que a prova responde (depois do byte da versão), em hexadecimal."""
    return proof[2 : 2 + 2 * NONCE_BYTES]


class UnlockSource(Protocol):
    """As conexões de um processo com o ajudante."""

    async def unlock_codes(self) -> list[str]: ...

    async def unlock_present(self, proofs: Sequence[str]) -> list[bool]: ...


@dataclass(frozen=True, slots=True)
class _Pending:
    request_id: str
    codes: list[tuple[UnlockSource, str]] = field(repr=False)
    until: float


class UnlockExchange:
    def __init__(
        self,
        sources: Callable[[], Sequence[UnlockSource]],
        pinned: Callable[[], tuple[int, Sequence[str]]],
        sender: Sender,
        envelopes: EnvelopeFactory,
        *,
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        self._sources = sources
        # A sessão do Windows e as chaves que o ajudante da conexão da entrada carregou (nenhuma:
        # sem trava ou sem conexão).
        self._pinned = pinned
        self._sender = sender
        self._envelopes = envelopes
        self._monotonic = monotonic
        self._working = False
        self._pending: _Pending | None = None

    def handlers(self) -> dict[str, Handler]:
        return {REQUEST_TYPE: self.request, PROOFS_TYPE: self.proofs}

    async def request(self, command: Command) -> CommandResult:
        """Um pedido novo toma o lugar do que ficou sem provas (a API só faz um por vez)."""
        return await self._alone(command, self._collect)

    async def proofs(self, command: Command) -> CommandResult:
        return await self._alone(command, self._deliver)

    async def _alone(
        self, command: Command, step: Callable[[Command], Awaitable[str | dict[str, Any]]]
    ) -> CommandResult:
        """`step` dá a recusa ou a mensagem para a API. Ela sai com a vez já livre: as provas podem
        chegar antes de o envio terminar."""
        if self._working:
            return CommandResult(
                command.id, ResultStatus.REJECTED, "liberação já em andamento", UNLOCK_BUSY
            )
        self._working = True
        try:
            answer = await step(command)
        finally:
            self._working = False
        if isinstance(answer, str):
            _log.info("liberação da tela de bloqueio recusada (%s)", answer)
            return CommandResult(command.id, ResultStatus.REJECTED, "liberação recusada", answer)
        sending = self._pending
        try:
            await self._sender.send(answer)
        except TransportError:
            if self._pending is sending:  # um pedido mais novo segue de pé
                self._pending = None
            return CommandResult(command.id, ResultStatus.FAILED, "resposta não enviada", "failed")
        return CommandResult(command.id, ResultStatus.OK)

    async def _collect(self, command: Command) -> str | dict[str, Any]:
        self._pending = None
        sources = self._sources()
        answers = await asyncio.gather(*(_within(source.unlock_codes()) for source in sources))
        codes = [
            (source, code) for source, own in zip(sources, answers, strict=True) for code in own
        ][:MAX_CODES]
        # Só depois dos códigos: pedir o código é o que abre, ou troca, a conexão com o ajudante.
        session, key_ids = self._pinned()
        if not codes or not key_ids:
            return UNLOCK_NO_CODES
        request_id = str(command.body["requestId"])
        own = [code for _source, code in codes]
        message = self._envelopes.pc_unlock_codes(request_id, session, key_ids, own, command.id)
        self._pending = _Pending(request_id, codes, self._monotonic() + PROOF_WAIT_SECONDS)
        _log.info("liberação da tela de bloqueio: %d códigos para a API", len(own))
        return message

    async def _deliver(self, command: Command) -> str | dict[str, Any]:
        pending, request_id = self._pending, str(command.body["requestId"])
        if pending is None or pending.request_id != request_id:
            return UNLOCK_UNKNOWN_REQUEST
        self._pending = None  # as provas de um pedido chegam uma vez só
        if self._monotonic() >= pending.until:
            return UNLOCK_UNKNOWN_REQUEST
        proofs: list[str] = command.body["proofs"]
        if [proof_code(proof) for proof in proofs] != [code for _source, code in pending.codes]:
            return UNLOCK_MISMATCH
        by_source: dict[UnlockSource, list[str]] = {}
        for (source, _code), proof in zip(pending.codes, proofs, strict=True):
            by_source.setdefault(source, []).append(proof)
        answers = await asyncio.gather(
            *(_within(source.unlock_present(own)) for source, own in by_source.items())
        )
        opened = {
            proof
            for own, results in zip(by_source.values(), answers, strict=True)
            for proof, accepted in zip(own, results, strict=False)
            if accepted is True
        }
        accepted = [proof in opened for proof in proofs]
        _log.info("liberação da tela de bloqueio: %d de %d", len(opened), len(proofs))
        return self._envelopes.pc_unlock_result(request_id, accepted, command.id)


async def _within(answer: Awaitable[list[Any]]) -> list[Any]:
    try:
        return await asyncio.wait_for(answer, STEP_SECONDS)
    except TimeoutError:
        return []
