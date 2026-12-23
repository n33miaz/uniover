"""A admissão na partida: quem é consultado, em que ordem, e o código de saída de cada recusa."""

import pytest

from uniover_agent.adapters.single_instance import ALREADY_RUNNING_MESSAGE, EXIT_ALREADY_RUNNING
from uniover_agent.composition.connection_handover import admit
from uniover_agent.composition.system import EXIT_HANDOVER_UNSUPPORTED

LISTED = frozenset({"agent.handover.v1"})


@pytest.mark.parametrize(
    ("handover", "enabled", "listed", "identity_free", "expected", "asked"),
    [
        (True, False, LISTED, True, EXIT_HANDOVER_UNSUPPORTED, []),
        (True, True, None, True, EXIT_HANDOVER_UNSUPPORTED, ["api"]),
        (True, True, LISTED, False, LISTED, ["api"]),
        (False, True, LISTED, True, frozenset(), ["identity"]),
        (False, True, LISTED, False, EXIT_ALREADY_RUNNING, ["identity"]),
    ],
)
async def test_admission_asks_only_what_the_start_needs(  # noqa: PLR0913, PLR0917
    handover: bool,
    enabled: bool,
    listed: frozenset[str] | None,
    identity_free: bool,
    expected: frozenset[str] | int,
    asked: list[str],
    capsys: pytest.CaptureFixture[str],
) -> None:
    calls: list[str] = []

    async def probe() -> frozenset[str] | None:
        calls.append("api")
        return listed

    def take_identity(agent_id: str) -> bool:
        assert agent_id == "pc"
        calls.append("identity")
        return identity_free

    admitted = await admit(
        "pc", handover=handover, enabled=enabled, probe=probe, take_identity=take_identity
    )
    assert admitted == expected
    assert calls == asked
    refused = expected == EXIT_ALREADY_RUNNING
    assert (ALREADY_RUNNING_MESSAGE in capsys.readouterr().err) is refused
