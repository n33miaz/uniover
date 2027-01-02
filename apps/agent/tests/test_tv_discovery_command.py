"""The `tv-find` command."""

import tomllib
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.tv_discovery import (
    DiscoveredTv,
)
from uniover_agent.composition import tv as tv_module
from uniover_agent.composition.system import EXIT_FAILURE, EXIT_OK
from uniover_agent.composition.tv import tv_find
from uniover_agent.main import main

# --- comando `tv-find` ----------------------------------------------------------------------

SAMSUNG = DiscoveredTv("192.168.0.20", "samsung", ("duid-1", "AA:BB:CC:DD:EE:01"), "[TV] Sala")
ANDROID = DiscoveredTv("192.168.0.40", "android", ("AA:BB:CC:00:00:09",))


def finder(*tvs: DiscoveredTv) -> Any:
    async def find(kind: str | None) -> list[DiscoveredTv]:
        return [tv for tv in tvs if kind is None or tv.kind == kind]

    return find


def seed(path: Path, text: str) -> None:
    path.write_text(text, encoding="utf-8")


def exists(path: Path) -> bool:
    return path.exists()


def saved(isolated_env: Path) -> dict[str, Any]:
    return tomllib.loads(isolated_env.read_text(encoding="utf-8"))


async def test_tv_find_with_one_tv_saves_kind_host_and_id_without_asking(
    isolated_env: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    seed(isolated_env, 'api_url = "https://a.test"\ntv_cleanup_keep = ["com.x.y"]\n')
    assert await tv_find(find=finder(SAMSUNG)) == EXIT_OK
    assert saved(isolated_env) == {
        "api_url": "https://a.test",
        "tv_cleanup_keep": ["com.x.y"],
        "tv_kind": "samsung",
        "tv_host": "192.168.0.20",
        "tv_id_hint": "duid-1",
        "tv_mac": "AA:BB:CC:DD:EE:01",
    }
    assert "TV encontrada: Samsung [TV] Sala em 192.168.0.20" in capsys.readouterr().out


async def test_tv_find_with_none_fails_with_a_clear_message(
    isolated_env: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert await tv_find(find=finder()) == EXIT_FAILURE
    assert "Não encontrei nenhuma TV" in capsys.readouterr().err
    assert not exists(isolated_env)


async def test_tv_find_asks_which_when_there_are_several(isolated_env: Path) -> None:
    prompts: list[str] = []

    async def ask(prompt: str) -> str:
        prompts.append(prompt)
        return "2"

    assert await tv_find(find=finder(SAMSUNG, ANDROID), ask=ask, interactive=True) == EXIT_OK
    assert saved(isolated_env)["tv_host"] == "192.168.0.40"
    assert prompts == ["Qual é a sua? (1-2): "]


@pytest.mark.parametrize("answer", ["", "0", "3", "abc"])
async def test_tv_find_rejects_an_invalid_choice(isolated_env: Path, answer: str) -> None:
    async def ask(prompt: str) -> str:
        return answer

    assert await tv_find(find=finder(SAMSUNG, ANDROID), ask=ask, interactive=True) == EXIT_FAILURE
    assert not exists(isolated_env)


async def test_tv_find_never_blocks_on_input_without_a_terminal(
    isolated_env: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    async def ask(prompt: str) -> str:
        raise AssertionError("não deveria perguntar")

    code = await tv_find(find=finder(SAMSUNG, ANDROID), ask=ask, interactive=False)
    assert code == EXIT_FAILURE
    assert "mais de uma TV" in capsys.readouterr().err


async def test_tv_find_kind_filter_narrows_the_search(isolated_env: Path) -> None:
    assert await tv_find("android", find=finder(SAMSUNG, ANDROID)) == EXIT_OK
    assert saved(isolated_env)["tv_kind"] == "android"


async def test_a_tv_without_id_warns_and_clears_the_old_hint(
    isolated_env: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    seed(isolated_env, 'tv_id_hint = "velho"\n')
    assert await tv_find(find=finder(DiscoveredTv("192.168.0.77", "android"))) == EXIT_OK
    assert "tv_id_hint" not in saved(isolated_env)
    assert "não informa um identificador" in capsys.readouterr().out


def test_tv_find_is_a_command_line_subcommand(
    monkeypatch: pytest.MonkeyPatch, isolated_env: Path
) -> None:
    async def find(kind: str | None) -> list[DiscoveredTv]:
        return [ANDROID]

    monkeypatch.setattr(tv_module, "find_tvs", find)
    assert main(["tv-find", "--kind", "android"]) == EXIT_OK
    assert saved(isolated_env)["tv_host"] == "192.168.0.40"
