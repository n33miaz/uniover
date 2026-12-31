"""O resumo do canal direto, chamado direto: o detalhe da queda, a soma da TV e o registro."""

import logging
from typing import cast

import pytest

from uniover_agent.core.pc import direct_summary
from uniover_agent.core.pc.clock_offset import ClockOffset
from uniover_agent.core.pc.direct_messages import SCOPE_PC, SCOPE_TV
from uniover_agent.core.pc.direct_rate import Bucket, Rate
from uniover_agent.core.pc.direct_session import Session
from uniover_agent.core.pc.direct_types import TvCounts
from uniover_agent.ports.pc_direct import DirectPeer

LOGGER = "uniover_agent.core.pc.direct"
NOW = 1000.0
BOTH = frozenset({SCOPE_PC, SCOPE_TV})


class FakePeer:
    def __init__(self, info: str = "", *, broken: bool = False) -> None:
        self._info = info
        self._broken = broken

    def close_info(self) -> str:
        if self._broken:
            raise RuntimeError("peer gone")
        return self._info


def make_session() -> Session:
    return Session(
        id="abcdefgh-the-rest-of-the-id",
        token="fake-token",
        created=900.0,
        token_deadline=960.0,
        lifetime=600.0,
        clock=ClockOffset(monotonic=lambda: NOW),
        input_rate=Rate(1),
        press_rate=Bucket(1, 1),
        text_rate=Rate(1),
        release_rate=Rate(1),
        pointer_rate=Rate(1),
        tv_rate=Rate(1),
    )


def messages(caplog: pytest.LogCaptureFixture) -> list[str]:
    assert all(r.name == LOGGER and r.levelno == logging.INFO for r in caplog.records)
    return [r.getMessage() for r in caplog.records]


@pytest.fixture(autouse=True)
def capture_info(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO, logger=LOGGER)


@pytest.mark.parametrize(
    ("peer", "tail"),
    [
        (None, ""),
        (FakePeer(), ""),
        (FakePeer(broken=True), ""),
        (FakePeer("ICE failed"), "; ICE failed"),
    ],
)
def test_drop_detail_reports_silence_and_what_the_peer_tells(
    peer: FakePeer | None, tail: str
) -> None:
    session = make_session()
    session.last_rx = NOW - 12.34
    session.peer = cast("DirectPeer | None", peer)
    assert direct_summary.drop_detail(session, NOW) == f"sem `bye`; último recebido há 12.3 s{tail}"


def test_drop_detail_never_reports_negative_silence() -> None:
    session = make_session()
    session.last_rx = NOW + 5
    assert direct_summary.drop_detail(session, NOW) == "sem `bye`; último recebido há 0.0 s"


def test_drop_report_logs_known_labels_and_numbers(caplog: pytest.LogCaptureFixture) -> None:
    direct_summary.log_drop_report(
        make_session(),
        {
            "e": "stalled",
            "cs": "failed",
            "is": "completed",
            "ss": "closed",
            "rtt": 42,
            "ms": 2500,
            "vis": True,
            "on": False,
        },
    )
    assert messages(caplog) == [
        "queda anterior do canal direto, vista pelo app (sessão abcdefgh): evento stalled; "
        "conexão failed; ICE completed; SCTP closed; RTT 42 ms; último recebido há 2.5 s; "
        "página à vista sim; aparelho online não"
    ]


UNKNOWN_REPORT = (
    "queda anterior do canal direto, vista pelo app (sessão abcdefgh): evento ?; conexão ?; "
    "ICE ?; SCTP ?; RTT ?; último recebido há ?; página à vista ?; aparelho online ?"
)


@pytest.mark.parametrize(
    "data",
    [
        {},
        # Texto livre do par, e cada estado num campo que não o aceita.
        {"e": "192.0.2.1", "cs": "checking", "is": "new\nforged", "ss": "failed"},
        {"e": ["bye"], "cs": 1, "is": None, "ss": {}},
        {"rtt": -1, "ms": 3_600_001, "vis": 1, "on": "true"},
        {"rtt": 1.5, "ms": "10", "vis": None, "on": 0},
        {"rtt": True, "ms": False},
    ],
)
def test_drop_report_masks_whatever_is_not_allowed(
    caplog: pytest.LogCaptureFixture, data: dict[str, object]
) -> None:
    direct_summary.log_drop_report(make_session(), data)
    assert messages(caplog) == [UNKNOWN_REPORT]


@pytest.mark.parametrize(("value", "seconds"), [(0, "0.0"), (3_600_000, "3600.0")])
def test_drop_report_accepts_both_ends_of_the_millisecond_range(
    caplog: pytest.LogCaptureFixture, value: int, seconds: str
) -> None:
    direct_summary.log_drop_report(make_session(), {"rtt": value, "ms": value})
    [line] = messages(caplog)
    assert f"RTT {value} ms; último recebido há {seconds} s;" in line


