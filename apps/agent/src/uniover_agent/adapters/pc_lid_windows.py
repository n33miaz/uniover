"""A tampa do notebook no Windows (`powercfg`) e a leitura das capacidades de energia."""

import ntpath
import os
import subprocess
import sys
from collections.abc import Callable, Sequence
from typing import Final

from uniover_agent.adapters.pc_readings import lid_present
from uniover_agent.adapters.process import run_hidden
from uniover_agent.core.pc.lid import (
    LIDACTION_VALUES,
    LidAction,
    LidState,
    apply_lid_action,
    lid_query,
    parse_lid_state,
    parse_lid_values,
)
from uniover_agent.ports.pc import PcUnsupported

_UNSUPPORTED = "o controle do PC só existe no Windows"

if sys.platform == "win32":
    import ctypes

    def _power_capabilities() -> bytes:
        # Só leitura (`GetPwrCapabilities`): preenche uma estrutura e nada mais.
        buffer = ctypes.create_string_buffer(256)
        return buffer.raw if ctypes.windll.powrprof.GetPwrCapabilities(buffer) else b""

else:

    def _power_capabilities() -> bytes:
        raise PcUnsupported(_UNSUPPORTED)


# O prazo de cada `powercfg`: um pedido roda até cinco (ler antes, dois lados, reaplicar e reler), e
# a API espera 10 segundos pela resposta inteira.
POWERCFG_TIMEOUT_SECONDS: Final = 2.0


def _run_powercfg(argv: Sequence[str]) -> tuple[int, str]:
    """Roda o `powercfg.exe` e devolve o código de saída e o que ele escreveu (só os números são
    lidos: o texto muda com o idioma e a página de códigos do Windows)."""
    if sys.platform != "win32":
        raise PcUnsupported(_UNSUPPORTED)
    # Executável do sistema e argumentos montados em `core/pc/lid.py` (nunca texto vindo da rede).
    try:
        done = run_hidden(
            list(argv),
            capture_output=True,
            encoding="ascii",
            timeout=POWERCFG_TIMEOUT_SECONDS,
        )
    except subprocess.TimeoutExpired:
        raise OSError("o powercfg não respondeu a tempo") from None
    return done.returncode, done.stdout


class WindowsPcLid:
    """A tampa do notebook: se existe, o que o Windows faz quando ela fecha e a troca disso. As
    primitivas do sistema são trocáveis nos testes."""

    def __init__(
        self,
        run: Callable[[Sequence[str]], tuple[int, str]] | None = None,
        capabilities: Callable[[], bytes] | None = None,
        keep: Callable[[str, str, int, int], None] | None = None,
    ) -> None:
        self._keep = keep
        self._run = run or _run_powercfg
        self._capabilities = capabilities or _power_capabilities
        self._powercfg = ntpath.join(
            os.environ.get("SystemRoot", r"C:\Windows"), "System32", "powercfg.exe"
        )

    def present(self) -> bool:
        return lid_present(self._capabilities())

    def read(self) -> LidState | None:
        code, output = self._run(lid_query(self._powercfg))
        return parse_lid_state(output) if code == 0 else None

    def apply(self, ac: LidAction | None, dc: LidAction | None) -> list[str]:
        before = self._values() if self._keep else None
        failed = apply_lid_action(lambda argv: self._run(argv)[0], self._powercfg, ac, dc)
        if self._keep and before:
            scheme, old_ac, old_dc = before
            for side, old, action in (("ac", old_ac, ac), ("dc", old_dc, dc)):
                if action is not None and f"/set{side}valueindex" not in failed:
                    self._keep(scheme, side, old, LIDACTION_VALUES[action])
        return failed

    def _values(self) -> tuple[str, int, int] | None:
        try:
            code, output = self._run(lid_query(self._powercfg))
        except OSError:
            return None
        return parse_lid_values(output) if code == 0 else None
