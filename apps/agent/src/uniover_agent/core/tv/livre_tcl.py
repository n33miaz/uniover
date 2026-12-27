"""O reparo do app de TV ao vivo da TCL, sem o qual a TV não desliga pelo controle."""

import logging
from typing import Final, NamedTuple

from uniover_agent.core.tv.livre_protection import TCL_TV_PACKAGE
from uniover_agent.ports import AdbError
from uniover_agent.ports.tv_livre import TvLivreAdb

_log = logging.getLogger("uniover_agent.core.tv.livre")

_TCL_BRAND: Final = "tcl"
_TCL_MISSING_NOTICE: Final = (
    "O app de TV ao vivo da TCL estava removido e a TV não desligava pelo controle. "
    "Restaurei o pacote com.tcl.tv; não o remova de novo."
)
_TCL_FAILED_NOTICE: Final = (
    "O app de TV ao vivo da TCL (com.tcl.tv) está removido e não consegui restaurá-lo: "
    "a TV pode não desligar pelo controle."
)


class TclNotice(NamedTuple):
    """O aviso para o dono; `is_failure` diz que o pacote não voltou."""

    text: str
    is_failure: bool


async def _is_tcl(adb: TvLivreAdb) -> bool:
    """Fabricante ou marca TCL (qual dos dois diz TCL varia por modelo)."""
    for prop in ("ro.product.manufacturer", "ro.product.brand"):
        result = await adb.shell(f"getprop {prop}")
        if result.ok and _TCL_BRAND in result.text.lower():
            return True
    return False


async def ensure_tcl_tv_package(adb: TvLivreAdb) -> TclNotice | None:
    """Na TV TCL, devolve o `com.tcl.tv` se ele foi removido; é melhor esforço e nunca falha.

    A instalação do TV Livre já terminou: um problema aqui só vira aviso para o dono.
    """
    try:
        if not await _is_tcl(adb):
            return None
        listed = await adb.shell(f"pm list packages --user 0 {TCL_TV_PACKAGE}")
        lines = {line.strip() for line in listed.text.splitlines()}
        if listed.ok and f"package:{TCL_TV_PACKAGE}" in lines:
            return None
        _log.warning("TV Livre: %s ausente na TV TCL; restaurando", TCL_TV_PACKAGE)
        restored = await adb.shell(f"cmd package install-existing {TCL_TV_PACKAGE}")
        if restored.ok and "installed for user" in restored.text:
            return TclNotice(_TCL_MISSING_NOTICE, is_failure=False)
        _log.warning("TV Livre: não consegui restaurar %s", TCL_TV_PACKAGE)
    except AdbError, OSError:
        _log.warning("TV Livre: falha ao conferir %s", TCL_TV_PACKAGE, exc_info=True)
    return TclNotice(_TCL_FAILED_NOTICE, is_failure=True)
