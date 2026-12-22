"""Confere na ACL do Windows que só o SYSTEM e os Administradores podem alterar um arquivo.

Mais estrita que a conferência do script elevado (`presence_elevation`), de quem usa a leitura: aqui
nem a conta do usuário nem o TrustedInstaller valem: o arquivo só nasce do passo com elevação.
"""

from pathlib import Path
from typing import Final

from uniover_agent.adapters import presence_elevation as acl

_TRUSTED: Final = frozenset({acl._SYSTEM, acl._ADMINS})


class AdminFileGuard:
    """Implementa `FileGuard`."""

    def refusal(self, path: Path) -> str | None:
        security = acl._read_security(path)
        if security.reparse:
            return "é um link"
        if security.owner not in _TRUSTED:
            return f"tem como dono outra conta ({security.owner})"
        for sid, mask in security.grants:
            if sid not in _TRUSTED and mask & acl._WRITE_RIGHTS:
                return f"pode ser alterado por {sid} (direitos {mask:#x})"
        return None
