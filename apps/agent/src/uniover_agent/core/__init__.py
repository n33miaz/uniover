"""Casos de uso, sem rede nem biblioteca de aparelho.

Os nomes vêm de `exports` só quando alguém pede um: importar um submódulo não carrega o resto.
"""

from typing import TYPE_CHECKING

from uniover_agent.core.lazy import names_from_exports

if TYPE_CHECKING:
    from uniover_agent.core.exports import *  # noqa: F403 - os mesmos nomes, para os tipos
else:
    __getattr__ = names_from_exports(__name__)
