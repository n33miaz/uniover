"""Faixas extras do canal direto do PC: opt-in, vazio por padrão, validação estrita na leitura."""

import ipaddress
import logging
from pathlib import Path

import pytest

from uniover_agent.config import Settings, require_pc_direct_extra_ranges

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
def test_each_invalid_form_is_refused_and_opens_nothing(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, cidr: str
) -> None:
    monkeypatch.setenv(ENV, cidr)
    with caplog.at_level(logging.WARNING):
        assert require_pc_direct_extra_ranges(Settings()) == ()
    # Um registro claro, sem expor o endereço completo recusado.
    assert "recusada" in caplog.text
    assert cidr not in caplog.text


def test_a_refused_range_does_not_drop_the_valid_ones(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setenv(ENV, "8.8.8.0/24,100.64.0.0/10,0.0.0.0/0")
    with caplog.at_level(logging.WARNING):
        ranges = require_pc_direct_extra_ranges(Settings())
    assert ranges == (ipaddress.ip_network("100.64.0.0/10"),)
    assert "8.8.8.0/24" not in caplog.text
    assert "0.0.0.0/0" not in caplog.text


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
