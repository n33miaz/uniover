"""Samsung Tizen: SSDP discovery of the TV announcements."""

import pytest

from uniover_agent.adapters import tv_samsung_ssdp as ssdp_module
from uniover_agent.adapters.tv_samsung_ssdp import ssdp_locations as real_ssdp_locations


def test_ssdp_locations_collects_every_announcement_of_the_tv(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ok = b"HTTP/1.1 200 OK\r\n"
    replies = [
        (ok + b"LOCATION: http://192.168.0.11:9110/ip_control\r\n\r\n", "192.168.0.11"),
        (ok + b"Location: http://192.168.0.99:9197/dmr\r\n\r\n", "192.168.0.99"),
        (ok + b"LOCATION: http://192.168.0.11:9080\r\n\r\n", "192.168.0.11"),
        (ok + b"LOCATION: http://192.168.0.11:9080\r\n\r\n", "192.168.0.11"),
        (ok + b"EXT:\r\n\r\n", "192.168.0.11"),
    ]
    sent: list[tuple[bytes, tuple[str, int]]] = []

    class FakeSocket:
        def __enter__(self) -> FakeSocket:
            return self

        def __exit__(self, *exc: object) -> None:
            return None

        def settimeout(self, seconds: float) -> None:
            del seconds

        def setsockopt(self, level: int, option: int, value: bytes) -> None:
            del level, option, value

        def sendto(self, data: bytes, address: tuple[str, int]) -> None:
            sent.append((data, address))

        def recvfrom(self, size: int) -> tuple[bytes, tuple[str, int]]:
            del size
            if not replies:
                raise TimeoutError
            data, host = replies.pop(0)
            return data, (host, 1900)

    monkeypatch.setattr(ssdp_module, "_udp_socket", FakeSocket)
    monkeypatch.setattr(ssdp_module, "SSDP_LISTEN_SECONDS", 0.05)
    assert real_ssdp_locations("192.168.0.11") == [
        "http://192.168.0.11:9110/ip_control",
        "http://192.168.0.11:9080",
    ]
    # Perguntou direto à TV e, como ela respondeu, nem chegou a falar com o grupo multicast.
    assert all(address == ("192.168.0.11", 1900) for _, address in sent)
    assert len(sent) == len(ssdp_module.SSDP_TARGETS)


def test_ssdp_locations_falls_back_to_multicast_when_the_tv_ignores_the_direct_question(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sent: list[tuple[str, int]] = []
    replies: list[tuple[bytes, tuple[str, int]]] = []

    class FakeSocket:
        def __enter__(self) -> FakeSocket:
            return self

        def __exit__(self, *exc: object) -> None:
            return None

        def settimeout(self, seconds: float) -> None:
            del seconds

        def setsockopt(self, level: int, option: int, value: bytes) -> None:
            del level, option, value

        def sendto(self, data: bytes, address: tuple[str, int]) -> None:
            del data
            sent.append(address)
            if address[0] == "239.255.255.250" and not replies:
                reply = b"HTTP/1.1 200 OK\r\nLOCATION: http://192.168.0.11:9080/desc\r\n\r\n"
                replies.append((reply, ("192.168.0.11", 1900)))

        def recvfrom(self, size: int) -> tuple[bytes, tuple[str, int]]:
            del size
            if not replies:
                raise TimeoutError
            return replies.pop(0)

    monkeypatch.setattr(ssdp_module, "_udp_socket", FakeSocket)
    monkeypatch.setattr(ssdp_module, "SSDP_LISTEN_SECONDS", 0.02)
    assert real_ssdp_locations("192.168.0.11") == ["http://192.168.0.11:9080/desc"]
    assert sent[0] == ("192.168.0.11", 1900)
    assert ("239.255.255.250", 1900) in sent


def test_ssdp_locations_gives_up_quietly_without_a_network(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def broken(*args: object) -> None:
        raise OSError("sem rede")

    monkeypatch.setattr(ssdp_module, "_udp_socket", broken)
    assert real_ssdp_locations("192.168.0.11") == []
