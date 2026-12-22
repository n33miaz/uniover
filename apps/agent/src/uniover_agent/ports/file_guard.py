"""Porta de quem pode escrever num arquivo em que o ajudante do desktop seguro confia."""

from pathlib import Path
from typing import Protocol


class FileGuard(Protocol):
    def refusal(self, path: Path) -> str | None:
        """Por que o arquivo não é confiável, ou `None` se só o SYSTEM e os Administradores
        conseguem alterá-lo. Levanta erro se não deu para ler as permissões."""
        ...
