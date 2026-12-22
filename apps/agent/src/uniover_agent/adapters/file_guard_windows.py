"""Confere na ACL do Windows que só o SYSTEM e os Administradores podem alterar um arquivo.

Usa o mesmo percurso do script elevado (`presence_elevation.path_refusal`) com contas mais estritas:
no arquivo e na pasta dele, nem a conta do usuário nem o TrustedInstaller valem, porque os dois só
nascem do passo com elevação. Nas pastas acima (a raiz do disco é do TrustedInstaller) qualquer
conta pode criar algo novo, como num Windows normal, mas não trocar o que já está lá. Nenhum nível
pode ser link.
"""

from pathlib import Path
from typing import Final

from uniover_agent.adapters import presence_elevation as acl

_TRUSTED: Final = frozenset({acl._SYSTEM, acl._ADMINS})
_OWN: Final = acl.PathRule(_TRUSTED, acl._WRITE_RIGHTS)
_ABOVE: Final = acl.PathRule(_TRUSTED | {acl._TRUSTED_INSTALLER}, acl._SWAP_RIGHTS)


class AdminFileGuard:
    """Implementa `FileGuard`."""

    def refusal(self, path: Path) -> str | None:
        return acl.path_refusal(path, (_OWN, _OWN, _ABOVE))
