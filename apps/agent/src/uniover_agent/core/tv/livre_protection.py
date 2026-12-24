"""Packages the free TV module never disables, whatever the owner asks for."""

from typing import Final

from uniover_agent.core.tv.cleanup import PROTECTED_PACKAGES, PROTECTED_PREFIXES

# Na TV TCL, o gerenciador de teclas envia o POWER a este app de TV ao vivo: sem ele (desinstalado
# para o usuário 0 por um debloat antigo) a TV não desliga pela tecla física nem pelo controle.
TCL_TV_PACKAGE: Final = "com.tcl.tv"

# Além dos pacotes que o fechamento de apps já protege: peças sem as quais instalar, conceder
# permissão ou parear um controle Bluetooth deixa de funcionar.
EXTRA_PROTECTED: Final = frozenset(
    {
        "com.android.shell",
        "com.android.packageinstaller",
        "com.google.android.packageinstaller",
        "com.android.permissioncontroller",
        "com.google.android.permissioncontroller",
        "com.android.keychain",
        "com.android.certinstaller",
        "com.android.inputdevices",
    }
)
PROTECTED_DISABLE_PREFIXES: Final = (*PROTECTED_PREFIXES, "com.android.bluetooth")
PROTECTED_DISABLE_FRAGMENTS: Final = ("remote",)


def is_protected_for_disable(package: str, live: frozenset[str]) -> bool:
    """Pacote que `pm disable-user` nunca toca. `live` são os lidos da TV agora.

    Regra própria (e não a do fechamento de apps): aquela protege tudo que não é "app de uso",
    o que recusaria justamente os apps de fábrica que o dono quer desativar.
    """
    if (
        package in live
        or package in PROTECTED_PACKAGES
        or package in EXTRA_PROTECTED
        or package == TCL_TV_PACKAGE
    ):
        return True
    lowered = package.lower()
    return lowered.startswith(PROTECTED_DISABLE_PREFIXES) or any(
        fragment in lowered for fragment in PROTECTED_DISABLE_FRAGMENTS
    )
