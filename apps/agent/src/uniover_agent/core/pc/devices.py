"""Aprovação de aparelho novo no PC: concedida na instalação, sem pergunta depois (padrão).

Quem controla o PC pelo app já passou pelo login e pela permissão do módulo na API (energia ainda
pede a passkey lá). O dono concedeu o controle, a tela e a energia uma vez, na instalação: com
`ask_on_pc` desligado (o padrão) o primeiro pedido de cada aparelho (a sessão do app, identificada
pela API em `deviceId`) é aprovado e registrado na hora, sem janela no PC.

Com `ask_on_pc` ligado volta o modo antigo: na primeira vez o agente pergunta no PC "Permitir que
<nome> controle este PC?". Permitiu: o aparelho fica aprovado e não é perguntado de novo. Recusou: o
app recebe um 403 claro; a recusa vale por uma hora (para não incomodar a cada toque) e depois o
aparelho pode pedir de novo. Enquanto a pergunta está aberta, o comando volta como pendente. Uma
recusa feita assim continua valendo pelo prazo mesmo depois de desligar a pergunta.

Os arquivos têm um registro à parte, com a pergunta sempre ligada e uma exceção (ADR 0063): a
permissão que o dono deu uma vez para a conta (`OwnerGrant`). Ela só vale para um aparelho novo de
verdade, sem registro e sem chave, e só no pedido que não prova chave; todo o resto é perguntado ou
recusado como antes.

O que o agente guarda é só um resumo do identificador (nunca o identificador em si) e o nome para
mostrar, que a API tirou do navegador e que aqui é limpo de qualquer texto de controle.
"""

import asyncio
import hashlib
import logging
import math
import re
import time
import unicodedata
from collections.abc import Callable
from enum import StrEnum
from typing import Final

from uniover_agent.ports.pc_devices import (
    ORIGIN_ASKED,
    ORIGIN_GRANT,
    ApprovalPrompt,
    ApprovalScope,
    CheckedDeviceStore,
    DeviceRecord,
    DeviceStore,
    OwnerGrant,
)

_log = logging.getLogger(__name__)

# Códigos estáveis (`command.result.v1`) que o app traduz em "aguardando no PC" e "recusado".
DEVICE_PENDING: Final = "device_pending"
DEVICE_DENIED: Final = "device_denied"
# Comando sem aparelho identificado enquanto não se sabe se a API faz a aprovação: falha fechado.
DEVICE_UNKNOWN: Final = "device_unknown"
APPROVED: Final = "approved"
DENIED: Final = "denied"
RETIRED: Final = "retired"

# A recusa vale por isto; depois o aparelho pode pedir de novo.
DENIED_TTL_SECONDS: Final = 3600.0
# Depois de uma pergunta que não deu para fazer, espera isto antes de tentar de novo.
RETRY_AFTER_SECONDS: Final = 30.0
# Com a API já vista oferecendo a aprovação mas sem listá-la agora (instância antiga no rollout), no
# máximo uma nova consulta de features por este tempo: o `hello` volta a declarar a capacidade logo.
REFRESH_EVERY_SECONDS: Final = 15.0
# Quanto tempo a API vale o aviso de pendente ou recusado, e de quanto em quanto tempo o agente o
# renova enquanto o aparelho insiste (sem uma mensagem por movimento).
ANNOUNCE_EVERY_SECONDS: Final = 10.0
# Decisões guardadas no máximo (as mais antigas saem primeiro).
MAX_RECORDS: Final = 200
# Devices remembered only as not new (see `DeviceRecord`). Past it the grant ends, not the memory.
MAX_RETIRED: Final = 5000
# Perguntar no PC a cada aparelho novo. Desligado: a permissão veio da instalação (issue #1044).
ASK_ON_PC: Final = False
MAX_NAME: Final = 60
# Between the device (and scope) and the key of a direct channel, in the name of a record.
_PEER_MARK: Final = "@"
_SPACES = re.compile(r"\s+")


