"""Ícones dos apps: cache por versão e falhas na resolução."""

from pathlib import Path

import pytest

from uniover_agent.ports import (
    AppIcon,
    CachedIcon,
    IconToolError,
)

from .support_icons import png_bytes
from .support_tv_icons import (
    BASE,
    CINEVS,
    CINEVS_ICON,
    Rig,
)


@pytest.fixture
def rig(tmp_path: Path) -> Rig:
    return Rig(tmp_path)


async def test_a_cache_hit_does_not_touch_the_tv(rig: Rig) -> None:
    rig.cache.entries[(CINEVS, 50)] = AppIcon("image/webp", CINEVS_ICON)
    cached = rig.resolver.cached(CINEVS, 50)
    assert cached == CachedIcon(AppIcon("image/webp", CINEVS_ICON))
    assert rig.source.pulled == []


async def test_a_new_version_misses_the_cache_and_replaces_the_old_entry(rig: Rig) -> None:
    rig.cache.entries[(CINEVS, 49)] = AppIcon("image/png", png_bytes(2, 2))
    assert rig.resolver.cached(CINEVS, 50) is None
    await rig.resolver.resolve(CINEVS, 50)
    assert list(rig.cache.entries) == [(CINEVS, 50)]


async def test_an_app_without_usable_image_is_cached_as_no_icon(rig: Rig) -> None:
    for key in rig.cinevs_members():
        del rig.inspector.members[key]
    assert await rig.resolver.resolve(CINEVS, 50) is None
    assert rig.resolver.cached(CINEVS, 50) == CachedIcon(None)
    assert rig.scratch.leftovers() == []


async def test_a_tampered_cache_entry_counts_as_never_downloaded(rig: Rig) -> None:
    rig.cache.entries[(CINEVS, 50)] = AppIcon("image/png", b"nao e png")
    assert rig.resolver.cached(CINEVS, 50) is None


async def test_the_version_comes_from_the_badging_when_the_listing_has_none(rig: Rig) -> None:
    await rig.resolver.resolve(CINEVS, None)
    assert list(rig.cache.entries) == [(CINEVS, 50)]


async def test_without_any_version_nothing_is_cached(rig: Rig) -> None:
    rig.inspector.badging[b"apk-cinevs"] = "package: name='com.cnvs.apptv'\n" + (
        "application: label='A' icon='res/x.png' banner='res/Ec.png'\n"
    )
    rig.inspector.members[(b"apk-cinevs", "res/x.png")] = png_bytes(64, 64)
    assert await rig.resolver.resolve(CINEVS, None) == AppIcon("image/png", png_bytes(64, 64))
    assert rig.cache.entries == {}


async def test_a_package_without_apk_path_gives_none_and_caches_nothing(rig: Rig) -> None:
    rig.source.paths[CINEVS] = []
    assert await rig.resolver.resolve(CINEVS, 50) is None
    assert rig.cache.entries == {}
    assert rig.source.pulled == []


async def test_a_failed_pull_raises_and_caches_nothing(rig: Rig) -> None:
    del rig.source.apks[BASE]
    with pytest.raises(Exception, match="não entregou"):
        await rig.resolver.resolve(CINEVS, 50)
    assert rig.cache.entries == {}
    assert rig.scratch.leftovers() == []


async def test_a_broken_aapt_raises_and_still_deletes_the_copy(rig: Rig) -> None:
    rig.inspector.badging_error = IconToolError("o aapt2 não conseguiu ler o APK")
    with pytest.raises(IconToolError):
        await rig.resolver.resolve(CINEVS, 50)
    assert rig.cache.entries == {}
    assert rig.scratch.leftovers() == []


async def test_a_broken_resource_dump_raises_and_nothing_is_cached(rig: Rig) -> None:
    rig.inspector.resources_error = IconToolError("o aapt2 não conseguiu ler o APK")
    with pytest.raises(IconToolError):
        await rig.resolver.resolve(CINEVS, 50)
    assert rig.cache.entries == {}
    assert rig.scratch.leftovers() == []
