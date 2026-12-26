"""Quanto a digitação na TV Samsung espera, o que ela relata e o que deixa no registro."""

import base64
import json
from types import SimpleNamespace
from typing import Any, cast

import pytest
import websocket

from uniover_agent.adapters import tv_samsung_messages as messages_module
from uniover_agent.adapters.tv_samsung_ws import SAMSUNG_TEXT_ANSWER_SECONDS, _SamsungTvWs
from uniover_agent.core import Command, ResultStatus
from uniover_agent.core.tv import samsung_text as text_module
from uniover_agent.core.tv.handlers import tv_text_handler
from uniover_agent.core.tv.samsung_text import WholeFieldText
from uniover_agent.core.tv.session import TvSessionError

START = {"event": "ms.remote.imeStart", "data": "entry"}
UPDATE = {"event": "ms.remote.imeUpdate", "data": "b2k="}
END = {"event": "ms.remote.imeEnd"}
ERROR = {"event": "ms.error", "data": {"message": "unrecognized"}}
APPS = {
    "event": "ed.installedApp.get",
    "data": {"data": [{"appId": "1", "name": "App", "icon": "/i.png"}]},
}


class SilentTv:
    """O soquete de uma TV que só diz o que o teste manda; o relógio anda enquanto se espera."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.now = 100.0
        self.timeout = 0.0
        self.incoming: list[str] = []
        self.texts = 0
        clock = SimpleNamespace(monotonic=lambda: self.now)
        monkeypatch.setattr(messages_module, "time", clock)

    def says(self, *events: dict[str, Any]) -> None:
        self.incoming += [json.dumps(event) for event in events]

    def settimeout(self, seconds: float | None) -> None:
        self.timeout = seconds or 0.0

    def send(self, payload: str) -> None:
        self.texts += "SendInputString" in payload

    def recv(self) -> str:
        if self.incoming:
            return self.incoming.pop(0)
        self.now += self.timeout
        raise websocket.WebSocketTimeoutException

    def connect(self) -> _SamsungTvWs:
        client = _SamsungTvWs(
            "192.168.0.11", token="t", port=8002, timeout=1, name="UniOver", key_press_delay=0
        )
        client.connection = cast(websocket.WebSocket, self)
        return client


@pytest.fixture
def tv(monkeypatch: pytest.MonkeyPatch) -> SilentTv:
    return SilentTv(monkeypatch)


def test_ten_texts_on_a_silent_tv_take_one_wait(tv: SilentTv) -> None:
    client = tv.connect()
    began = tv.now
    assert [client.send_text("a" * size) for size in range(1, 11)] == ["unconfirmed"] * 10
    assert tv.texts == 10
    assert SAMSUNG_TEXT_ANSWER_SECONDS <= tv.now - began < 2 * SAMSUNG_TEXT_ANSWER_SECONDS


def test_a_new_connection_waits_once_again(tv: SilentTv) -> None:
    spent = []
    for client in (tv.connect(), tv.connect()):
        for _ in range(2):
            began = tv.now
            client.send_text("oi")
            spent.append(tv.now - began >= SAMSUNG_TEXT_ANSWER_SECONDS)
    assert spent == [True, False, True, False]


@pytest.mark.parametrize("event", [START, UPDATE])
def test_a_keyboard_told_in_the_middle_changes_the_outcome(
    tv: SilentTv, event: dict[str, Any]
) -> None:
    client = tv.connect()
    began = tv.now
    assert [client.send_text("o"), client.send_text("oi")] == ["unconfirmed", "unconfirmed"]
    tv.says(event)
    assert client.send_text("oi!") == "sent"
    assert tv.now - began < 2 * SAMSUNG_TEXT_ANSWER_SECONDS


def test_a_keyboard_that_closed_and_opened_is_noticed_on_the_same_connection(tv: SilentTv) -> None:
    client = tv.connect()
    client.send_text("o")
    tv.says(END)
    assert client.send_text("oi") == "closed"
    assert tv.texts == 1
    tv.says(START)
    assert client.send_text("oi") == "sent"
    tv.says(END, START)
    assert client.send_text("oi!") == "sent"
    assert tv.texts == 3


def test_a_late_refusal_is_told_once_by_the_next_text(tv: SilentTv) -> None:
    client = tv.connect()
    assert client.send_text("o") == "unconfirmed"
    tv.says(ERROR)
    assert client.send_text("oi") == "refused"
    assert client.send_text("oi!") == "unconfirmed"


def test_a_late_refusal_read_with_the_app_list_is_not_lost(tv: SilentTv) -> None:
    client = tv.connect()
    client.send_text("o")
    tv.says(ERROR, APPS)
    client.app_list()
    assert client.send_text("oi") == "refused"


def test_a_late_refusal_is_not_hidden_by_a_keyboard_that_closed(tv: SilentTv) -> None:
    client = tv.connect()
    client.send_text("o")
    tv.says(ERROR, END)
    assert client.send_text("oi") == "refused"
    assert client.send_text("oi") == "closed"
    assert tv.texts == 1


def test_an_error_from_before_the_first_text_is_not_its_refusal(tv: SilentTv) -> None:
    client = tv.connect()
    tv.says(ERROR)
    assert client.send_text("o") == "unconfirmed"


class Session:
    """A sessão da TV: abre em 2 s, confere a validade antes de enviar e espera a TV por 1 s."""

    def __init__(self, failure: BaseException | None = None) -> None:
        self.now = 50.0
        self.failure = failure

    async def send_text(self, text: str, *, validate: Any = None) -> None:
        del text
        validate()
        self.now += 2.0
        validate()
        self.now += 1.0
        if self.failure is not None:
            raise self.failure


@pytest.mark.parametrize(
    ("failure", "outcome"),
    [
        (None, "ok"),
        (TvSessionError("text_unconfirmed", "sem sinal"), "falha:text_unconfirmed"),
        (RuntimeError("inesperado"), "interrompido"),
    ],
)
async def test_each_text_leaves_one_line_with_the_times(
    failure: BaseException | None, outcome: str, caplog: pytest.LogCaptureFixture
) -> None:
    session = Session(failure)
    editor = WholeFieldText(cast(Any, session), monotonic=lambda: session.now)
    with caplog.at_level("INFO", logger=text_module.__name__):
        try:
            await editor.set_text("segredo", queued=0.25)
        except Exception as exc:
            assert exc is failure
    assert [record.getMessage() for record in caplog.records] == [
        f"texto samsung tamanho=7 resultado={outcome} | ms vez=250 espera=1000 total=3250"
    ]


async def test_the_validity_given_by_the_caller_still_stops_the_text() -> None:
    def revoked() -> None:
        raise TvSessionError("channel_closed", "fechou")

    with pytest.raises(TvSessionError):
        await WholeFieldText(cast(Any, Session())).set_text("oi", validate=revoked)


async def test_the_typed_text_never_reaches_the_log(
    tv: SilentTv, caplog: pytest.LogCaptureFixture
) -> None:
    client = tv.connect()
    secret = "Zq7#senha-Kx9"
    encoded = base64.b64encode(secret.encode()).decode()

    class Direct:
        async def send_text(self, text: str, *, validate: Any = None) -> None:
            validate()
            outcome = client.send_text(text)
            if outcome != "sent":
                raise TvSessionError(f"text_{outcome}", "a TV não confirmou")

    handler = tv_text_handler(cast(Any, Direct()), reconciler=WholeFieldText(cast(Any, Direct())))
    with caplog.at_level("DEBUG"):
        for event in ((), (ERROR,), (START,), (END,)):
            tv.says(*event)
            result = await handler(Command("t", "tv.text.v1", {"text": secret}))
            assert (result.status is ResultStatus.OK) == (event == (START,))
    assert caplog.text.count("texto samsung tamanho=13") == 4
    for piece in (secret, "Zq7", "senha", "Kx9", encoded):
        assert piece not in caplog.text
