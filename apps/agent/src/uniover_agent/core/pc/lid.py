"""O que o PC faz quando a tampa fecha: a escolha da pessoa, lida e aplicada pelo `powercfg`.

O Windows guarda isso no plano de energia ativo (`SUB_BUTTONS`/`LIDACTION`), um valor na tomada
(AC) e outro na bateria (DC); mudar o plano do próprio usuário não pede administrador. O agente
nunca supõe um valor nem muda nada sozinho: lê o que vale e só troca a pedido.

"Só apagar a tela" é, para o Windows, "não fazer nada": o painel do notebook apaga com a tampa
fechada e o PC segue ligado; por isso existe uma escolha só. Os valores do Windows: 0 nada,
1 suspender, 2 hibernar, 3 desligar (este só se lê: quem o escolheu foi no próprio Windows).
"""

import asyncio
import logging
import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from enum import StrEnum
from typing import Any, Final, Protocol

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.handle_command import Handler
from uniover_agent.ports import Sender, TransportError
from uniover_agent.ports.pc import PcUnsupported

_log = logging.getLogger(__name__)

# O pedido (`body`: `ac` e `dc`, os dois opcionais; sem nenhum, só lê) e a resposta com o que vale.
PC_LID_TYPE: Final = "pc.power.lid.v1"
PC_LID_STATE_TYPE: Final = "pc.power.lid.state.v1"
# Só vai ao `hello` num PC com tampa e depois de a API listá-la em `features`.
PC_LID_CAPABILITY: Final = "pc.power.lid.v1"
INVALID_LID_ACTION: Final = "invalid_lid_action"
LID_NOT_APPLIED: Final = "lid_not_applied"
LID_NOT_READ: Final = "lid_not_read"


class LidAction(StrEnum):
    NOTHING = "nothing"
    SLEEP = "sleep"
    HIBERNATE = "hibernate"
    SHUTDOWN = "shutdown"


LIDACTION_VALUES: Final[dict[LidAction, int]] = {
    LidAction.NOTHING: 0,
    LidAction.SLEEP: 1,
    LidAction.HIBERNATE: 2,
    LidAction.SHUTDOWN: 3,
}
_ACTIONS: Final = {value: action for action, value in LIDACTION_VALUES.items()}
# O que o app oferece. Desligar ao fechar a tampa só se lê.
CHOICES: Final = frozenset({LidAction.NOTHING, LidAction.SLEEP, LidAction.HIBERNATE})

