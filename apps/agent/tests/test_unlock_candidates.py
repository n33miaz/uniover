"""The values this PC pins for the lock screen gate: asked with its own token and checked."""

import base64
import hashlib
import json
import logging
import re
from pathlib import Path
from typing import Any

import httpx
import pytest

from uniover_agent.adapters import secret_store_keyring
from uniover_agent.adapters import unlock_candidates as candidates
from uniover_agent.adapters.unlock_candidates import (
    LOCK_UP_TO_DATE,
    PinnedLock,
    UnlockCandidates,
    UnlockCandidatesError,
    UnlockSettings,
    fetch_candidates,
    load_candidates,
    lock_change,
    parse_candidates,
)

from .support import AGENT_ID, TOKEN

VECTORS = Path(__file__).parents[3] / "contracts/agent/secure-desktop/vectors/unlock-trust.v1.json"
KEYS = [base64.b64encode(bytes([value]) * 32).decode() for value in (7, 200, 9)]
SETTINGS = UnlockSettings(api_url="https://uniover.example/", agent_id=AGENT_ID)


async def ask(answer: httpx.Response | Exception) -> tuple[UnlockCandidates | None, httpx.Request]:
    seen: list[httpx.Request] = []

    def reply(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if isinstance(answer, Exception):
            raise answer
        return answer

    found = await fetch_candidates(SETTINGS, TOKEN, transport=httpx.MockTransport(reply))
    return found, seen[0]


async def test_the_agent_asks_for_its_own_values_with_its_own_token() -> None:
    found, request = await ask(httpx.Response(200, json={"device": "pc-casa", "keys": KEYS[:2]}))
    assert found == UnlockCandidates("pc-casa", (KEYS[0], KEYS[1]))
    assert request.method == "GET"
    assert (
        str(request.url)
        == f"https://uniover.example/api/v1/devices/agents/{AGENT_ID}/unlock-candidates"
    )
    assert request.headers["Authorization"] == f"Bearer {TOKEN}"


async def test_a_server_with_the_feature_off_offers_nothing() -> None:
    found, _ = await ask(httpx.Response(404))
    assert found is None


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(401),
        httpx.Response(302, headers={"Location": "https://other.example/"}),
        httpx.Response(503, text="secret-page"),
        httpx.Response(200, text="<html>secret-page</html>"),
        httpx.ConnectError("secret-page"),
    ],
)
async def test_any_other_answer_is_an_error_that_repeats_nothing(
    answer: httpx.Response | Exception,
) -> None:
    with pytest.raises(UnlockCandidatesError) as caught:
        await ask(answer)
    assert "secret-page" not in str(caught.value)


def test_the_shared_vectors_are_accepted() -> None:
    for vector in json.loads(VECTORS.read_text(encoding="utf-8"))["vectors"]:
        found = parse_candidates({"device": vector["device"], "keys": vector["keys"]})
        assert (found.device, list(found.keys)) == (vector["device"], vector["keys"])


@pytest.mark.parametrize(
    "data",
    [
        None,
        [],
        {"keys": KEYS[:1]},
        {"device": "pc-casa"},
        {"device": 7, "keys": KEYS[:1]},
        {"device": "PC Casa", "keys": KEYS[:1]},
        {"device": "pc-casa\n", "keys": KEYS[:1]},
        {"device": "-Lock", "keys": KEYS[:1]},
        {"device": "a" * 41, "keys": KEYS[:1]},
        {"device": "pc-casa", "keys": KEYS[0]},
        {"device": "pc-casa", "keys": []},
        {"device": "pc-casa", "keys": KEYS},
        {"device": "pc-casa", "keys": [None]},
        {"device": "pc-casa", "keys": [KEYS[0] + "\n"]},
        {"device": "pc-casa", "keys": [KEYS[0].rstrip("=")]},
        {"device": "pc-casa", "keys": ["não"]},
        {"device": "pc-casa", "keys": [base64.b64encode(b"x" * 31).decode()]},
        # The same 32 bytes in a second spelling: the unused bits of the last character are set.
        {"device": "pc-casa", "keys": [KEYS[0][:-2] + chr(ord(KEYS[0][-2]) + 1) + "="]},
    ],
)
def test_values_out_of_the_format_never_become_arguments(data: Any) -> None:
    with pytest.raises(UnlockCandidatesError):
        parse_candidates(data)


