"""Faixas extras do canal direto do PC: opt-in, vazio por padrão, validadas ao iniciar."""

import ipaddress
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest
from pydantic import ValidationError

from uniover_agent.composition.tv import samsung_cert_check
from uniover_agent.config import ConfigError, Settings, require_pc_direct_extra_ranges
from uniover_agent.main import InvalidSettingsError, _load_settings

ENV = "UNIOVER_PC_DIRECT_EXTRA_RANGES"


def test_ice_servers_default_to_empty() -> None:
    assert Settings().pc_direct_ice_servers == []


def test_ice_server_settings_keep_session_values_private(monkeypatch: pytest.MonkeyPatch) -> None:
    username, credential = str(uuid4()), str(uuid4())
    urls = ["turn:relay.example:3478?transport=udp", "turns:relay.example:443?transport=tcp"]
    entries = [
        {"urls": ["stun:ice.example", "stuns:ice.example:5349"]},
        {"urls": urls, "username": username, "credential": credential},
    ]
    monkeypatch.setenv("UNIOVER_PC_DIRECT_ICE_SERVERS", json.dumps(entries))
    settings = Settings()
    relay = settings.pc_direct_ice_servers[1]
    assert relay.urls == tuple(urls)
    assert relay.username and relay.username.get_secret_value() == username
    assert relay.credential and relay.credential.get_secret_value() == credential
    for private in [*urls, username, credential]:
        assert private not in repr(settings) + repr(relay) + settings.model_dump_json()


