"""Test that log lines distinguish the source of TV mode observations."""

import logging
from uniover_agent.adapters.fakes import FakeClock, FakeTvRemote
from uniover_agent.core import TvSessionManager
from uniover_agent.core.tv.presence import TvPresenceSource


class StandbyRemote(FakeTvRemote):
    @property
    def power_mode(self):
        return "standby"


class OffRemote(FakeTvRemote):
    @property
    def power_mode(self):
        return "off"


def test_rest_probe_source(caplog):
    """REST probe should log with PROBE source."""
    clock = FakeClock()
    remote = FakeTvRemote()
    manager = TvSessionManager(clock, remote)
    
    with caplog.at_level(logging.DEBUG, logger="uniover_agent.core.tv.presence"):
        manager.note_probe("off")
    
    # Check that the log contains the source
    assert len(caplog.records) == 1
    record = caplog.records[0]
    assert "source=probe" in record.message
    assert "a TV informou que está desligada" in record.message


def test_control_channel_source(caplog):
    """Control channel (driver with power_mode) should log with CONTROL_CHANNEL source."""
    clock = FakeClock()
    remote = StandbyRemote()
    manager = TvSessionManager(clock, remote)
    
    with caplog.at_level(logging.DEBUG, logger="uniover_agent.core.tv.presence"):
        import asyncio
        asyncio.run(manager.wake())
        remote.push_power(False)  # TV is off
    
    # Check that the log contains the source
    # The log should show CONTROL_CHANNEL source for standby/off from control channel
    assert any("source=control_channel" in record.message for record in caplog.records)
    assert any("a TV informou que está em standby" in record.message for record in caplog.records)


def test_adb_sleep_screen_source(caplog):
    """ADB sleep screen should log with ADB source."""
    clock = FakeClock()
    remote = FakeTvRemote()
    manager = TvSessionManager(clock, remote)
    
    with caplog.at_level(logging.DEBUG, logger="uniover_agent.core.tv.presence"):
        import asyncio
        asyncio.run(manager.wake())
        manager.sleep_screen_opened("com.test.app", 30)
    
    # Check that the log contains the source
    assert any("source=adb" in record.message for record in caplog.records)
    assert any("o Modo Dormir foi aberto pelo agente" in record.message for record in caplog.records)


def test_same_mode_different_sources_produce_distinguishable_logs(caplog):
    """Same mode (off/standby) from different sources should produce distinguishable log lines."""
    # Test REST probe 'off'
    clock1 = FakeClock()
    remote1 = FakeTvRemote()
    manager1 = TvSessionManager(clock1, remote1)
    
    with caplog.at_level(logging.DEBUG, logger="uniover_agent.core.tv.presence"):
        manager1.note_probe("off")
    
    probe_log = [r.message for r in caplog.records if "source=probe" in r.message]
    assert len(probe_log) == 1
    assert "a TV informou que está desligada" in probe_log[0]
    
    caplog.clear()
    
    # Test control channel 'off'
    clock2 = FakeClock()
    remote2 = OffRemote()
    manager2 = TvSessionManager(clock2, remote2)
    
    with caplog.at_level(logging.DEBUG, logger="uniover_agent.core.tv.presence"):
        import asyncio
        asyncio.run(manager2.wake())
        remote2.push_power(False)
    
    control_log = [r.message for r in caplog.records if "source=control_channel" in r.message]
    assert len(control_log) == 1
    assert "a TV informou que está desligada" in control_log[0]
    
    # The log lines should be distinguishable by source
    assert "source=probe" in probe_log[0]
    assert "source=control_channel" in control_log[0]