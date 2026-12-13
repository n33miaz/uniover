"""Os `.ico` da bandeja: duas cores, as voltas de "atualizando" e quadros próprios em 16, 20, 24."""

import struct
import sys
from datetime import UTC, datetime, timedelta
from io import BytesIO
from pathlib import Path

import pytest
from PIL import Image

from uniover_agent.adapters.tray_assets import assets_dir, frame
from uniover_agent.core.tray_model import (
    TrayInputs,
    fade_in_files,
    fade_out_files,
    spin_files,
    view_of,
)

SIZES = {16, 20, 24, 32, 40, 48, 64, 256}
STATES = {
    "connected": (0x1F, 0x8A, 0x4C),
    "error": (0xB7, 0x1C, 0x1C),
}
WHITE = (255, 255, 255)


def frames(path: Path) -> dict[int, Image.Image]:
    """Os quadros do `.ico` lidos do cabeçalho, sem a escolha automática do Pillow."""
    data = path.read_bytes()
    reserved, kind, count = struct.unpack_from("<HHH", data, 0)
    assert (reserved, kind) == (0, 1)
    found: dict[int, Image.Image] = {}
    for index in range(count):
        width, height, _, _, planes, bits, length, offset = struct.unpack_from(
            "<BBBBHHII", data, 6 + 16 * index
        )
        side = width or 256
        assert (height or 256) == side
        assert (planes, bits) == (1, 32)
        image = Image.open(BytesIO(data[offset : offset + length])).convert("RGBA")
        assert image.size == (side, side), "o quadro não tem o tamanho que o cabeçalho diz"
        found[side] = image
    return found


def rgb(image: Image.Image, x: int, y: int) -> tuple[int, int, int]:
    pixel = image.getpixel((x, y))
    assert isinstance(pixel, tuple)
    return (pixel[0], pixel[1], pixel[2])


def alpha(image: Image.Image, x: int, y: int) -> int:
    pixel = image.getpixel((x, y))
    assert isinstance(pixel, tuple)
    return pixel[3]


SPIN = [f"updating-{step:02d}" for step in range(12)]
FADE = [f"updating-fade-{step}" for step in (1, 2, 3)]


@pytest.mark.parametrize("name", [*STATES, *SPIN, *FADE])
def test_every_icon_has_all_eight_sizes(name: str) -> None:
    assert set(frames(assets_dir() / f"{name}.ico")) == SIZES


def test_the_retired_states_and_the_seal_have_no_icon_left() -> None:
    names = {path.name for path in assets_dir().glob("*.ico")}

    assert not {n for n in names if "attention" in n or n.startswith(("viewing", "reconnecting"))}
    assert names == {f"{n}.ico" for n in [*STATES, *SPIN, *FADE]}


