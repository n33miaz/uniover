"""Os tipos do TV Livre: a falha do módulo, o estado da TV e os apps instalados."""

from dataclasses import dataclass


class LivreError(Exception):
    """Falha do módulo. `code` é estável (vai à API); `message` é seguro para a tela do dono."""

    def __init__(self, code: str, message: str, *, rejected: bool = False) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        # Recusa por regra (pedido que não deve ser repetido igual), em vez de falha do aparelho.
        self.rejected = rejected


@dataclass(frozen=True, slots=True)
class LivreApp:
    package: str
    factory: bool
    disabled: bool


@dataclass(frozen=True, slots=True)
class LivreState:
    """Corpo de `tv.livre.state.v1` (sem o `requestId` e o horário, que a mensagem acrescenta)."""

    supported: bool
    sdk: int | None
    installed: bool
    version: str | None
    is_home: bool
    factory_launcher: str | None
    disabled_packages: tuple[str, ...]
    apps: tuple[LivreApp, ...]
    # O nível do launcher instalado (o que ele sabe fazer); `None` sem o app ou sem resposta.
    launcher_level: int | None = None
