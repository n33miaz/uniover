"""Ícones dos apps: APKs divididos e a escolha do `base.apk`."""

from pathlib import Path

import pytest

from uniover_agent.ports import (
    AppIcon,
)

from .support_icons import (
    BADGING_SPOTIFY,
    RESOURCES_SPOTIFY,
    png_bytes,
)
from .support_tv_icons import (
    BANNER,
    ICON_BIG,
    PLAYER,
    PLAYER_BASE,
    PLAYER_CANDIDATES,
    PLAYER_SPLIT,
    SPOTIFY,
    SPOTIFY_FOLDER,
    Rig,
)


@pytest.fixture
def rig(tmp_path: Path) -> Rig:
    return Rig(tmp_path)


async def test_density_split_is_searched_only_when_the_base_has_no_usable_image(rig: Rig) -> None:
    rig.source.paths[PLAYER] = [PLAYER_BASE, "/data/app/~~p==/x/split_config.pt.apk", PLAYER_SPLIT]
    rig.source.apks[PLAYER_SPLIT] = b"split-xxhdpi"
    del rig.inspector.members[(b"apk-player", PLAYER_CANDIDATES[0])]
    in_split = png_bytes(5, 5)
    rig.inspector.members[(b"split-xxhdpi", PLAYER_CANDIDATES[1])] = in_split
    assert await rig.resolver.resolve(PLAYER, 7) == AppIcon("image/png", in_split)
    # Só o APK de densidade foi copiado além do base; o de idioma (`pt`) nunca.
    assert rig.source.pulled == [PLAYER_BASE, PLAYER_SPLIT]
    assert rig.scratch.leftovers() == []


async def test_density_split_is_not_pulled_when_the_base_already_has_the_icon(rig: Rig) -> None:
    rig.source.paths[PLAYER] = [PLAYER_BASE, PLAYER_SPLIT]
    await rig.resolver.resolve(PLAYER, 7)
    assert rig.source.pulled == [PLAYER_BASE]


async def test_density_splits_are_all_tried_and_a_square_in_a_later_one_still_counts(
    rig: Rig,
) -> None:
    xxhdpi = "/data/app/~~p==/x/split_config.xxhdpi.apk"
    hdpi = "/data/app/~~p==/x/split_config.hdpi.apk"
    rig.source.paths[PLAYER] = [PLAYER_BASE, hdpi, xxhdpi]
    rig.source.apks[xxhdpi] = b"split-xxhdpi"
    rig.source.apks[hdpi] = b"split-hdpi"
    del rig.inspector.members[(b"apk-player", PLAYER_CANDIDATES[0])]
    rig.inspector.members[(b"split-xxhdpi", PLAYER_CANDIDATES[1])] = png_bytes(320, 180)
    only_square = png_bytes(72, 72)
    rig.inspector.members[(b"split-hdpi", PLAYER_CANDIDATES[2])] = only_square
    assert await rig.resolver.resolve(PLAYER, 7) == AppIcon("image/png", only_square)
    assert rig.source.pulled == [PLAYER_BASE, xxhdpi, hdpi]


async def test_a_square_in_a_split_wins_over_a_non_square_image_in_the_base(rig: Rig) -> None:
    rig.source.paths[PLAYER] = [PLAYER_BASE, PLAYER_SPLIT]
    rig.source.apks[PLAYER_SPLIT] = b"split-xxhdpi"
    rig.inspector.members[(b"apk-player", PLAYER_CANDIDATES[0])] = png_bytes(32, 18)
    square = png_bytes(5, 5)
    rig.inspector.members[(b"split-xxhdpi", PLAYER_CANDIDATES[1])] = square
    assert await rig.resolver.resolve(PLAYER, 7) == AppIcon("image/png", square)


