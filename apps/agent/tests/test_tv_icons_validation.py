"""Ícones dos apps: validação do conteúdo e o limite do contrato."""

import base64

from uniover_agent.core.tv.icon_badging import MAX_ICON_BYTES
from uniover_agent.core.tv.icons import validate_icon
from uniover_agent.ports import (
    AppIcon,
)

from .support_icons import (
    png_bytes,
    webp_bytes,
)

# --- validação do conteúdo ----------------------------------------------------------------------


def test_validate_icon_accepts_square_png_and_webp_within_the_limit() -> None:
    assert validate_icon(png_bytes()) == AppIcon("image/png", png_bytes())
    assert validate_icon(webp_bytes()) == AppIcon("image/webp", webp_bytes())


def test_validate_icon_refuses_empty_unknown_and_too_big() -> None:
    assert validate_icon(None) is None
    assert validate_icon(b"") is None
    assert validate_icon(b"<svg/>") is None
    big = png_bytes(pad_to=MAX_ICON_BYTES + 1)
    assert len(big) == MAX_ICON_BYTES + 1
    assert validate_icon(big) is None
    exact = png_bytes(pad_to=MAX_ICON_BYTES)
    assert len(exact) == MAX_ICON_BYTES
    assert validate_icon(exact) is not None


def test_validate_icon_accepts_non_square_images_and_refuses_unreadable_headers() -> None:
    for data in (png_bytes(320, 180), png_bytes(180, 320)):
        assert validate_icon(data) == AppIcon("image/png", data)
    assert validate_icon(webp_bytes(320, 180)) == AppIcon("image/webp", webp_bytes(320, 180))
    # Sem cabeçalho legível não há como conferir a imagem: não é publicada.
    assert validate_icon(b"RIFF\x00\x00\x00\x00WEBP" + b"\x00" * 30) is None


def test_the_contract_limit_matches_the_cache_and_the_schema_size() -> None:
    # 32768 bytes viram 43692 caracteres de base64, o `maxLength` do esquema de `tv.apps.v2`.
    assert len(base64.b64encode(b"\x00" * MAX_ICON_BYTES)) == 43692