class DeviceDecision(StrEnum):
    APPROVED = "approved"
    PENDING = "pending"
    DENIED = "denied"
    # O comando não traz aparelho e o agente ainda não sabe se a API o identifica.
    UNKNOWN = "unknown"


# Avisa a API do estado de um aparelho (`pending`, `denied`, `approved`); não bloqueia.
Announcer = Callable[[str, str], None]


def device_key(device_id: str) -> str:
    """O identificador resumido (SHA-256 truncado): é o que fica no arquivo e no registro."""
    return hashlib.sha256(device_id.encode("utf-8")).hexdigest()[:32]


def _device_of(key: str) -> str:
    """The device of a record: its name without the scope and without the key of a channel."""
    return key.partition(_PEER_MARK)[0].partition(":")[0]


def session_code(device_id: str) -> str:
    """O código curto da sessão que a janela mostra (6 letras do resumo, nunca o identificador):
    dois aparelhos com o mesmo nome ("iPhone (Safari)") aparecem diferentes para o dono."""
    return device_key(device_id)[:6].upper()


def clean_name(name: str | None, fallback: str = "um aparelho") -> str:
    """O nome do aparelho como o dono o vê: sem controle, sem formatação invisível, sem excesso.

    `fallback` é o que volta quando nada sobra do nome."""
    # Preservar ZWJ (U+200D) e ZWNJ (U+200C) que são essenciais para sequências de emoji
    # (ex.: família 👨‍👩‍👧‍👦, tons de pele 👋🏻). Ambos têm categoria Cf mas não são "controle".
    text = "".join(
        ch for ch in (name or "") if unicodedata.category(ch)[0] != "C" or ch in " \t\u200d\u200c"
    )
    text = _SPACES.sub(" ", text).strip()[:MAX_NAME].strip()
    # Sem nenhum caractere visível (só ZWJ/ZWNJ, marcas soltas e espaços), o resultado é invisível:
    # usar o fallback para não mostrar legenda vazia na bandeja.
    if not any(unicodedata.category(ch)[0] not in "CM" and not ch.isspace() for ch in text):
        return fallback
    return text


