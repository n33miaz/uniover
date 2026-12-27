"""O módulo de tipos saído dos handlers: a superfície pública continua a mesma (os mesmos
objetos) e os envelopes de comando mantêm os campos e defaults com que a fila e o canal direto
contam."""

import pytest

from uniover_agent.core.tv import handler_types, handlers

MOVED = (
    "DEFAULT_LINK_SCHEMES",
    "KEY_BLOCKED",
    "POWER_IGNORED",
    "UNSUPPORTED",
    "LINK_SCHEME_BLOCKED",
    "INVALID_TARGET",
    "KEY_MAX_AGE_SECONDS",
    "KEY_STALLED_MAX_AGE_SECONDS",
    "KEY_COALESCE_AFTER_SECONDS",
    "AGENT_TIMEOUT",
    "CHANNEL_CLOSED",
    "PATH_DIRECT",
    "EXPIRED",
    "TimedKeyCommand",
    "ValidatedCommand",
    "PackageLauncher",
    "TvControl",
    "TvPowerOnControl",
    "TextEditor",
    "LoopElapsed",
)


@pytest.mark.parametrize("name", MOVED)
def test_handlers_still_reexport_the_moved_names(name: str) -> None:
    assert getattr(handlers, name) is getattr(handler_types, name)


def test_timed_key_command_keeps_the_wire_fields_and_defaults() -> None:
    command = handler_types.TimedKeyCommand("c1", "tv.key.v1", {"key": "VOL_UP"})
    assert command.id == "c1"
    assert command.type == "tv.key.v1"
    assert command.body == {"key": "VOL_UP"}
    assert command.received_at == 0.0
    assert command.is_latest is None
    assert command.sent_age is None
    assert command.is_valid is None
    assert command.path is None
    assert command.received_ns == 0


def test_validated_command_defaults_to_no_validity_check() -> None:
    command = handler_types.ValidatedCommand("c2", "tv.text.v1", {"text": "oi"})
    assert command.is_valid is None


def test_default_link_schemes_exclude_intent() -> None:
    assert handler_types.DEFAULT_LINK_SCHEMES == frozenset(
        {"https", "http", "market", "vnd.youtube"}
    )
