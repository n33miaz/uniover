"""Samsung Tizen: composition, configuration and pairing."""

import asyncio
import logging
import time

import pytest
from samsungtvws import SamsungTVWS

from uniover_agent.adapters import tv_samsung_pairing as samsung_pairing
from uniover_agent.adapters.fakes import FakeClock, FakeSecretStore, FakeTransport
from uniover_agent.adapters.tv_samsung import (
    SAMSUNG_OPTIONAL_KEYS,
    SamsungTvDriver,
)
from uniover_agent.adapters.tv_samsung_pairing import (
    SAMSUNG_PAIR_TIMEOUT_SECONDS,
    _pairing_factory,
    pair_samsung_tv,
)
from uniover_agent.composition import tv as tv_module
from uniover_agent.composition.samsung_tokens import samsung_token_name
from uniover_agent.composition.tv import build_tv, tv_pair
from uniover_agent.config import Settings
from uniover_agent.core import (
    Command,
    EnvelopeFactory,
    EnvelopeGate,
    ResultStatus,
    SamsungMaintenanceScheduler,
)
from uniover_agent.core.tv.handlers import unsupported_handler
from uniover_agent.core.tv.prompt_lease import PromptGuard

from .support import AGENT_ID
from .support_tv_samsung import (
    FakeSamsungClient,
    factory,
    power_on,
)


async def test_cleanup_is_explicitly_unsupported() -> None:
    cleanup = unsupported_handler("a TV Samsung não suporta limpeza por ADB")
    cleanup_result = await cleanup(Command("c", "tv.cleanup.v1", {"requestId": "x"}))
    assert (cleanup_result.status, cleanup_result.code) == (ResultStatus.REJECTED, "unsupported")


