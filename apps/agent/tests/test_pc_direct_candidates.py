"""Late candidates and the local network limit."""

import ipaddress

import pytest

from .support_pc_direct import SESSION, Lab
from .support_pc_direct import lab as lab  # noqa: PLC0414 - fixture

# ---- candidatos e sinalização pela faixa do agente ---------------------------------------------


async def test_late_candidates_reach_the_peer_but_local_names_do_not(lab: Lab) -> None:
    await lab.open()
    await lab.service.add_candidate(
        SESSION, "candidate:1 1 udp 1 192.168.1.9 5000 typ host", "0", 0
    )
    await lab.service.add_candidate(
        SESSION, "candidate:2 1 udp 1 abc-123.local 5000 typ host", "0", 0
    )
    await lab.service.add_candidate(
        "outra-sessao", "candidate:3 1 udp 1 10.0.0.1 5 typ host", None, None
    )

    assert lab.peer.candidates == [("candidate:1 1 udp 1 192.168.1.9 5000 typ host", "0", 0)]


@pytest.mark.parametrize(
    "candidate",
    [
        "candidate:1 1 tcp 1 192.168.1.9 9 typ host tcptype active",  # TCP
        "candidate:2 1 udp 1 relay.exemplo.com 3478 typ relay",  # relay e nome
        "candidate:3 1 udp 1 192.168.1.9 3478 typ relay raddr 0.0.0.0 rport 0",  # relay com IP
        "candidate:4 1 udp 1 203.0.113.9 5000 typ srflx raddr 0.0.0.0 rport 0",  # público
        "candidate:5 1 udp 1 100.64.1.1 5000 typ host",  # CGNAT
        "candidate:6 1 udp 1 127.0.0.1 5000 typ host",  # loopback
        "candidate:7 1 udp 1 2001:4860::1 5000 typ host",  # IPv6 global
        "candidate:8 1 udp 1 ::ffff:192.168.1.9 5000 typ host",  # IPv4 mascarado
        "candidate:9 1 udp 1 exemplo.com 5000 typ host",  # nome público
        "candidate:10 1 udp 1 192.168.1.9",  # lixo
        "",
    ],
)
async def test_late_candidates_outside_the_local_network_never_reach_the_peer(
    lab: Lab, candidate: str
) -> None:
    await lab.open()

    await lab.service.add_candidate(SESSION, candidate, "0", 0)

    assert lab.peer.candidates == []


async def test_late_candidates_on_the_local_network_do_reach_the_peer(lab: Lab) -> None:
    await lab.open()
    lines = [
        "candidate:1 1 udp 1 192.168.1.9 5000 typ host",
        "candidate:2 1 udp 1 10.0.0.7 5000 typ host",
        "candidate:3 1 udp 1 172.20.0.7 5000 typ host",
        "candidate:4 1 udp 1 169.254.3.4 5000 typ host",
        "candidate:5 1 udp 1 fd00::7 5000 typ host",
        "candidate:6 1 udp 1 fe80::1%eth0 5000 typ host",
    ]
    for line in lines:
        await lab.service.add_candidate(SESSION, line, "0", 0)

    assert [c[0] for c in lab.peer.candidates] == lines


async def test_a_late_candidate_in_the_configured_vpn_range_reaches_the_peer() -> None:
    lab = Lab(extra_ranges=(ipaddress.ip_network("100.64.0.0/10"),))
    try:
        await lab.open()
        await lab.service.add_candidate(
            SESSION, "candidate:1 1 udp 1 100.64.1.1 5000 typ host", "0", 0
        )
        assert lab.peer.candidates == [("candidate:1 1 udp 1 100.64.1.1 5000 typ host", "0", 0)]
    finally:
        await lab.aclose()


async def test_a_late_candidate_outside_the_configured_range_still_does_not_reach() -> None:
    lab = Lab(extra_ranges=(ipaddress.ip_network("100.64.0.0/10"),))
    try:
        await lab.open()
        for candidate in (
            "candidate:1 1 udp 1 100.128.0.1 5000 typ host",  # fora do /10 configurado
            "candidate:2 1 udp 1 8.8.8.8 5000 typ host",  # público
            "candidate:3 1 tcp 1 100.64.1.1 9 typ host tcptype active",  # TCP segue recusado
            "candidate:4 1 udp 1 100.64.1.1 3478 typ relay",  # relay segue recusado
        ):
            await lab.service.add_candidate(SESSION, candidate, "0", 0)
        assert lab.peer.candidates == []
    finally:
        await lab.aclose()
