import logging
from unittest.mock import Mock

import pytest

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.core.connection_outage import (
    LONG_OUTAGE_SECONDS,
    OUTAGE_SUMMARY_SECONDS,
    OutageLog,
)
from uniover_agent.core.diagnostics import DiagnosticsRecorder

# O registro do dono segue com o nome de sempre, embora o código more em outro arquivo.
LOGGER = "uniover_agent.core.connection"


def test_only_the_first_failure_is_info_until_the_connection_returns() -> None:
    outage = OutageLog(FakeClock(), None)
    assert not outage.active

    assert outage.note_loss("sem rede", established=False) == logging.INFO
    assert outage.active
    assert outage.note_loss("sem rede", established=False) == logging.DEBUG

    outage.note_recovery()
    assert not outage.active
    assert outage.note_loss("sem rede", established=False) == logging.INFO


def test_repeated_failures_are_summarized_once_per_interval(
    caplog: pytest.LogCaptureFixture,
) -> None:
    clock = FakeClock()
    outage = OutageLog(clock, None)
    with caplog.at_level(logging.INFO, logger=LOGGER):
        outage.note_loss("sem rede", established=False)
        clock.advance(OUTAGE_SUMMARY_SECONDS - 1)
        outage.note_loss("sem rede", established=False)
        assert caplog.records == []
        clock.advance(1)
        outage.note_loss("prazo", established=False)
        outage.note_loss("prazo", established=False)

    assert caplog.record_tuples == [
        (
            LOGGER,
            logging.INFO,
            "ainda sem conexão há 300 s (tentativas sem sucesso: 3; último status: prazo)",
        )
    ]


def test_each_unexpected_failure_is_traced_once_per_outage() -> None:
    outage = OutageLog(FakeClock(), None)
    outage.note_loss("ValueError", established=False)
    assert outage.first_trace("ValueError")
    assert not outage.first_trace("ValueError")
    assert outage.first_trace("KeyError")

    outage.note_recovery()
    outage.note_loss("ValueError", established=False)
    assert outage.first_trace("ValueError")


@pytest.mark.parametrize(
    ("seconds", "recorded"), [(LONG_OUTAGE_SECONDS - 1, False), (LONG_OUTAGE_SECONDS, True)]
)
def test_the_recovery_is_logged_and_only_a_long_outage_is_recorded(
    seconds: float, recorded: bool, caplog: pytest.LogCaptureFixture
) -> None:
    clock = FakeClock()
    recorder = Mock(spec=DiagnosticsRecorder)
    outage = OutageLog(clock, recorder)
    # A perda de uma conexão que estava de pé não conta como tentativa.
    outage.note_loss("caiu", established=True)
    clock.advance(seconds)
    with caplog.at_level(logging.INFO, logger=LOGGER):
        outage.note_recovery()
        outage.note_recovery()  # sem queda em curso: nada a dizer

    summary = (
        f"conexão restabelecida após {seconds:.0f} s de queda "
        "(tentativas sem sucesso: 0; último status: caiu)"
    )
    assert caplog.record_tuples == [(LOGGER, logging.INFO, summary)]
    if recorded:
        recorder.record.assert_called_once_with(
            "connection.outage_recovered", "warn", summary, component="connection"
        )
    else:
        recorder.record.assert_not_called()
