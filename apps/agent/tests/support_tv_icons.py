"""Apoio dos testes de ícones dos apps: APKs de exemplo, `Rig` e o publicador de teste."""

import asyncio
import base64
from pathlib import Path
from typing import Any

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.core import (
    AppEntry,
    AppIconPublisher,
    EnvelopeFactory,
    EnvelopeGate,
    IconResolver,
)

from .support import AGENT_ID
from .support_icons import (
    BADGING_ADAPTIVE_WITH_BANNER,
    BADGING_DENSITIES,
    RESOURCES_CINEVS,
    FakeApkSource,
    FakeInspector,
    FolderScratch,
    MemoryIconCache,
    png_bytes,
    webp_bytes,
)

CINEVS = "com.cnvs.apptv"
PLAYER = "com.exemplo.player"
SPOTIFY = "com.spotify.tv.android"
BASE = "/data/app/~~x==/com.cnvs.apptv-y==/base.apk"
PLAYER_BASE = "/data/app/~~p==/com.exemplo.player-q==/base.apk"
PLAYER_SPLIT = "/data/app/~~p==/com.exemplo.player-q==/split_config.xxhdpi.apk"
SPOTIFY_FOLDER = "/data/app/~~s==/com.spotify.tv.android-t=="

BANNER = png_bytes(32, 18)
# O ícone legado do CineVS (o `xxxhdpi` do recurso do XML adaptativo): quadrado de 192 px.
CINEVS_ICON = webp_bytes(192)
ICON_BIG = png_bytes(8, 8)

CINEVS_FALLBACKS = [
    "res/sK.webp",
    "res/Sn.webp",
    "res/qs.webp",
    "res/MO.webp",
    "res/d2.webp",
]
PLAYER_CANDIDATES = [
    "res/mipmap-xxxhdpi-v4/ic_launcher.png",
    "res/mipmap-xxhdpi-v4/ic_launcher.png",
    "res/mipmap-xhdpi-v4/ic_launcher.png",
    "res/mipmap-mdpi-v4/ic_launcher.png",
]


class Rig:
    """Um CineVS (ícone adaptativo; o legado só consta na tabela de recursos, mais um banner PNG)
    e um Player (PNG por densidade), com dublês das portas."""

    def __init__(self, tmp_path: Path) -> None:
        self.source = FakeApkSource()
        self.inspector = FakeInspector()
        self.cache = MemoryIconCache()
        self.scratch = FolderScratch(tmp_path)
        self.resolver = IconResolver(self.source, self.inspector, self.cache, self.scratch)
        self.source.versions = {CINEVS: 50, PLAYER: 7}
        self.source.paths = {CINEVS: [BASE], PLAYER: [PLAYER_BASE]}
        self.source.apks = {BASE: b"apk-cinevs", PLAYER_BASE: b"apk-player"}
        self.inspector.badging = {
            b"apk-cinevs": BADGING_ADAPTIVE_WITH_BANNER,
            b"apk-player": BADGING_DENSITIES,
        }
        self.inspector.resources = {b"apk-cinevs": RESOURCES_CINEVS}
        self.inspector.members = {
            (b"apk-cinevs", "res/Ec.png"): BANNER,
            (b"apk-cinevs", "res/sK.webp"): CINEVS_ICON,
            (b"apk-cinevs", "res/Sn.webp"): webp_bytes(144),
            (b"apk-cinevs", "res/qs.webp"): webp_bytes(96),
            (b"apk-cinevs", "res/MO.webp"): webp_bytes(72),
            (b"apk-cinevs", "res/d2.webp"): webp_bytes(48),
            # A camada da frente do ícone adaptativo: quadrada, mas não é o ícone.
            (b"apk-cinevs", "res/5c.webp"): webp_bytes(190),
            (b"apk-player", PLAYER_CANDIDATES[0]): ICON_BIG,
        }

    def cinevs_members(self) -> list[tuple[bytes, str]]:
        return [key for key in self.inspector.members if key[0] == b"apk-cinevs"]


def entries() -> list[AppEntry]:
    return [AppEntry(CINEVS, "CineVS", True), AppEntry(PLAYER, "Player")]


class Pub:
    """Publicador ligado a um transporte falso e a um relógio que não espera."""

    def __init__(self, rig: Rig, *, hot: bool = True) -> None:
        self.rig = rig
        self.hot = hot
        self.paused = False
        self.transport = FakeTransport()
        self.clock = FakeClock()
        envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), self.clock)
        self.publisher = AppIconPublisher(
            rig.resolver,
            rig.source,
            self.transport,
            envelopes,
            lambda: self.hot,
            self.clock.sleep,
            pause=0.25,
            is_paused=lambda: self.paused,
        )

    async def settle(self) -> None:
        """Roda a tarefa de fundo até ela voltar a esperar (nada pendente)."""
        task = asyncio.create_task(self.publisher.run())
        try:
            for _ in range(2000):
                await asyncio.sleep(0)
            assert not self.publisher._trigger.is_set()
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    def v2(self) -> list[dict[str, Any]]:
        return [m for m in self.transport.sent if m["type"] == "tv.apps.v2"]


def icon_of(app: dict[str, Any]) -> bytes | None:
    icon = app.get("icon")
    return base64.b64decode(icon["data"]) if icon else None