@pytest.mark.parametrize(
    "bad",
    [
        {"urls": "https://private.example"},
        {"urls": "turn::3478"},
        {"urls": "stun:999.2.3.4"},
        {"urls": "turn:user@private.example"},
        {"urls": "turns:private.example:65536"},
        {"urls": "stun:private.example/path"},
        {"urls": "stun:[2001:db8::1]"},
        {"urls": []},
        {"urls": ["stun:valid.example", 17]},
        {"urls": "turn:private.example", "username": 12},
        {"urls": "turn:private.example", "credential": None},
        {"invalid-private-field": 0},
    ],
)
def test_invalid_ice_server_fails_closed_without_values(
    bad: dict[str, Any], monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    username, credential = str(uuid4()), str(uuid4())
    entries = [
        {"urls": "turn:private.example", "username": username, "credential": credential},
        bad,
    ]
    monkeypatch.setenv("UNIOVER_PC_DIRECT_ICE_SERVERS", json.dumps(entries))
    with pytest.raises(InvalidSettingsError) as error:
        _load_settings()
    with pytest.raises(ValidationError) as raw:
        Settings()
    message = str(error.value) + str(raw.value) + caplog.text
    assert "pc_direct_ice_servers" in message
    # `private` also covers the refused https entry; pydantic adds its own docs address.
    for private in ("private", "stun:", "turn:", username, credential):
        assert private not in message


def test_a_configured_ice_server_stops_the_startup_without_values(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from uniover_agent.composition import connection  # noqa: PLC0415
    from uniover_agent.composition.system import EXIT_FAILURE  # noqa: PLC0415
    from uniover_agent.main import main  # noqa: PLC0415

    started: list[str] = []

    async def fake_run(*_args: object, **_kwargs: object) -> int:
        started.append("run")
        return 0

    url, username, credential = "turn:relay.example:3478", str(uuid4()), str(uuid4())
    entry = {"urls": url, "username": username, "credential": credential}
    monkeypatch.setattr(connection, "run", fake_run)
    monkeypatch.setenv("UNIOVER_PC_DIRECT_ICE_SERVERS", json.dumps([entry]))

    with pytest.raises(InvalidSettingsError) as refused:
        _load_settings()
    assert refused.value.fields == ("pc_direct_ice_servers",)
    assert main(["run"]) == EXIT_FAILURE
    assert started == []
    message = capsys.readouterr().err
    assert "UNIOVER_PC_DIRECT_ICE_SERVERS" in message
    assert "deixe vazio" in message
    for private in (url, username, credential):
        assert private not in message + str(refused.value)


def test_an_empty_ice_server_list_still_starts(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("UNIOVER_PC_DIRECT_ICE_SERVERS", "[]")
    assert _load_settings().pc_direct_ice_servers == []


def test_without_the_setting_nothing_changes(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(ENV, raising=False)
    settings = Settings()
    assert settings.pc_direct_extra_ranges == []
    assert require_pc_direct_extra_ranges(settings) == ()


@pytest.mark.parametrize(
    "cidr",
    ["100.64.0.0/10", "100.100.0.0/16", "192.168.50.0/24", "fd00::/8", "fd12:3456::/48"],
)
def test_a_valid_extra_range_is_accepted(monkeypatch: pytest.MonkeyPatch, cidr: str) -> None:
    monkeypatch.setenv(ENV, cidr)
    assert require_pc_direct_extra_ranges(Settings()) == (ipaddress.ip_network(cidr),)


@pytest.mark.parametrize(
    "cidr",
    [
        "não é um cidr",  # valor inválido
        "100.64.0.0/33",  # prefixo impossível
        "100.64.0.5/10",  # bits de host no CIDR (leitura estrita)
        "8.8.8.0/24",  # faixa pública
        "203.0.113.0/24",  # faixa pública
        "10.0.0.0/8",  # mais ampla que o /10 do CGNAT
        "100.64.0.0/9",  # mais ampla que o /10 do CGNAT
        "0.0.0.0/0",  # a internet inteira
        "2001:db8::/32",  # IPv6 fora de ULA
        "::/0",  # a internet inteira (IPv6)
    ],
)
def test_each_invalid_form_stops_the_startup(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], cidr: str
) -> None:
    monkeypatch.setenv(ENV, cidr)
    # Nem o erro cru do pydantic leva o valor (a bandeja registra o rastro completo).
    with pytest.raises(ValidationError) as raw:
        Settings()
    assert cidr not in str(raw.value)
    # Na inicialização a recusa vira erro de configuração com o nome do campo, sem o valor recebido.
    with pytest.raises(InvalidSettingsError) as refused:
        _load_settings()
    assert refused.value.fields == ("pc_direct_extra_ranges",)
    assert cidr not in str(refused.value)
    assert cidr not in capsys.readouterr().err


def test_one_invalid_range_stops_the_startup_even_beside_valid_ones(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(ENV, "100.64.0.0/10,8.8.8.0/24")
    with pytest.raises(InvalidSettingsError) as refused:
        _load_settings()
    assert "8.8.8.0/24" not in str(refused.value)
    assert "100.64.0.0/10" not in str(refused.value)


def test_an_invalid_range_in_the_file_stops_the_startup(
    monkeypatch: pytest.MonkeyPatch, isolated_env: Path
) -> None:
    monkeypatch.delenv(ENV, raising=False)
    isolated_env.write_text('pc_direct_extra_ranges = ["0.0.0.0/0"]\n', encoding="utf-8")
    with pytest.raises(InvalidSettingsError):
        _load_settings()


def test_the_composition_check_also_refuses_an_invalid_range() -> None:
    # A montagem confere de novo (quem a chama sem `Settings`, como os testes de composição).
    settings: Any = SimpleNamespace(pc_direct_extra_ranges=["100.64.0.0/10", "8.8.8.0/24"])
    with pytest.raises(ConfigError) as refused:
        require_pc_direct_extra_ranges(settings)
    assert "8.8.8.0/24" not in str(refused.value)


def test_the_agent_still_refuses_to_start_with_an_invalid_range(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A bandeja sobe com a faixa recusada (issue #1065); o agente continua não subindo."""
    from uniover_agent.composition import connection  # noqa: PLC0415
    from uniover_agent.composition.system import EXIT_FAILURE  # noqa: PLC0415
    from uniover_agent.main import main  # noqa: PLC0415

    started: list[str] = []

    async def fake_run(*_args: object, **_kwargs: object) -> int:
        started.append("run")
        return 0

    monkeypatch.setattr(connection, "run", fake_run)
    monkeypatch.setenv(ENV, "8.8.8.0/24")

    assert main(["run"]) == EXIT_FAILURE
    assert started == []


def test_the_env_list_is_comma_separated(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(ENV, "100.64.0.0/10, fd00::/8")
    assert require_pc_direct_extra_ranges(Settings()) == (
        ipaddress.ip_network("100.64.0.0/10"),
        ipaddress.ip_network("fd00::/8"),
    )


def test_the_file_accepts_a_toml_list(monkeypatch: pytest.MonkeyPatch, isolated_env: Path) -> None:
    monkeypatch.delenv(ENV, raising=False)
    isolated_env.write_text('pc_direct_extra_ranges = ["100.64.0.0/10"]\n', encoding="utf-8")
    assert require_pc_direct_extra_ranges(Settings()) == (ipaddress.ip_network("100.64.0.0/10"),)


def test_the_env_wins_over_the_file(monkeypatch: pytest.MonkeyPatch, isolated_env: Path) -> None:
    isolated_env.write_text('pc_direct_extra_ranges = ["192.168.50.0/24"]\n', encoding="utf-8")
    monkeypatch.setenv(ENV, "100.64.0.0/10")
    assert require_pc_direct_extra_ranges(Settings()) == (ipaddress.ip_network("100.64.0.0/10"),)


CERT_CHECK_ENV = "UNIOVER_TV_SAMSUNG_CERT_CHECK"


def test_the_samsung_certificate_check_is_on_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(CERT_CHECK_ENV, raising=False)
    assert Settings().tv_samsung_cert_check is True
    assert samsung_cert_check(Settings())


def test_the_env_turns_the_samsung_certificate_check_off(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(CERT_CHECK_ENV, "0")
    assert not samsung_cert_check(Settings())


def test_the_samsung_inputs_are_off_until_turned_on(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("UNIOVER_TV_SAMSUNG_INPUTS", raising=False)
    assert Settings().tv_samsung_inputs is False
    monkeypatch.setenv("UNIOVER_TV_SAMSUNG_INPUTS", "1")
    assert Settings().tv_samsung_inputs is True


def test_the_file_turns_the_samsung_certificate_check_off(
    monkeypatch: pytest.MonkeyPatch, isolated_env: Path
) -> None:
    monkeypatch.delenv(CERT_CHECK_ENV, raising=False)
    isolated_env.write_text("tv_samsung_cert_check = false\n", encoding="utf-8")
    assert not samsung_cert_check(Settings())


def test_automatic_updates_wait_two_hours_after_a_swap_by_default(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    name = "UNIOVER_UPDATE_MIN_INTERVAL_SECONDS"
    monkeypatch.delenv(name, raising=False)
    assert Settings().update_min_interval_seconds == 7_200
    monkeypatch.setenv(name, "0")
    assert Settings().update_min_interval_seconds == 0
    monkeypatch.setenv(name, "-1")
    with pytest.raises(ValidationError):
        Settings()