# Os dois valores de agora são os únicos números com `0x` na saída, sempre a tomada antes da
# bateria. O texto em volta muda com o idioma do Windows e não é lido.
_CURRENT_VALUE: Final = re.compile(r"\b0x([0-9a-fA-F]{8})\b")
_SIDES: Final = 2
# O primeiro identificador da saída é o do plano ativo.
_GUID: Final = re.compile(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")

# Roda um comando sem janela e devolve o código de saída (o adaptador trata o tempo-limite).
Runner = Callable[[Sequence[str]], int]


@dataclass(frozen=True, slots=True)
class LidState:
    """O que vale agora no Windows, na tomada (`ac`) e na bateria (`dc`)."""

    ac: LidAction
    dc: LidAction


class PcLid(Protocol):
    """A tampa deste PC, vista pelo sistema."""

    def present(self) -> bool:
        """O PC tem tampa? Só lê."""
        ...

    def read(self) -> LidState | None:
        """O que vale agora; `None` se o Windows não o disse de um jeito que se entenda."""
        ...

    def apply(self, ac: LidAction | None, dc: LidAction | None) -> list[str]:
        """Troca só os lados escolhidos; devolve os passos que falharam (vazio: aplicada)."""
        ...


class LidPresence:
    """A condição da capacidade no `hello`: o PC tem tampa. A pergunta sai na primeira vez que um
    `hello` precisa dela e vale até o agente reiniciar; sem resposta conta como sem tampa."""

    def __init__(self, read: Callable[[], bool]) -> None:
        self._read = read
        self._answer: bool | None = None

    def __call__(self) -> bool:
        if self._answer is None:
            try:
                self._answer = self._read()
            except PcUnsupported, OSError:
                _log.info("não deu para saber se o PC tem tampa; a escolha dela fica de fora")
                self._answer = False
        return self._answer


class LidEnvelopes(EnvelopeFactory):
    """A resposta com a escolha de agora, conferida no contrato como toda mensagem."""

    def lid_state(self, state: LidState, query: str) -> dict[str, Any]:
        body = {"ac": state.ac.value, "dc": state.dc.value, "at": self._utc_now()}
        return self._build(PC_LID_STATE_TYPE, body, query)


def parse_lid_action(value: object) -> LidAction | None:
    """A escolha vinda do app; `None` para qualquer coisa que ele não oferece."""
    return next((action for action in CHOICES if value == action.value), None)


def parse_lid_state(output: str) -> LidState | None:
    """A escolha de agora na saída do `powercfg`; `None` se ela não traz os dois lados."""
    values = [_ACTIONS.get(int(found, 16)) for found in _CURRENT_VALUE.findall(output)]
    if len(values) != _SIDES:
        return None
    ac, dc = values
    return LidState(ac, dc) if ac is not None and dc is not None else None


def parse_lid_values(output: str) -> tuple[str, int, int] | None:
    """O plano ativo e os números da tomada e da bateria, para guardar antes de uma troca."""
    scheme = _GUID.search(output)
    values = [int(found, 16) for found in _CURRENT_VALUE.findall(output)]
    if scheme is None or len(values) != _SIDES:
        return None
    return scheme.group(), values[0], values[1]


def lid_query(powercfg: str) -> list[str]:
    """O comando que só lê (`/qh`: inclui o ajuste que o fabricante escondeu do painel)."""
    return [powercfg, "/qh", "SCHEME_CURRENT", "SUB_BUTTONS", "LIDACTION"]


def lid_commands(powercfg: str, ac: LidAction | None, dc: LidAction | None) -> list[list[str]]:
    """Os comandos que trocam os lados escolhidos e reaplicam o plano ativo; nenhum sem escolha."""
    commands = [
        [
            powercfg,
            verb,
            "SCHEME_CURRENT",
            "SUB_BUTTONS",
            "LIDACTION",
            str(LIDACTION_VALUES[action]),
        ]
        for verb, action in (("/setacvalueindex", ac), ("/setdcvalueindex", dc))
        if action is not None
    ]
    return [*commands, [powercfg, "/setactive", "SCHEME_CURRENT"]] if commands else []


def apply_lid_action(
    run: Runner, powercfg: str, ac: LidAction | None, dc: LidAction | None
) -> list[str]:
    """Aplica a escolha; devolve os passos que falharam (vazio = aplicada). Nunca levanta."""
    failed: list[str] = []
    for argv in lid_commands(powercfg, ac, dc):
        try:
            code = run(argv)
        except Exception:
            code = -1
        if code != 0:
            failed.append(argv[1])
    return failed


def pc_lid_handler(lid: PcLid, sender: Sender, envelopes: LidEnvelopes) -> Handler:
    """`pc.power.lid.v1`: troca os lados que vieram e manda o que o Windows diz valer agora, antes
    do resultado. Uma troca que o Windows não aceitou, ou que outra regra dele desfaz, é falha.

    O `powercfg` roda fora do laço (numa thread).
    """

    async def change(command: Command, ac: LidAction | None, dc: LidAction | None) -> CommandResult:
        def failed(detail: str, code: str) -> CommandResult:
            return CommandResult(command.id, ResultStatus.FAILED, detail, code)

        not_applied = "o Windows não aceitou a escolha"
        if ac is not None or dc is not None:
            steps = await asyncio.to_thread(lid.apply, ac, dc)
            if steps:
                _log.warning("o Windows não aceitou a escolha da tampa (%s)", ", ".join(steps))
                return failed(not_applied, LID_NOT_APPLIED)
        state = await asyncio.to_thread(lid.read)
        if state is None:
            return failed("o Windows não disse o que a tampa faz", LID_NOT_READ)
        if (ac is not None and state.ac is not ac) or (dc is not None and state.dc is not dc):
            _log.warning("a escolha da tampa não ficou valendo no Windows")
            return failed(not_applied, LID_NOT_APPLIED)
        await sender.send(envelopes.lid_state(state, command.id))
        return CommandResult(command.id, ResultStatus.OK)

    async def handle(command: Command) -> CommandResult:
        chosen = {side: parse_lid_action(command.body[side]) for side in command.body}
        if None in chosen.values():
            return CommandResult(
                command.id,
                ResultStatus.REJECTED,
                "escolha da tampa desconhecida",
                INVALID_LID_ACTION,
            )
        try:
            return await change(command, chosen.get("ac"), chosen.get("dc"))
        except PcUnsupported as exc:
            return CommandResult(command.id, ResultStatus.REJECTED, str(exc), "unsupported")
        except (OSError, TransportError) as exc:
            _log.debug("a escolha da tampa ficou sem resposta (%s)", type(exc).__name__)
            return CommandResult(command.id, ResultStatus.FAILED, str(exc), "failed")

    return handle
