"""Faixas extras do canal direto do PC: opt-in, vazio por padrão, validadas ao iniciar."""

import ipaddress
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from pydantic import ValidationError

from uniover_agent.composition.tv import samsung_cert_check
from uniover_agent.config import ConfigError, Settings, require_pc_direct_extra_ranges
from uniover_agent.main import InvalidSettingsError, _load_settings

ENV = "UNIOVER_PC_DIRECT_EXTRA_RANGES"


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


def test_automatic_updates_swap_at_most_once_a_day_by_default(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    name = "UNIOVER_UPDATE_MIN_INTERVAL_SECONDS"
    monkeypatch.delenv(name, raising=False)
    assert Settings().update_min_interval_seconds == 86_400
    monkeypatch.setenv(name, "0")
    assert Settings().update_min_interval_seconds == 0
    monkeypatch.setenv(name, "-1")
    with pytest.raises(ValidationError):
        Settings()
