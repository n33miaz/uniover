"""O token de presença devolvido pela API precisa casar com o formato inteiro, sem sobras."""

import httpx
import pytest

from uniover_agent.adapters.presence_http import HttpPresenceTokenApi
from uniover_agent.ports.presence import PresenceApiError

AGENT_ID = "11111111-1111-4111-8111-111111111111"
TOKEN = "uo_prs_" + "a" * 43


def api_answering(token: str) -> HttpPresenceTokenApi:
    transport = httpx.MockTransport(lambda _: httpx.Response(200, json={"token": token}))
    return HttpPresenceTokenApi("http://api.teste", AGENT_ID, transport)


async def test_issue_accepts_a_well_formed_token() -> None:
    assert await api_answering(TOKEN).issue("uo_dev_x") == TOKEN


@pytest.mark.parametrize("suffix", ["\n", "\r\n", " ", "\n\n"])
async def test_issue_refuses_a_token_followed_by_a_trailing_character(suffix: str) -> None:
    with pytest.raises(PresenceApiError):
        await api_answering(TOKEN + suffix).issue("uo_dev_x")