@pytest.mark.parametrize("state", STATES)
def test_the_badge_takes_the_color_of_the_state_at_every_size(state: str) -> None:
    for size, image in frames(assets_dir() / f"{state}.ico").items():
        # Um pixel no meio da borda esquerda do selo, longe da marca.
        assert rgb(image, size // 12 + 1, size // 2) == STATES[state], size
        # Os cantos ficam transparentes: o selo é um quadrado arredondado.
        assert alpha(image, 0, 0) == 0, size
        assert alpha(image, size - 1, 0) == 0, size


@pytest.mark.parametrize("state", STATES)
def test_the_badge_is_a_rounded_square_and_not_a_disc(state: str) -> None:
    """O selo da bandeja é o da tela de entrar (quadrado arredondado), não um disco redondo."""
    for size, image in frames(assets_dir() / f"{state}.ico").items():
        # Soma do alfa de todos os pixels: um disco cobriria ~78,5% do quadro; o quadrado
        # arredondado oficial (canto de 21,875% do lado) cobre ~96%.
        histogram = image.getchannel("A").histogram()
        covered = sum(value * index for index, value in enumerate(histogram))
        assert covered > 0.88 * 255 * size * size, (state, size, covered / (255 * size * size))
        # Perto do canto, mas dentro do arredondado: um disco deixaria este pixel vazio.
        edge = max(1, round(size * 0.09))
        assert alpha(image, edge, edge) > 128, (state, size)


def test_the_small_frames_are_drawn_on_the_pixel_grid() -> None:
    """16, 20 e 24 têm desenho próprio: as ondas são pixels brancos puros, sem borrão."""
    connected = frames(assets_dir() / "connected.ico")

    # 16 px: ondas de 1 px de largura (colunas 3 e 12) e ponto no centro.
    for y in range(6, 10):
        assert rgb(connected[16], 3, y) == WHITE
        assert rgb(connected[16], 12, y) == WHITE
        assert alpha(connected[16], 3, y) == 255
    # Nada de meio-tom entre a onda e o disco: a coluna ao lado é a cor do estado, inteira.
    assert rgb(connected[16], 2, 7) == STATES["connected"]
    assert rgb(connected[16], 13, 7) == STATES["connected"]
    # 20 e 24 px: ondas de 2 px.
    for size, columns in ((20, (14, 15, 4, 5)), (24, (17, 18, 5, 6))):
        for column in columns:
            assert rgb(connected[size], column, size // 2) == WHITE, (size, column)


def hole(image: Image.Image) -> tuple[int, int]:
    """Centro do recorte: o pixel do canto inferior esquerdo que ficou transparente."""
    side = image.size[0]
    return (round(side * 0.27), round(side * 0.73))


@pytest.mark.parametrize("name", SPIN)
def test_while_updating_a_hole_shows_the_background_at_the_lower_left(name: str) -> None:
    for size, image in frames(assets_dir() / f"{name}.ico").items():
        # A caixa do recorte (25/64 do lado) fica boa parte vazia: o fundo aparece entre as setas.
        left, top = round(size * 4.5 / 64), round(size * 34.5 / 64)
        edge = round(size * 29.5 / 64)
        box = [(x, y) for x in range(left, edge) for y in range(top, edge)]
        empty = sum(1 for x, y in box if alpha(image, x, y) < 64)
        assert empty >= 0.25 * len(box), (name, size, empty, len(box))
        # O canto oposto continua selo cheio e verde.
        assert alpha(image, size - size // 6, size - size // 6) == 255, (name, size)
        assert rgb(image, size - size // 6, size - size // 6) == STATES["connected"], (name, size)


@pytest.mark.parametrize("name", ["connected", "error"])
def test_the_resting_icons_have_no_hole(name: str) -> None:
    for size, image in frames(assets_dir() / f"{name}.ico").items():
        x, y = hole(image)
        assert alpha(image, x, y) == 255, (name, size)


def test_the_two_arrows_turn_between_frames() -> None:
    first = frames(assets_dir() / "updating-00.ico")[256].tobytes()
    quarter = frames(assets_dir() / "updating-03.ico")[256].tobytes()
    half = frames(assets_dir() / "updating-06.ico")[256].tobytes()

    assert first != quarter != half
    # Meia volta não repete o quadro inicial: as pontas das setas mudam de lugar na grade.
    assert first != half


def test_the_cutout_opens_gradually() -> None:
    def transparent(name: str) -> int:
        histogram = frames(assets_dir() / f"{name}.ico")[256].getchannel("A").histogram()
        return histogram[0]

    counts = [transparent(n) for n in ("connected", *FADE, "updating-00")]
    assert counts == sorted(counts)
    assert len(set(counts)) == len(counts)


def test_every_icon_the_tray_can_ask_for_exists() -> None:
    now = datetime.now(UTC)
    names = {
        view_of(
            TrayInputs(
                now=now,
                connected=connected,
                since=now - offset,
                update_outcome=outcome,
                update_checked_at=now,
            )
        ).icon_file
        for connected in (True, False)
        for offset in (timedelta(0), timedelta(days=1))
        for outcome in ("not_checked", "updating", "failed", "blocked", "rolled_back", "updated")
    }
    names |= {
        view_of(TrayInputs(now=now, screen_session="a" * 32, update_outcome=outcome)).icon_file
        for outcome in ("not_checked", "failed")
    }
    names |= {*spin_files(), *fade_in_files(), *fade_out_files()}

    assert {"connected.ico", "error.ico", "updating-00.ico"} <= names
    assert all((assets_dir() / name).is_file() for name in names), names


def test_the_vector_sources_and_the_generator_are_versioned() -> None:
    folder = assets_dir()

    for source in ("tray-16.svg", "tray-20.svg", "tray-24.svg", "tray-64.svg"):
        assert (folder / source).read_text(encoding="utf-8").lstrip().startswith("<svg")
    assert (folder.parents[1] / "tools" / "build_tray_icons.mjs").is_file()


@pytest.mark.skipif(sys.platform != "win32", reason="o pystray só usa estas peças no Windows")
def test_the_private_pystray_hooks_we_override_still_exist() -> None:
    """Trocamos `_assert_icon_handle` e `_message` do pystray; se um dia sumirem, falha aqui."""
    import pystray  # type: ignore[import-untyped]  # noqa: PLC0415

    for name in ("_assert_icon_handle", "_message", "_update_icon", "_release_icon"):
        assert callable(getattr(pystray.Icon, name, None)), name
    from uniover_agent.adapters.tray import SharpIcon  # noqa: PLC0415

    assert issubclass(SharpIcon, pystray.Icon)


def test_the_image_handed_to_pystray_is_the_frame_closest_to_the_tray_size() -> None:
    folder = assets_dir()

    assert frame(folder / "connected.ico", 16).size == (16, 16)
    assert frame(folder / "connected.ico", 24).size == (24, 24)
    assert frame(folder / "connected.ico", 22).size in {(20, 20), (24, 24)}
    assert frame(folder / "error.ico", 1000).size == (256, 256)
