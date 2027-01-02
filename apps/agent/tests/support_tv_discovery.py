"""Fake network and shared values of the TV discovery tests."""

from typing import Any

from uniover_agent.adapters.tv_discovery import DiscoveredTv, scan_hosts

SAMSUNG_INFO: dict[str, Any] = {
    "id": "uuid:aaaa",
    "device": {
        "type": "Samsung SmartTV",
        "name": "[TV] Sala",
        "duid": "uuid:11111111-2222-3333-4444-555555555555",
        "wifiMac": "AA:BB:CC:DD:EE:01",
    },
}


class FakeNetwork:
    """Rede de mentira: quais portas abrem em cada endereço e o que a Samsung responde."""

    def __init__(
        self,
        open_ports: dict[str, set[int]],
        info: dict[str, dict[str, Any] | None] | None = None,
        arp: dict[str, str] | None = None,
    ) -> None:
        self.open_ports = open_ports
        self.info = info or {}
        self.arp = arp or {}
        self.connects = 0

    async def connect(self, host: str, port: int) -> bool:
        self.connects += 1
        return port in self.open_ports.get(host, set())

    async def fetch_json(self, url: str) -> dict[str, Any] | None:
        host = url.split("//")[1].split(":", maxsplit=1)[0]
        return self.info.get(host)

    async def lookup_mac(self, host: str) -> str | None:
        return self.arp.get(host)

    async def scan(self, hosts: list[str]) -> list[DiscoveredTv]:
        return await scan_hosts(
            hosts,
            connect=self.connect,
            fetch_json=self.fetch_json,
            lookup_mac=self.lookup_mac,
        )


class Journal:
    """A ordem em que o encerramento do mDNS mexeu em cada peça."""

    def __init__(self) -> None:
        self.events: list[str] = []
        self.reading = 0
        self.started: list[str] = []
