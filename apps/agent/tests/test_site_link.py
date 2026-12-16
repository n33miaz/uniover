"""O encontro local do instalador com a página já com a conta aberta: só ela consegue ligar o PC."""

import asyncio
from collections.abc import AsyncIterator, Callable
from pathlib import Path

import pytest

from uniover_agent.adapters.fakes import FakePairingClient, FakeSecretStore
from uniover_agent.adapters.site_link import SiteLink
from uniover_agent.composition import pairing
from uniover_agent.config import Settings
from uniover_agent.ports import PairingExpired, PairingTicket, PollApproved

SITE = "https://app.example"
TICKET = "bilhete-de-teste-com-43-letras"
PORTS = range(47951, 47959)


class Page:
    """Uma página que navega ao endereço local, como o navegador faz."""

    def __init__(self, link: SiteLink, url: str, redeemed: list[str]) -> None:
        self.link = link
        self.url = url
        self.redeemed = redeemed
        port, _, self.state = url.partition("#pc=")[2].partition(".")
        self.port = int(port)

    async def get(self, path: str, *, method: str = "GET", **headers: str) -> str:
        reader, writer = await asyncio.open_connection("127.0.0.1", self.port)
        sent = {"Host": f"127.0.0.1:{self.port}"} | {
            name.replace("_", "-"): value for name, value in headers.items()
        }
        lines = [f"{method} {path} HTTP/1.1", *(f"{k}: {v}" for k, v in sent.items())]
        writer.write(("\r\n".join(lines) + "\r\n\r\n").encode())
        answer = await reader.read()
        writer.close()
        return answer.decode()


@pytest.fixture
async def page() -> AsyncIterator[Page]:
    redeemed: list[str] = []

    async def redeem(ticket: str) -> bool:
        redeemed.append(ticket)
        return True

    link = SiteLink(SITE + "/", redeem)
    url = await link.open(PORTS)
    assert url is not None
    yield Page(link, url, redeemed)
    await link.close()


async def test_the_signed_in_page_hands_the_ticket_and_gets_the_browser_back(page: Page) -> None:
    assert page.url.startswith(f"{SITE}/conectar#pc=")
    answer = await page.get(f"/link?state={page.state}&ticket={TICKET}", Sec_Fetch_Dest="document")
    assert answer.startswith("HTTP/1.1 303")
    assert f"Location: {SITE}/conectar\r\n" in answer
    assert page.redeemed == [TICKET]


async def test_a_ticket_after_the_link_is_not_spent_again(page: Page) -> None:
    for _ in range(2):
        await page.get(f"/link?state={page.state}&ticket={TICKET}")
    assert page.redeemed == [TICKET]


@pytest.mark.parametrize(
    "forged",
    [
        lambda page: page.get(f"/link?state=outra-senha&ticket={TICKET}"),
        lambda page: page.get(f"/link?ticket={TICKET}"),
        lambda page: page.get(f"/link?state={page.state}&ticket=<x>"),
        lambda page: page.get(f"/outra?state={page.state}&ticket={TICKET}"),
        lambda page: page.get(f"/link?state={page.state}&ticket={TICKET}", method="POST"),
        lambda page: page.get(f"/link?state={page.state}&ticket={TICKET}", Host="evil.example"),
        lambda page: page.get(f"/link?state={page.state}&ticket={TICKET}", Sec_Fetch_Dest="image"),
        lambda page: page.get(f"/link?state={page.state}&ticket={TICKET}", Sec_Fetch_Dest="iframe"),
    ],
)
async def test_nobody_else_connects_this_pc_to_their_account(
    page: Page, forged: Callable[[Page], object]
) -> None:
    answer = await forged(page)  # type: ignore[misc]
    assert str(answer).startswith("HTTP/1.1 404")
    assert page.redeemed == []


async def test_without_a_free_port_the_qr_is_left_alone(page: Page) -> None:
    async def never(_: str) -> bool:
        raise AssertionError

    assert await SiteLink(SITE, never).open(range(page.port, page.port + 1)) is None


def _ticket(code: str) -> PairingTicket:
    return PairingTicket(f"id-{code}", "segredo", code, expires_in=600, interval=5)


async def test_installing_opens_the_site_and_renews_an_expired_code(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = FakePairingClient(
        _ticket("BCDF-GHJK"),
        [PairingExpired("410"), PollApproved("sala", "uo_dev_x", "PC da Sala")],
    )
    opened: list[str] = []
    html = tmp_path / "conectar.html"
    monkeypatch.setattr(pairing, "HttpPairingClient", lambda _: client)
    monkeypatch.setattr(pairing, "can_open_browser", lambda: True)
    monkeypatch.setattr(pairing, "open_site", opened.append)
    monkeypatch.setattr(pairing, "connection_page_path", lambda: html)
    monkeypatch.setattr(pairing, "config_path", lambda: tmp_path / "agent.toml")
    store = FakeSecretStore()

    code = await pairing.pair(
        Settings(api_url=SITE), lambda: store, "PC", no_browser=True, installing=True
    )

    assert code == 0
    assert len(client.started) == 2
    assert len(opened) == 1
    assert "PC da Sala conectado" in html.read_text(encoding="utf-8")
