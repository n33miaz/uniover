"""O que o PC faz quando a tampa fecha: a escolha do dono, aplicada pelo `powercfg` (sem Win32).

O Windows guarda isso no plano de energia ativo (`SUB_BUTTONS`/`LIDACTION`), um valor na tomada
(AC) e outro na bateria (DC); mudar o plano do próprio usuário não pede administrador. O padrão é
seguir ligado: com a tampa fechada o agente continua alcançável e a TV continua respondendo.

"Só apagar a tela" é, para o Windows, "não fazer nada": o painel do notebook apaga com a tampa
fechada e o PC segue ligado. Os valores do Windows: 0 nada, 1 suspender, 2 hibernar.
"""

import asyncio
from collections.abc import Callable, Sequence
from enum import StrEnum
from typing import Final

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.handle_command import Handler

# Comando e capacidade do app para trocar a escolha (`body`: `ac` e `dc`, cada um um `LidAction`).
PC_LID_TYPE: Final = "pc.power.lid.v1"
PC_LID_CAPABILITY: Final = "pc.power.lid.v1"
INVALID_LID_ACTION: Final = "invalid_lid_action"
LID_NOT_APPLIED: Final = "lid_not_applied"


class LidAction(StrEnum):
    NOTHING = "nothing"
    SCREEN_OFF = "screen_off"
    SLEEP = "sleep"
    HIBERNATE = "hibernate"


# O padrão na tomada e na bateria: seguir ligado (o PC alcançável com a tampa fechada).
DEFAULT_LID_ACTION_AC: Final = LidAction.NOTHING
DEFAULT_LID_ACTION_DC: Final = LidAction.NOTHING

LIDACTION_VALUES: Final[dict[LidAction, int]] = {
    LidAction.NOTHING: 0,
    # Mesmo valor que NOTHING, de propósito: o app mostra as duas escolhas com as palavras do dono
    # e a escolha gravada volta igual; para o Windows, apagar a tela com a tampa fechada é isso.
    LidAction.SCREEN_OFF: 0,
    LidAction.SLEEP: 1,
    LidAction.HIBERNATE: 2,
}

# Roda um comando sem janela e devolve o código de saída (o adaptador trata o tempo-limite).
Runner = Callable[[Sequence[str]], int]


def parse_lid_action(value: object) -> LidAction | None:
    """A escolha vinda do app; `None` para qualquer outra coisa."""
    try:
        return LidAction(str(value)) if isinstance(value, str) else None
    except ValueError:
        return None


def lid_commands(powercfg: str, ac: LidAction, dc: LidAction) -> list[list[str]]:
    """Os comandos do `powercfg`: o valor na tomada, na bateria e a reaplicação do plano ativo."""
    return [
        [
            powercfg,
            "/setacvalueindex",
            "SCHEME_CURRENT",
            "SUB_BUTTONS",
            "LIDACTION",
            str(LIDACTION_VALUES[ac]),
        ],
        [
            powercfg,
            "/setdcvalueindex",
            "SCHEME_CURRENT",
            "SUB_BUTTONS",
            "LIDACTION",
            str(LIDACTION_VALUES[dc]),
        ],
        [powercfg, "/setactive", "SCHEME_CURRENT"],
    ]


def apply_lid_action(
    run: Runner,
    powercfg: str,
    ac: LidAction = DEFAULT_LID_ACTION_AC,
    dc: LidAction = DEFAULT_LID_ACTION_DC,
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


def pc_lid_handler(
    apply: Callable[[LidAction, LidAction], list[str]],
) -> Handler:
    """`pc.power.lid.v1`: valida a escolha e a aplica; a falha do `powercfg` volta como `failed`.

    O `powercfg` roda fora do laço (numa thread), para não prender os outros comandos do PC.
    """

    async def handle(command: Command) -> CommandResult:
        ac = parse_lid_action(command.body.get("ac"))
        dc = parse_lid_action(command.body.get("dc"))
        if ac is None or dc is None:
            return CommandResult(
                command.id,
                ResultStatus.REJECTED,
                "escolha da tampa desconhecida",
                INVALID_LID_ACTION,
            )
        failed = await asyncio.to_thread(apply, ac, dc)
        if failed:
            return CommandResult(
                command.id, ResultStatus.FAILED, "o Windows não aceitou a escolha", LID_NOT_APPLIED
            )
        return CommandResult(command.id, ResultStatus.OK)

    return handle