@pytest.mark.parametrize(
    ("scopes", "authenticated", "totals", "counts", "has_sum"),
    [
        (BOTH, True, (3, 2), TvCounts(3, 2), True),
        (BOTH, True, (1, 0), TvCounts(1, 0), True),
        (BOTH, True, (0, 1), TvCounts(0, 1), True),
        (BOTH, True, (0, 0), TvCounts(0, 0), False),
        (BOTH, False, (3, 2), None, False),
        (frozenset({SCOPE_PC}), True, (3, 2), None, False),
    ],
)
def test_tv_sum_needs_the_scope_and_authentication(
    scopes: frozenset[str],
    authenticated: bool,
    totals: tuple[int, int],
    counts: TvCounts | None,
    has_sum: bool,
) -> None:
    session = make_session()
    session.scopes = scopes
    session.authenticated = authenticated
    session.tv_keys, session.tv_texts = totals
    assert direct_summary.tv_counts(session) == counts
    assert direct_summary.has_tv_sum(session) is has_sum


def test_summary_of_an_authenticated_channel(caplog: pytest.LogCaptureFixture) -> None:
    session = make_session()
    session.authenticated = True
    session.ready_at = NOW - 30
    session.rtts = [500, 20, 25]
    session.messages = 7
    records: list[tuple[str, str, str]] = []
    direct_summary.summarize(
        session, "bye", "", now=NOW, record=lambda *entry: records.append(entry)
    )
    assert messages(caplog) == [
        "canal direto fechado (sessão abcdefgh): motivo bye; escopos pc; aberto por 30 s; "
        "RTT abaixo de 30 ms; movimentos perdidos 0; mensagens 7"
    ]
    assert records == [
        (
            "pc.direct_closed",
            "info",
            "canal direto fechado (bye); RTT abaixo de 30 ms; sem perda",
        )
    ]


def test_summary_carries_tv_totals_detail_and_losses(caplog: pytest.LogCaptureFixture) -> None:
    session = make_session()
    session.authenticated = True
    session.scopes = BOTH
    session.lost_pointers = 4
    session.tv_keys, session.tv_texts, session.tv_refused = 3, 2, 1
    records: list[tuple[str, str, str]] = []
    direct_summary.summarize(
        session, "lost", "the detail", now=NOW, record=lambda *entry: records.append(entry)
    )
    # Sem `ready_at`, a duração conta da criação.
    assert messages(caplog) == [
        "canal direto fechado (sessão abcdefgh): motivo lost; escopos pc+tv; aberto por 100 s; "
        "RTT sem medida; movimentos perdidos 4; mensagens 0; TV pelo canal: 3 teclas, 2 textos, "
        "1 recusados pela TV; the detail"
    ]
    assert records == [
        (
            "pc.direct_closed",
            "info",
            "canal direto fechado (lost); RTT sem medida; com perda de movimentos",
        )
    ]


@pytest.mark.parametrize(
    ("median", "band"),
    [
        (9, "abaixo de 10 ms"),
        (10, "abaixo de 30 ms"),
        (30, "abaixo de 100 ms"),
        (100, "abaixo de 300 ms"),
        (299, "abaixo de 300 ms"),
        (300, "300 ms ou mais"),
    ],
)
def test_summary_puts_the_rtt_in_a_band(median: int, band: str) -> None:
    session = make_session()
    session.authenticated = True
    session.rtts = [median]
    records: list[tuple[str, str, str]] = []
    direct_summary.summarize(
        session, "bye", "", now=NOW, record=lambda *entry: records.append(entry)
    )
    assert records[0][2] == f"canal direto fechado (bye); RTT {band}; sem perda"


def test_summary_without_a_recorder_only_logs(caplog: pytest.LogCaptureFixture) -> None:
    session = make_session()
    session.authenticated = True
    direct_summary.summarize(session, "bye", "", now=NOW, record=None)
    assert len(messages(caplog)) == 1


@pytest.mark.parametrize(
    ("opened", "detail", "tail"),
    [
        (False, "", "não abriram"),
        (True, "the detail", "abriram; the detail"),
    ],
)
def test_summary_before_authentication_is_not_recorded(
    caplog: pytest.LogCaptureFixture, opened: bool, detail: str, tail: str
) -> None:
    session = make_session()
    session.opened = opened
    records: list[tuple[str, str, str]] = []
    direct_summary.summarize(
        session, "timeout", detail, now=NOW, record=lambda *entry: records.append(entry)
    )
    assert messages(caplog) == [
        "canal direto fechado antes de autenticar (sessão abcdefgh): motivo timeout; "
        f"100.0 s depois da oferta; os canais de dados {tail}"
    ]
    assert records == []