class DeviceApprovals:
    """As decisões e a pergunta ao dono. Só roda no laço da faixa do PC (um laço, sem trava)."""

    def __init__(  # noqa: PLR0913 - prazos trocáveis para os testes
        self,
        store: DeviceStore,
        prompt: ApprovalPrompt,
        *,
        now: Callable[[], float] = time.time,
        denied_ttl_seconds: float = DENIED_TTL_SECONDS,
        retry_after_seconds: float = RETRY_AFTER_SECONDS,
        announce_every_seconds: float = ANNOUNCE_EVERY_SECONDS,
        ask_on_pc: bool = ASK_ON_PC,
        grant: OwnerGrant | None = None,
    ) -> None:
        self._store = store
        self._prompt = prompt
        self._ask_on_pc = ask_on_pc
        self._grant = grant
        # Turned off: nobody passes and nobody is asked about, whatever was decided before.
        self._suspended = False
        self._now = now
        self._denied_ttl = denied_ttl_seconds
        self._retry_after = retry_after_seconds
        self._announce_every = announce_every_seconds
        self._announcer: Announcer | None = None
        self._announced_at: dict[str, float] = {}
        # A API só conta como "sem aprovação" quando respondeu e não a listou (decisão explícita);
        # sem ligação (testes, partida) vale o contrário: falha fechado.
        self._api_answered: Callable[[], bool] = lambda: False
        self._api_supports: Callable[[], bool] = lambda: False
        self._request_refresh: Callable[[], None] | None = None
        self._refreshed_at = -1e9
        self._seen_saved = False
        self._legacy_logged = False
        # A API já listou a aprovação alguma vez (gravado): daí em diante "não lista" é uma resposta
        # suspeita (instância antiga no deploy, página torta), nunca o modo sem aprovação.
        self._api_seen = False
        self._records: dict[str, DeviceRecord] = {}
        self.load_decisions()
        # Perguntas em andamento (aparelho -> escopo, tarefa; uma por aparelho, em qualquer
        # escopo) e quando cada uma pode ser tentada de novo.
        self._asking: dict[str, tuple[ApprovalScope, asyncio.Task[None]]] = {}
        self._retry_at: dict[str, float] = {}
        # Uma janela de cada vez: os outros aparelhos esperam a vez como pendentes.
        self._one_at_a_time = asyncio.Lock()

    @property
    def asks_on_pc(self) -> bool:
        """Se um aparelho novo é perguntado no PC (ligado) ou aprovado na hora (padrão)."""
        return self._ask_on_pc

    def load_decisions(self) -> None:
        """Read the previous process's final decisions before taking over PC control."""
        self._lost = False
        try:
            self._seen_saved |= self._store.api_seen()
            self._api_seen |= self._seen_saved
        except Exception:
            _log.warning("não consegui ler se a API oferece a aprovação", exc_info=True)
        try:
            self._records = dict(self._store.load())
        except Exception:
            self._records = {}
            _log.warning("não consegui ler os aparelhos aprovados; recomeçando sem eles")
            self._distrust_loaded()
        else:
            # A store that cannot say so is not trusted to know who is new.
            whole = isinstance(self._store, CheckedDeviceStore) and self._store.intact()
            if not whole:
                self._distrust_loaded()

    def _distrust_loaded(self) -> None:
        if self._grant is not None:
            self._lost = True
            self._grant.distrust()

    def _may_write(self) -> bool:
        """A damaged file is the only lasting sign of a loss: it stays until the grant says so."""
        if self._lost and self._grant is not None and not self._grant.loss_saved():
            return False
        self._lost = False
        return True

    def suspend(self, suspended: bool) -> None:
        """Turns the whole permission off or on again. Off, an open question closes unanswered."""
        self._suspended = suspended
        if suspended:
            for _, task in self._asking.values():
                task.cancel()

    def forget_granted(self, before: float = math.inf, *, save: bool = True) -> None:
        """Takes back what the grant approved before this moment; the answers of the owner stay.
        Without `save` only here: the file still belongs to another process."""
        kept = {
            key: record
            for key, record in self._records.items()
            if record.origin != ORIGIN_GRANT or record.at >= before
        }
        if len(kept) != len(self._records):
            self._records = kept
            if save:
                self._save()

    def has_refusal(self) -> bool:
        """A retired record can also represent a past refusal."""
        return any(record.state != APPROVED for record in self._records.values())

    def knows(self, device: str) -> bool:
        """Whether this device (its summary) has any record, in any scope, or a key."""
        return any(_device_of(key) == device for key in self._records)

    def bind_api(
        self,
        *,
        answered: Callable[[], bool],
        supports: Callable[[], bool],
        announce: Announcer,
        refresh: Callable[[], None] | None = None,
    ) -> None:
        """Liga ao que se sabe da API: `answered` (ela já disse o que aceita), `supports` (ela
        identifica o aparelho e entende `pc.device.state.v1`) e `announce` (o aviso de estado)."""
        self._api_answered = answered
        self._api_supports = supports
        self._announcer = announce
        self._request_refresh = refresh

    def note_api(self) -> None:
        """A API listou a aprovação: grava, e o modo sem aprovação nunca mais volta."""
        if not self._api_supports():
            return
        # Em memória na hora (a segurança não espera o disco); o arquivo é tentado de novo a cada
        # nota enquanto a gravação não der certo.
        self._api_seen = True
        if self._seen_saved or not self._may_write():
            return
        try:
            self._store.mark_api_seen()
        except Exception:
            _log.warning("não consegui gravar que a API oferece a aprovação", exc_info=True)
        else:
            self._seen_saved = True

    def api_without_approval(self) -> bool:
        """A API respondeu e NÃO oferece a aprovação, e nunca a ofereceu (uma API anterior):
        decisão explícita. Quem já a viu listada uma vez não volta a este modo."""
        self.note_api()
        return not self._api_seen and self._api_answered() and not self._api_supports()

    def _ask_for_features(self) -> None:
        """A API já ofereceu a aprovação mas não a lista agora: pede nova consulta de features (no
        máximo uma a cada `REFRESH_EVERY_SECONDS`), para o `hello` voltar a declarar a capacidade
        logo e o aparelho aprovado não ficar até o próximo ciclo (5 min) em `device_unknown`."""
        if self._request_refresh is None or not self._api_seen or self._api_supports():
            return
        now = self._now()
        if now - self._refreshed_at < REFRESH_EVERY_SECONDS:
            return
        self._refreshed_at = now
        try:
            self._request_refresh()
        except Exception:
            _log.debug("pedido de nova consulta de features não enviado", exc_info=True)

    def check(
        self,
        device_id: str | None,
        device_name: str | None,
        scope: ApprovalScope = ApprovalScope.CONTROL,
    ) -> DeviceDecision:
        self.note_api()
        return self._check(device_id, device_name, scope)

    def check_peer(
        self,
        device_id: str | None,
        device_name: str | None,
        scope: ApprovalScope,
        peer: str | None,
    ) -> DeviceDecision:
        """The decision about the other end of a direct channel; `peer` is the key it proved to hold
        (see `peer_proof`), `None` without a valid proof.

        With the question on, the owner's answer belongs to that key, not to the `device_id` that
        came with the offer: another key is asked about as a new device, and an offer that proves
        nothing is refused. With it off, the installation's permission decides, as in `check`.
        """
        if not self._ask_on_pc or device_id is None:
            return self.check(device_id, device_name, scope)
        self.note_api()
        if peer is None:
            return DeviceDecision.UNKNOWN
        return self._check(device_id, device_name, scope, peer)

    def check_known_peer(
        self, device_id: str | None, device_name: str | None, peer: str | None
    ) -> DeviceDecision:
        """Like `check_peer`, for apps that may not sign: the first key an allowed device proves to
        hold is kept with its permission. From then on another key is asked about as a new device,
        and an offer that proves nothing is refused."""
        decision = self.check(device_id, device_name)
        if device_id is None or decision is not DeviceDecision.APPROVED:
            return decision
        device = device_key(device_id)
        bound = any(key.startswith(f"{device}{_PEER_MARK}") for key in self._records)
        if peer is None:
            return DeviceDecision.UNKNOWN if bound else decision
        if bound:
            return self._check(device_id, device_name, ApprovalScope.CONTROL, peer)
        # The key is worth what the permission of the device is: it also leaves with it.
        record = self._records.get(device)
        name, origin = (
            (record.name, record.origin)
            if record is not None
            else (clean_name(device_name), ORIGIN_ASKED)
        )
        self._records[f"{device}{_PEER_MARK}{peer}"] = DeviceRecord(
            APPROVED, name, self._now(), origin
        )
        self._trim()
        self._save()
        _log.info("permissão do aparelho ligada à chave dele (%s)", device[:8])
        return decision

    def _recorded(self, key: str) -> DeviceDecision | None:
        """The decision that still holds for this record, if any."""
        record = self._records.get(key)
        if record is None or record.state == RETIRED:
            return None
        if record.state == APPROVED:
            return DeviceDecision.APPROVED
        return DeviceDecision.DENIED if self._now() - record.at < self._denied_ttl else None

    def _check(
        self,
        device_id: str | None,
        device_name: str | None,
        scope: ApprovalScope,
        peer: str | None = None,
    ) -> DeviceDecision:
        """A decisão sobre o aparelho; a primeira vez (ou após a recusa vencida) abre a pergunta.

        Sem `device_id` (o comando não traz aparelho): passa só se a API confirmou que não faz a
        aprovação; com isso desconhecido (partida, consulta que falhou) falha fechado, e o app
        tenta de novo quando as duas pontas tiverem negociado. Energia sem aparelho nunca passa:
        ela sempre exige a aprovação local, que só existe por aparelho.
        """
        if self._suspended:
            return DeviceDecision.UNKNOWN
        control = scope is ApprovalScope.CONTROL
        if device_id is None:
            if scope is not ApprovalScope.POWER and self.api_without_approval():
                if not self._legacy_logged:
                    self._legacy_logged = True
                    _log.info("a API não oferece a aprovação de aparelho; comandos passam sem ela")
                return DeviceDecision.APPROVED
            self._ask_for_features()
            return DeviceDecision.UNKNOWN
        device = device_key(device_id)
        key = device if control else f"{device}:{scope}"
        known = self._recorded(key)
        if peer is not None and known is not DeviceDecision.DENIED:
            key = f"{key}{_PEER_MARK}{peer}"
            known = self._recorded(key)
        if known is DeviceDecision.DENIED and control:
            self._announce(device_id, key, DENIED, force=False)
        if known is not None:
            return known
        # The grant is for a call without a key: one that differs from the key kept for the device
        # is another device, and is asked about.
        if not self._ask_on_pc or (peer is None and control and self._granted(device)):
            origin = ORIGIN_GRANT if self._ask_on_pc else ORIGIN_ASKED
            name = clean_name(device_name)
            self._decide(key, name, device_id, scope, approved=True, origin=origin)
            return DeviceDecision.APPROVED
        return self._ask_once(device, key, device_id, device_name, scope)

    def _granted(self, device: str) -> bool:
        """Whether the owner's grant approves this device: only one never seen here."""
        grant = self._grant
        return (
            grant is not None
            and device not in self._asking
            and not self.knows(device)
            and grant.allows(device)
        )

    def _ask_once(
        self, device: str, key: str, device_id: str, device_name: str | None, scope: ApprovalScope
    ) -> DeviceDecision:
        """Abre a pergunta no PC, uma por aparelho; com ela aberta, o pedido fica pendente."""
        # A device already approved keeps its commands through the API while its key is asked about.
        control = (
            scope is ApprovalScope.CONTROL and self._recorded(device) is not DeviceDecision.APPROVED
        )
        asking = self._asking.get(device)
        if asking is not None or self._now() < self._retry_at.get(key, 0.0):
            if control and (asking is None or asking[0] is scope):
                self._announce(device_id, key, "pending", force=False)
            return DeviceDecision.PENDING
        name = clean_name(device_name)
        _log.info("aparelho novo pede %s do PC; perguntando ao dono (%s)", scope.value, key[:8])
        task = asyncio.ensure_future(self._ask(key, name, device_id, scope))
        self._asking[device] = (scope, task)
        if control:
            self._announce(device_id, key, "pending", force=True)
        task.add_done_callback(lambda _: self._asking.pop(device, None))
        return DeviceDecision.PENDING

    def approved_name(self, device_id: str | None) -> str | None:
        """O nome sob o qual o dono aprovou o aparelho; `None` sem aprovação registrada."""
        if device_id is None:
            return None
        record = self._records.get(device_key(device_id))
        if self._suspended or record is None or record.state != APPROVED:
            return None
        return record.name

    def is_denied(self, device_id: str | None) -> bool:
        """Se a recusa do dono ainda vale para o aparelho; só olha, nunca pergunta."""
        return (
            device_id is not None and self._recorded(device_key(device_id)) is DeviceDecision.DENIED
        )

    def _announce(self, device_id: str, key: str, state: str, *, force: bool) -> None:
        """Conta à API o estado do aparelho, no máximo a cada `announce_every_seconds` por aparelho
        (a mudança de decisão sempre vai): é o que deixa a API responder ao movimento do mouse, que
        aqui é descartado sem resposta, sem uma mensagem por movimento."""
        if self._announcer is None or not self._api_supports():
            return
        now = self._now()
        if not force and now - self._announced_at.get(key, -1e9) < self._announce_every:
            return
        self._announced_at[key] = now
        try:
            self._announcer(device_id, state)
        except Exception:
            _log.debug("aviso do estado do aparelho não enviado", exc_info=True)

    async def _ask(self, key: str, name: str, device_id: str, scope: ApprovalScope) -> None:
        async with self._one_at_a_time:
            try:
                peer = key.partition(_PEER_MARK)[2]
                answer = await self._prompt.ask(name, scope, session_code(peer or device_id))
            except Exception:
                _log.warning("a pergunta ao dono falhou", exc_info=True)
                answer = None
        if answer is None:
            self._retry_at[key] = self._now() + self._retry_after
            _log.warning("não deu para perguntar ao dono no PC; o aparelho segue pendente")
            return
        self._decide(key, name, device_id, scope, approved=answer)

    def _decide(  # noqa: PLR0913 - a decisão e de onde ela veio
        self,
        key: str,
        name: str,
        device_id: str,
        scope: ApprovalScope,
        *,
        approved: bool,
        origin: str = ORIGIN_ASKED,
    ) -> None:
        """Registra, grava e anuncia a decisão (da janela, da permissão dada na instalação ou da
        que o dono deu para os arquivos)."""
        record = DeviceRecord(APPROVED if approved else DENIED, name, self._now(), origin)
        self._records[key] = record
        # The answer about a key also answers for what the same device sends through the API.
        self._records[key.partition(_PEER_MARK)[0]] = record
        self._retry_at.pop(key, None)
        self._trim()
        self._save()
        if origin == ORIGIN_GRANT:
            how = "pela permissão dos arquivos"
        else:
            how = "pelo dono" if self._ask_on_pc else "pela permissão da instalação"
        _log.info("aparelho %s %s (%s)", "aprovado" if approved else "recusado", how, key[:8])
        if scope is ApprovalScope.CONTROL:
            self._announce(device_id, key, APPROVED if approved else DENIED, force=True)
        if origin == ORIGIN_GRANT and self._grant is not None:
            self._grant.approved(key, name)

    def _save(self) -> None:
        if not self._may_write():
            _log.warning("decisão sobre o aparelho guardada só na memória por enquanto")
            return
        try:
            self._store.save(dict(self._records))
        except Exception:
            _log.warning("não consegui gravar a decisão sobre o aparelho", exc_info=True)

    def _trim_devices(self) -> None:
        """With a grant, a device leaves whole, the one seen longest ago first. One that was refused
        or had a key stays as `retired`: it must never look new to the grant again."""
        devices: dict[str, list[str]] = {}
        for key, record in self._records.items():
            if record.state != RETIRED:
                devices.setdefault(_device_of(key), []).append(key)
        count = sum(map(len, devices.values()))
        for device in sorted(devices, key=lambda d: max(self._records[k].at for k in devices[d])):
            if count <= MAX_RECORDS or len(devices) == 1:
                break
            keys = devices.pop(device)
            marked = any(_PEER_MARK in k or self._records[k].state == DENIED for k in keys)
            latest = max(self._records[k].at for k in keys)
            for key in keys:
                del self._records[key]
            count -= len(keys)
            if marked:
                self._records[device] = DeviceRecord(RETIRED, "", latest)
        retired = [key for key, record in self._records.items() if record.state == RETIRED]
        if len(retired) > MAX_RETIRED and self._grant is not None:
            self._grant.distrust()
            for key in sorted(retired, key=lambda k: self._records[k].at)[:-MAX_RETIRED]:
                del self._records[key]

    def _trim(self) -> None:
        if self._grant is not None:
            self._trim_devices()
            return
        extra = len(self._records) - MAX_RECORDS
        if extra > 0:
            for key in sorted(self._records, key=lambda k: self._records[k].at)[:extra]:
                del self._records[key]

    async def aclose(self) -> None:
        """Encerra: a janela aberta é fechada (sem decisão) e as perguntas terminam."""
        tasks = [task for _, task in self._asking.values()]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await self._prompt.aclose()