def test_samsung_configuration_selects_its_capabilities_without_adb(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    client = FakeSamsungClient()
    remote = SamsungTvDriver(
        "192.168.0.11", "token-secreto", "UniOver", factory=factory(client), fetch_power=power_on
    )
    monkeypatch.setattr(tv_module, "SamsungTvDriver", lambda *_args, **_kwargs: remote)
    secrets = FakeSecretStore()
    secrets.set(samsung_token_name("sala"), "token-secreto")
    settings = Settings(tv_kind="samsung", tv_host="192.168.0.11", tv_name="sala")
    clock = FakeClock()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
    setup = build_tv(
        settings,
        clock,
        FakeTransport(),
        envelopes,
        secrets,
    )
    assert setup is not None
    expected = (
        [
            "tv.remote",
            "tv.kind.samsung",
            "tv.power.off.v1",
            "tv.power.on.v1",
            "tv.permission.v1",
            "tv.maintenance.v1",
            "tv.text.v1",
            "tv.key.v3",
        ]
        + [f"tv.key.{key}" for key in SAMSUNG_OPTIONAL_KEYS]
        + ["tv.permission.lease.v1", "tv.discovery.v1", "tv.select.v1"]
        + ["tv.power.on.target.v1", "tv.power.off.target.v1", "tv.target.v1"]
    )
    assert setup.capabilities == expected
    assert envelopes.hello("0.1.0", tuple(setup.capabilities))["body"]["capabilities"] == expected
    assert "tv.key.v3" in setup.handlers
    assert "tv.cleanup.v1" in setup.handlers
    # A Samsung recebe só a preferência da manutenção por REST (`tv.maintenance.v1`); a limpeza
    # automática do Android (`tv.cleanup.automatic.v1`) continua sendo só dele.
    assert "tv.cleanup.config.v1" in setup.handlers
    assert "tv.cleanup.automatic.v1" not in setup.capabilities
    assert "tv.light-settings.v1" not in setup.capabilities
    assert "tv.focus-closes-background.v1" not in setup.capabilities  # fechar apps é só Android
    # Abrir Rede e Configurações é uma tela do Android pelo ADB: a Samsung não tem o canal.
    assert "tv.settings.open.v1" not in setup.capabilities
    assert "tv.settings.open.v1" not in setup.handlers
    assert setup.text is None
    assert "token-secreto" not in caplog.text

    # Sem o campo (API antiga) a manutenção fica parada; com ele, o valor desta TV manda.
    scheduler = setup.cleanup_scheduler
    assert isinstance(scheduler, SamsungMaintenanceScheduler)
    configure = setup.handlers["tv.cleanup.config.v1"]
    legacy = {"lightEnabled": True, "deepEnabled": True, "deepThresholdMb": 160}
    configured = asyncio.run(configure(Command("c1", "tv.cleanup.config.v1", legacy)))
    assert configured.status == ResultStatus.OK
    assert scheduler.enabled is False
    asyncio.run(
        configure(Command("c2", "tv.cleanup.config.v1", {**legacy, "maintenanceEnabled": True}))
    )
    assert scheduler.enabled is True
    asyncio.run(
        configure(Command("c3", "tv.cleanup.config.v1", {**legacy, "maintenanceEnabled": False}))
    )
    assert scheduler.enabled is False


def test_tv_kind_reads_the_environment_and_defaults_to_android(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert Settings().tv_kind == "android"
    monkeypatch.setenv("UNIOVER_TV_KIND", "samsung")
    assert Settings().tv_kind == "samsung"
    monkeypatch.setenv("UNIOVER_TV_SAMSUNG_APPS", "meu.app, 123456")
    assert Settings().tv_samsung_apps == ["meu.app", "123456"]

    monkeypatch.setenv("UNIOVER_TV_SAMSUNG_APPS", ",".join(str(100000 + n) for n in range(32)))
    assert len(Settings().tv_samsung_apps) == 32
    monkeypatch.setenv("UNIOVER_TV_SAMSUNG_APPS", ",".join(str(100000 + n) for n in range(33)))
    with pytest.raises(ValueError, match="no máximo 32"):
        Settings()


async def test_samsung_link_launch_is_explicitly_unsupported(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = FakeSamsungClient()
    remote = SamsungTvDriver(
        "192.168.0.11", "token-secreto", "UniOver", factory=factory(client), fetch_power=power_on
    )
    monkeypatch.setattr(tv_module, "SamsungTvDriver", lambda *_args, **_kwargs: remote)
    secrets = FakeSecretStore()
    secrets.set(samsung_token_name("sala"), "token-secreto")
    clock = FakeClock()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
    setup = build_tv(
        Settings(tv_kind="samsung", tv_host="192.168.0.11", tv_name="sala"),
        clock,
        FakeTransport(),
        envelopes,
        secrets,
    )
    assert setup is not None
    result = await setup.handlers["tv.app.launch.v1"](
        Command("link", "tv.app.launch.v1", {"target": {"kind": "link", "value": "https://a.test"}})
    )
    assert (result.status, result.code) == (ResultStatus.REJECTED, "unsupported")


async def test_samsung_pair_command_asks_nothing_on_the_tv(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    async def never(*_args: object, **_kwargs: object) -> str:
        raise AssertionError("only the phone makes the TV ask")

    monkeypatch.setattr(tv_module, "pair_samsung_tv", never)
    store = FakeSecretStore()
    store.set("samsung:sala", "token-secreto")
    with caplog.at_level(logging.DEBUG):
        assert await tv_pair(Settings(), "192.168.0.11", "sala", "samsung", store) == 0
    captured = capsys.readouterr()
    assert "celular" in captured.out
    assert "token-secreto" not in captured.out
    assert "token-secreto" not in captured.err
    assert "token-secreto" not in caplog.text


async def test_samsung_pair_does_not_wait_for_a_slow_close(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    class SlowCloseClient(FakeSamsungClient):
        def close(self) -> None:
            time.sleep(0.1)
            super().close()

    client = SlowCloseClient()
    monkeypatch.setattr(samsung_pairing, "SAMSUNG_CLOSE_TIMEOUT_SECONDS", 0.01)
    started = time.monotonic()
    with caplog.at_level(logging.WARNING):
        result = await pair_samsung_tv(
            "192.168.0.11", "UniOver", guard=PromptGuard.at_terminal(), factory=factory(client)
        )
    assert result == "token-novo"
    assert time.monotonic() - started < 0.08
    assert "falha ao fechar o canal Samsung depois do pareamento" in caplog.text
    assert "token-novo" not in caplog.text
    await asyncio.sleep(0.11)
    assert client.closes == 1


def test_pairing_waits_for_the_accept_on_the_tv() -> None:
    # A TV só responde depois do aceite: o socket do pareamento não pode usar os 5 s do controle.
    client = _pairing_factory("192.168.0.11", None, "UniOver")

    assert isinstance(client, SamsungTVWS)
    assert client.timeout == SAMSUNG_PAIR_TIMEOUT_SECONDS