async def test_a_code_in_the_answer_is_neither_kept_nor_logged(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    body = {"device": "pc-casa", "keys": KEYS[:1], "code": "F1RR-8H6R-KZVK-EY10"}
    found, _ = await ask(httpx.Response(200, json=body))
    assert "F1RR" not in repr(found) + caplog.text
    assert TOKEN not in caplog.text


class Vault:
    token: str | None = TOKEN

    def get(self, name: str) -> str | None:
        assert name == AGENT_ID
        return self.token


async def test_an_unpaired_pc_never_calls_the_api(monkeypatch: pytest.MonkeyPatch) -> None:
    async def refuse(*_: object, **__: object) -> None:
        raise AssertionError("called the API")

    monkeypatch.setattr(candidates, "fetch_candidates", refuse)
    monkeypatch.setattr(secret_store_keyring, "KeyringSecretStore", Vault)
    monkeypatch.setattr(Vault, "token", None)
    for agent_id in ("", AGENT_ID):
        monkeypatch.setenv("UNIOVER_AGENT_ID", agent_id)
        with pytest.raises(UnlockCandidatesError, match="pareado"):
            await load_candidates()


async def test_a_refused_configuration_shows_none_of_its_content(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    config = tmp_path / "agent.toml"
    monkeypatch.setenv("UNIOVER_CONFIG_FILE", str(config))
    for text in ('secret-value = "', 'unlock_request_timeout_seconds = "secret-value"'):
        config.write_text(text, encoding="utf-8")
        with pytest.raises(UnlockCandidatesError) as caught:
            await load_candidates()
        assert "secret-value" not in str(caught.value)


def test_the_wait_is_a_setting_with_a_default(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    config = tmp_path / "agent.toml"
    monkeypatch.setenv("UNIOVER_CONFIG_FILE", str(config))
    assert UnlockSettings().unlock_request_timeout_seconds == 60
    config.write_text("unlock_request_timeout_seconds = 5", encoding="utf-8")
    assert UnlockSettings().unlock_request_timeout_seconds == 5


IDS = [hashlib.sha256(base64.b64decode(key)).hexdigest()[:16] for key in KEYS]
OFFERED = UnlockCandidates("pc-casa", (KEYS[0], KEYS[1]))


@pytest.mark.parametrize("device", ["pc-casa", None])  # None: a helper older than the field
@pytest.mark.parametrize("pinned", [IDS[:1], IDS[1:2], IDS[:2]])
def test_values_the_server_still_offers_ask_for_nothing(
    device: str | None, pinned: list[str]
) -> None:
    assert lock_change(PinnedLock(device, tuple(pinned)), OFFERED) == LOCK_UP_TO_DATE


def test_each_difference_has_a_name_of_its_own_that_repeats_no_value() -> None:
    changes = [
        lock_change(PinnedLock(device, tuple(keys)), OFFERED)
        for device, keys in (
            ("pc-velho", IDS[:1]),
            ("pc-antigo", IDS[:1]),
            ("pc-casa", IDS[2:]),
            (None, IDS[2:]),
            ("pc-velho", IDS[2:]),
        )
    ]
    assert changes[2] == changes[3]  # the same retired key, whatever the helper version
    assert len(set(changes)) == 4
    assert all(re.fullmatch("[0-9a-f]{64}", change) for change in changes)


def test_the_checks_are_settings_with_defaults(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    config = tmp_path / "agent.toml"
    monkeypatch.setenv("UNIOVER_CONFIG_FILE", str(config))
    settings = UnlockSettings()
    assert settings.unlock_check_start_seconds == 60
    assert settings.unlock_check_interval_seconds == 900
    config.write_text(
        "unlock_check_start_seconds = 5\nunlock_check_interval_seconds = 120", encoding="utf-8"
    )
    settings = UnlockSettings()
    assert settings.unlock_check_start_seconds == 5
    assert settings.unlock_check_interval_seconds == 120
