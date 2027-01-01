"""Shared setup of the screen tray tests."""

import sys
from collections.abc import Iterator
from contextlib import contextmanager

import pytest

from uniover_agent.adapters import pc_screen_presence

windows_only = pytest.mark.skipif(sys.platform != "win32", reason="objetos nomeados do Windows")
WORKER = "uniover_agent.adapters.pc_screen_worker"


@contextmanager
def held_viewing_reader() -> Iterator[None]:
    """Um leitor concorrente (a bandeja) com o mapeamento da visualização aberto, que o mantém vivo
    depois de o processo da tela o fechar."""
    kernel = pc_screen_presence._kernel()
    reader = kernel.OpenFileMappingW(
        pc_screen_presence._FILE_MAP_READ, False, f"{pc_screen_presence._namespace()}.Viewing"
    )
    assert reader
    try:
        yield
    finally:
        kernel.CloseHandle(reader)
