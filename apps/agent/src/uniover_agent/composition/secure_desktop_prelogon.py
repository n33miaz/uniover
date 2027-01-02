"""`secure-desktop prelogon-on | prelogon-off`: liga e desliga o acesso antes do logon (ADR 0046).

Um pedido de administrador cada, pela cópia protegida de `unlock-trust.ps1`. Ligar usa a janela do
código do ADR 0042 e é tudo ou nada: sem o código certo, ou com qualquer falha depois do pedido, o
acesso termina desligado. Só uma pessoa roda estes comandos; nada no produto os oferece.
"""

import sys
from collections.abc import Sequence
from pathlib import Path
from typing import Final

from uniover_agent.adapters import prelogon_state
from uniover_agent.adapters.prelogon_channel import MAX_EXTRA_RANGES
from uniover_agent.adapters.presence_pipe import PipeHandoffStore
from uniover_agent.adapters.unlock_candidates import UnlockCandidatesError, load_candidates
from uniover_agent.composition import prelogon_credential
from uniover_agent.composition import secure_desktop as desktop
from uniover_agent.composition.secure_desktop_lock_state import LoadCandidates, _tell_tray
from uniover_agent.composition.system import EXIT_FAILURE, EXIT_OK
from uniover_agent.core.pc.lan import parse_extra_range
from uniover_agent.core.presence_service import ElevatedStep
from uniover_agent.ports.file_guard import FileGuard
from uniover_agent.ports.presence import ElevationResult, Elevator, HandoffStore

# `$PrelogonLeftExit` em `unlock-trust.ps1`: algo não voltou, ou o acesso não saiu por inteiro.
EXIT_LEFT: Final = 6
_UNCHANGED: Final = "Nada mudou neste PC"
_ACCESS: Final = "O acesso antes de entrar no Windows"


async def switch(  # noqa: PLR0913 - o pedido e as peças trocadas nos testes
    on: bool,
    ranges: Sequence[str] = (),
    *,
    elevator: Elevator | None = None,
    load: LoadCandidates = load_candidates,
    guard: FileGuard | None = None,
    store: HandoffStore | None = None,
) -> int:
    """Tudo o que dá para recusar é recusado antes do pedido de administrador."""
    if sys.platform != "win32":
        print(desktop._WINDOWS_ONLY, file=sys.stderr)
        return EXIT_FAILURE
    script = _script(guard)
    if script is None:
        return EXIT_FAILURE
    arguments: tuple[str, ...] = ("-Lock", "prelogon-on" if on else "prelogon-off")
    given: tuple[str, ...] = ()
    store = store or PipeHandoffStore()
    if on:
        try:
            arguments += await _lock_arguments(load, ranges)
        except UnlockCandidatesError as exc:
            print(f"{_UNCHANGED}: {exc}.", file=sys.stderr)
            return EXIT_FAILURE
        found = await prelogon_credential.request(store, intro=_UNCHANGED)
        if found == ():
            return EXIT_FAILURE
        given = found or ()  # None: o passo liga com a guardada
    print(f"O Windows vai pedir permissão de administrador para {'ligar' if on else 'desligar'}.")
    try:
        shell = elevator or desktop._default_elevator(desktop.ELEVATED_SCRIPTS, in_place=True)
        result = await desktop._elevated(ElevatedStep(script, (*arguments, *given)), shell)
    finally:
        prelogon_credential.discard(store, given)
    code = _tell(on, result)
    print(prelogon_state.describe(prelogon_state.prelogon_state()))
    return code


def _script(guard: FileGuard | None) -> Path | None:
    """A cópia protegida, só se ela já conhece o comando."""
    remedy = desktop.UPDATE_FIRST
    script = desktop.protected_script(("desktop",), desktop.ELEVATED_SCRIPTS, remedy, guard)
    if script is None or "'prelogon-on'" in script.read_text(encoding="ascii", errors="replace"):
        return script
    print(f"Não pedi a permissão de administrador: {remedy}.", file=sys.stderr)
    return None


async def _lock_arguments(load: LoadCandidates, given: Sequence[str]) -> tuple[str, ...]:
    """As faixas, pela regra da peça de rede, e os candidatos da trava, que a janela confere."""
    found = [parse_extra_range(item.strip()) for text in given for item in text.split(",")]
    ranges = ",".join(dict.fromkeys(map(str, found)))
    if None in found or ranges.count(",") >= MAX_EXTRA_RANGES:
        raise UnlockCandidatesError("faixa extra recusada, ou faixas demais")
    candidates = await load()
    if candidates is None:
        raise UnlockCandidatesError("este servidor não oferece a trava, e o acesso precisa dela")
    lock = ("-Device", candidates.device, "-Keys", ",".join(candidates.keys))
    return (*lock, "-PrelogonRanges", ranges) if ranges else lock


def _tell(on: bool, result: ElevationResult) -> int:
    if result.outcome == "ok":
        if on:
            _tell_tray("on")
        print(f"Pronto. A trava da tela de bloqueio {'também está ligada' if on else 'não mudou'}.")
        return EXIT_OK
    if result.outcome == "cancelled":
        print(desktop._DECLINED)
        return desktop.EXIT_DECLINED
    if result.exit_code == desktop.LOCK_GAVE_UP:
        print(f"Sem confirmação na janela. {_UNCHANGED}.")
        return desktop.EXIT_DECLINED
    text = f"{_ACCESS} não foi ligado: ficou desligado, e a trava voltou ao que era"
    if result.exit_code is None:
        text = "Não vi o fim deste passo: a janela pode seguir aberta"
    elif result.exit_code == EXIT_LEFT:
        text = "Algo não voltou ao que era. Rode `uniover-agent secure-desktop prelogon-off`"
    elif not on:
        text = f"{_ACCESS} não foi desligado"
    print(
        f"{text}. Veja {desktop._install_log().with_name('desktop-unlock.log')}.", file=sys.stderr
    )
    return EXIT_FAILURE
