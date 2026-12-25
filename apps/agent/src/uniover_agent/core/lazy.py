"""Pacotes que só carregam o que oferecem quando alguém pede.

Python carrega o `__init__` de um pacote antes de qualquer submódulo dele. Com os nomes todos ali, a
bandeja, que usa dois ou três submódulos, carregava os contratos, a TV e o controle do PC.
"""

import importlib
from collections.abc import Callable
from importlib.util import find_spec
from typing import Any


def names_from_exports(package: str) -> Callable[[str], Any]:
    """O `__getattr__` de `package`: os nomes vêm de `<package>.exports`, no primeiro pedido."""

    def get(name: str) -> Any:
        # Um submódulo não é nome oferecido: o próprio `import` o carrega, sem o resto do pacote.
        if name.startswith("_") or find_spec(f"{package}.{name}") is not None:
            raise AttributeError(f"module {package!r} has no attribute {name!r}")
        return getattr(importlib.import_module(f"{package}.exports"), name)

    return get
