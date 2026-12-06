"""O volume lido do Windows que não é número finito vira erro de áudio claro."""

from collections.abc import Iterator
from contextlib import contextmanager

import pytest

from uniover_agent.adapters.pc_audio import WindowsPcAudio


class _Endpoint:
    def __init__(self, scalar: float) -> None:
        self.scalar = scalar

    def get_scalar(self) -> float:
        return self.scalar

    def set_scalar(self, value: float) -> None: ...

    def get_mute(self) -> bool:
        return False

    def set_mute(self, muted: bool) -> None: ...


@pytest.mark.parametrize("scalar", [float("nan"), float("inf"), float("-inf")])
def test_read_refuses_a_non_finite_scalar_with_a_clear_audio_error(scalar: float) -> None:
    closed: list[bool] = []

    @contextmanager
    def opener() -> Iterator[_Endpoint]:
        try:
            yield _Endpoint(scalar)
        finally:
            closed.append(True)

    with pytest.raises(OSError, match="volume inválido"):
        WindowsPcAudio(opener).read()
    assert closed == [True]