async def test_a_non_square_image_found_only_in_a_split_is_used(rig: Rig) -> None:
    rig.source.paths[PLAYER] = [PLAYER_BASE, PLAYER_SPLIT]
    rig.source.apks[PLAYER_SPLIT] = b"split-xxhdpi"
    del rig.inspector.members[(b"apk-player", PLAYER_CANDIDATES[0])]
    wide = png_bytes(32, 18)
    rig.inspector.members[(b"split-xxhdpi", PLAYER_CANDIDATES[1])] = wide
    assert await rig.resolver.resolve(PLAYER, 7) == AppIcon("image/png", wide)


# --- APKs divididos: o ícone sai do `base.apk` --------------------------------------------------


def spotify_rig(tmp_path: Path, paths: list[str]) -> Rig:
    """O Spotify real: ícone adaptativo; a reserva em PNG está no `base.apk`, não nos `split_*`."""
    rig = Rig(tmp_path)
    rig.source.versions[SPOTIFY] = 2340200
    rig.source.paths[SPOTIFY] = paths
    for path in paths:
        rig.source.apks[path] = b"apk-" + path.rsplit("/", 1)[1].encode()
    rig.inspector.badging[b"apk-base.apk"] = BADGING_SPOTIFY
    rig.inspector.resources[b"apk-base.apk"] = RESOURCES_SPOTIFY
    for density, side in [("mdpi", 80), ("hdpi", 120), ("xhdpi", 160), ("xxhdpi", 240)]:
        name = f"res/mipmap-{density}-v4/spotify_icon.png"
        rig.inspector.members[(b"apk-base.apk", name)] = png_bytes(side, side)
    rig.inspector.members[(b"apk-base.apk", "res/mipmap-xxxhdpi-v4/spotify_icon.png")] = png_bytes(
        320, 320
    )
    rig.inspector.members[(b"apk-base.apk", "res/banner.png")] = BANNER
    return rig


async def test_a_split_app_takes_the_icon_from_the_base_apk_and_pulls_nothing_else(
    tmp_path: Path,
) -> None:
    # `pm path` entrega o `base.apk` primeiro, mas a escolha não pode depender da ordem.
    paths = [
        f"{SPOTIFY_FOLDER}/split_config.es.apk",
        f"{SPOTIFY_FOLDER}/split_config.tvdpi.apk",
        f"{SPOTIFY_FOLDER}/base.apk",
        f"{SPOTIFY_FOLDER}/split_config.armeabi_v7a.apk",
    ]
    rig = spotify_rig(tmp_path, paths)
    icon = await rig.resolver.resolve(SPOTIFY, 2340200)
    # O ícone legado em PNG (320 px passa de 192: vale o de 160, o maior que respeita o lado).
    assert icon == AppIcon("image/png", png_bytes(160, 160))
    assert rig.source.pulled == [f"{SPOTIFY_FOLDER}/base.apk"]
    assert "res/banner.png" not in rig.inspector.read
    assert rig.scratch.leftovers() == []


async def test_a_system_app_without_a_base_apk_uses_its_only_apk(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    settings = "/system_ext/priv-app/TvSettings/TvSettings.apk"
    rig.source.paths[PLAYER] = [settings]
    rig.source.apks[settings] = b"apk-player"
    assert await rig.resolver.resolve(PLAYER, 7) == AppIcon("image/png", ICON_BIG)
    assert rig.source.pulled == [settings]


async def test_without_a_base_apk_the_first_non_split_apk_is_the_main_one(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    language = "/data/app/~~p==/x/split_config.pt.apk"
    other = "/data/app/~~p==/x/principal.apk"
    rig.source.paths[PLAYER] = [language, other]
    rig.source.apks[language] = b"split-pt"
    rig.source.apks[other] = b"apk-player"
    assert await rig.resolver.resolve(PLAYER, 7) == AppIcon("image/png", ICON_BIG)
    assert rig.source.pulled == [other]


async def test_with_only_split_apks_the_first_one_is_looked_at(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    only = "/data/app/~~p==/x/split_config.pt.apk"
    rig.source.paths[PLAYER] = [only]
    rig.source.apks[only] = b"split-pt"
    assert await rig.resolver.resolve(PLAYER, 7) is None
    assert rig.source.pulled == [only]
