"""Os `.ico` da bandeja: duas cores, as voltas de "atualizando" e quadros próprios em 16, 20, 24."""

import os
import shutil
import struct
import subprocess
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


SPIN = [f"updating-{step:02d}" for step in range(18)]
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
    """Um pixel dentro do recorte: perto do canto inferior direito."""
    side = image.size[0]
    return (round(side * 0.82), round(side * 0.82))


def cutout_centre(size: int) -> int:
    """O centro do recorte (e das setas), a 44/64 do lado: fica vazio entre as duas setas."""
    return int(size * 44 / 64)


@pytest.mark.parametrize("name", SPIN)
def test_while_updating_the_cutout_runs_to_the_lower_right_edge(name: str) -> None:
    for size, image in frames(assets_dir() / f"{name}.ico").items():
        # O recorte existe em todos os tamanhos (também nos desenhos próprios de 16, 20 e 24).
        centre_of_cutout = cutout_centre(size)
        assert alpha(image, centre_of_cutout, centre_of_cutout) == 0, (name, size)
        # O recorte é transparente no canto e chega à borda direita e à borda de baixo.
        assert alpha(image, size - 1, size - 1) == 0, (name, size)
        # Entre as setas e a borda (a 20,5 do centro, de raio 25) o recorte chega à borda direita
        # e, na coluna do centro, à de baixo.
        centre = round(size * 57 / 64)
        if size >= 32:
            assert alpha(image, size - 1, centre) == 0, (name, size)
            assert alpha(image, centre, size - 1) == 0, (name, size)
        # O canto oposto (inferior esquerdo) e o superior direito continuam selo cheio e verde.
        for x, y in ((size // 8 + 1, size - size // 6), (size - size // 6, size // 8 + 1)):
            assert alpha(image, x, y) == 255, (name, size)
            assert rgb(image, x, y) == STATES["connected"], (name, size)


@pytest.mark.parametrize("name", ["connected", "error"])
def test_the_resting_icons_have_no_hole(name: str) -> None:
    for size, image in frames(assets_dir() / f"{name}.ico").items():
        x, y = hole(image)
        assert alpha(image, x, y) == 255, (name, size)


def test_the_two_arrows_turn_between_frames() -> None:
    first = frames(assets_dir() / "updating-00.ico")[256].tobytes()
    quarter = frames(assets_dir() / "updating-05.ico")[256].tobytes()
    half = frames(assets_dir() / "updating-09.ico")[256].tobytes()

    assert first != quarter != half
    assert first != half


def test_the_cutout_opens_gradually() -> None:
    def transparent(name: str) -> int:
        histogram = frames(assets_dir() / f"{name}.ico")[256].getchannel("A").histogram()
        return histogram[0]

    counts = [transparent(n) for n in ("connected", *FADE, "updating-00")]
    assert counts == sorted(counts)
    assert len(set(counts)) == len(counts)


@pytest.mark.parametrize("name", FADE)
def test_every_fade_frame_opens_the_hole_in_the_lower_right_only(name: str) -> None:
    for size, image in frames(assets_dir() / f"{name}.ico").items():
        # O centro do recorte já é bem transparente no primeiro quadro da abertura.
        centre = cutout_centre(size)
        assert alpha(image, centre, centre) < 64, (name, size)
        # Os outros três cantos do selo seguem cheios e verdes.
        edge = size // 8 + 1
        for x, y in ((edge, edge), (edge, size - size // 6), (size - size // 6, edge)):
            assert alpha(image, x, y) == 255, (name, size, x, y)
            assert rgb(image, x, y) == STATES["connected"], (name, size, x, y)


def test_every_spin_frame_is_the_same_drawing_turned_by_one_step() -> None:
    """Os 18 quadros saem de um desenho só: as setas giram 10 graus por quadro, nunca saltam."""
    images = [frames(assets_dir() / f"{n}.ico")[256] for n in SPIN]
    # Em 256 px o recorte tem centro em 176 e raio 100: só as setas ficam opacas a menos de 60
    # do centro, então o selo parado em volta não entra na conta.
    centre, reach = cutout_centre(256), 60

    def arrows(image: Image.Image) -> set[tuple[int, int]]:
        return {
            (x, y)
            for x in range(centre - reach, min(256, centre + reach))
            for y in range(centre - reach, min(256, centre + reach))
            if (x - centre) ** 2 + (y - centre) ** 2 < reach**2 and alpha(image, x, y) > 128
        }

    sets = [arrows(image) for image in images]
    assert all(len(s) > 200 for s in sets)
    for before, after in zip(sets, [*sets[1:], sets[0]], strict=True):
        # Cada quadro gira um passo: muda (as setas existem e se movem), mas pouco.
        assert before != after
        overlap = len(before & after) / max(len(before | after), 1)
        assert 0.7 < overlap < 0.98, overlap


@pytest.mark.parametrize("size", [16, 20, 24])
def test_the_cutout_and_the_arrows_are_big_enough_to_read_in_the_tray(size: int) -> None:
    """No tamanho real da bandeja o recorte ocupa boa parte do ícone e as setas têm mais de 1 px."""
    resting = frames(assets_dir() / "connected.ico")[size]
    turning = frames(assets_dir() / "updating-00.ico")[size]
    # Pixels que o recorte apagou (sem as setas, que são verdes como o selo): antes ~10%.
    erased = sum(
        1
        for x in range(size)
        for y in range(size)
        if alpha(resting, x, y) > 200 and alpha(turning, x, y) < 64
    )
    assert erased / (size * size) >= 0.17, (size, erased / (size * size))
    # Espessura das setas: opacidade somada do centro à borda, à direita e abaixo (antes < 1,3 px).
    centre = cutout_centre(size)
    thick_row = sum(alpha(turning, x, centre) for x in range(centre + 1, size)) / 255
    thick_col = sum(alpha(turning, centre, y) for y in range(centre + 1, size)) / 255
    assert thick_row >= 1.4, (size, thick_row)
    assert thick_col >= 1.4, (size, thick_col)


@pytest.mark.parametrize("size", sorted(SIZES))
@pytest.mark.parametrize("name", SPIN)
def test_no_arrow_pixel_is_cut_by_the_icon_edge(name: str, size: int) -> None:
    """Ponta de seta que passa da borda sai cortada e deixa pixels opacos na última linha ou coluna.

    O recorte corre até a borda: só as setas sujam esse trecho, e a ponta que termina antes, como o
    desenho pede, só cobre parte do último pixel. Não precisa de Node: lê só os .ico versionados,
    então também reprova ícone desatualizado ou cortado onde o gerador não roda.
    """
    image = frames(assets_dir() / f"{name}.ico")[size]
    # Só o trecho em que o recorte chega à borda (os cantos do selo fora dele continuam opacos).
    last, inside = size - 1, range(size // 2, int(size * 0.84))
    edge = [alpha(image, last, i) for i in inside] + [alpha(image, i, last) for i in inside]
    assert max(edge) <= 215, (name, size, max(edge))


@pytest.mark.parametrize("size", sorted(SIZES))
@pytest.mark.parametrize("name", SPIN)
def test_every_spin_frame_has_the_open_cutout_and_both_arrows(name: str, size: int) -> None:
    """O recorte abre até o canto e as duas setas estão lá: ícone velho ou sem setas reprova."""
    image = frames(assets_dir() / f"{name}.ico")[size]
    resting = frames(assets_dir() / "connected.ico")[size]
    assert alpha(image, size - 1, size - 1) < 64
    opaque = sum(
        1
        for x in range(size // 2, size)
        for y in range(size // 2, size)
        if alpha(image, x, y) > 128 and alpha(resting, x, y) > 128
    )
    # Com as setas fora do lugar o trecho do recorte ficaria vazio ou o selo, intacto.
    assert opaque >= size * size * 0.01, (name, size, opaque)
    assert opaque <= size * size * 0.25, (name, size, opaque)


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
    from uniover_agent.adapters.tray_icon import SharpIcon  # noqa: PLC0415

    assert issubclass(SharpIcon, pystray.Icon)


def test_the_image_handed_to_pystray_is_the_frame_closest_to_the_tray_size() -> None:
    folder = assets_dir()

    assert frame(folder / "connected.ico", 16).size == (16, 16)
    assert frame(folder / "connected.ico", 24).size == (24, 24)
    assert frame(folder / "connected.ico", 22).size in {(20, 20), (24, 24)}
    assert frame(folder / "error.ico", 1000).size == (256, 256)


@pytest.mark.parametrize(
    ("wanted", "chosen"), [(0, 24), (27, 24), (28, 24), (29, 32), (40, 32), (41, 48)]
)
def test_a_size_halfway_between_two_frames_takes_the_smaller_one(
    wanted: int, chosen: int, tmp_path: Path
) -> None:
    """At 175% scale the tray asks for 28 px, as far from the 24 px frame as from the 32 px one."""
    colors = {24: (255, 0, 0, 255), 32: (0, 255, 0, 255), 48: (0, 0, 255, 255)}
    drawn = {side: Image.new("RGBA", (side, side), color) for side, color in colors.items()}
    path = tmp_path / "synthetic.ico"
    drawn[48].save(path, sizes=[(side, side) for side in drawn], append_images=[*drawn.values()])

    image = frame(path, wanted)

    assert image.size == (chosen, chosen)
    assert image.getpixel((0, 0)) == colors[chosen]


GENERATOR = assets_dir().parents[1] / "tools" / "build_tray_icons.mjs"


# Stand-in for the image library of the web app, which the agent job does not install.
# It answers the size asked and returns marked bytes, so the generator runs to the end.
SHARP_STUB = r"""
module.exports = (input, options = {}) => {
  const text = input.toString();
  const drawn = /<svg[^>]*\swidth="(\d+)/.exec(text);
  const size = drawn
    ? Math.round((Number(drawn[1]) * (options.density ?? 72)) / 72)
    : Number(text.slice('stub:'.length));
  const image = {
    ensureAlpha: () => image,
    composite: () => image,
    png: () => image,
    toBuffer: async () => Buffer.from(`stub:${size}`),
    metadata: async () => ({ width: size, height: size }),
  };
  return image;
};
"""


def sharp_stub(folder: Path) -> Path:
    module = folder / "node_modules" / "sharp"
    module.mkdir(parents=True)
    (module / "index.js").write_text(SHARP_STUB, encoding="utf-8")
    return folder / "package.json"


def run_generator(
    workdir: Path, badge: str | None, sharp_from: Path | None = None
) -> subprocess.CompletedProcess[str]:
    """Roda o gerador sobre uma cópia dos SVGs e dos .ico em `workdir`, não sobre a versionada."""
    tools = workdir / "apps" / "agent" / "tools"
    tray = workdir / "apps" / "agent" / "assets" / "tray"
    tools.mkdir(parents=True)
    shutil.copytree(assets_dir(), tray)
    shutil.copy(GENERATOR, tools / GENERATOR.name)
    web = str(assets_dir().parents[2] / "web" / "package.json")
    env = {**os.environ, "UNIOVER_SHARP_FROM": os.environ.get("UNIOVER_SHARP_FROM", web)}
    if sharp_from is not None:
        env["UNIOVER_SHARP_FROM"] = str(sharp_from)
    env.pop("UNIOVER_BADGE", None)
    if badge is not None:
        env["UNIOVER_BADGE"] = badge
    return subprocess.run(  # noqa: S603
        ["node", str(tools / GENERATOR.name)],  # noqa: S607
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )


@pytest.mark.skipif(shutil.which("node") is None, reason="precisa do node")
@pytest.mark.parametrize(
    "value",
    [
        "",
        "  ",
        "abc",
        "0",
        "-3",
        "NaN",
        "Infinity",
        "5",
        "5.9",
        "35",
        "38",
        "39",
        "40",
        "50",
        "68",
        "69",
        "200",
    ],
)
def test_the_icon_generator_rejects_an_invalid_badge_radius(value: str, tmp_path: Path) -> None:
    before = {p.name: p.stat().st_mtime_ns for p in assets_dir().glob("*.ico")}

    done = run_generator(tmp_path, value, sharp_stub(tmp_path / "stub"))

    assert done.returncode != 0, done.stderr
    assert "UNIOVER_BADGE must be a number from 6 to 34" in done.stderr
    copied = tmp_path / "apps" / "agent" / "assets" / "tray"
    assert not [p for p in copied.glob("*.ico") if p.stat().st_mtime_ns > max(before.values())]
    assert before == {p.name: p.stat().st_mtime_ns for p in assets_dir().glob("*.ico")}


@pytest.mark.skipif(shutil.which("node") is None, reason="precisa do node")
@pytest.mark.parametrize("value", [None, "17", "25", "34"])
def test_the_icon_generator_accepts_a_radius_that_fits_the_arrows(
    value: str | None, tmp_path: Path
) -> None:
    """The default radius and both ends of the usable range (17 to 34) generate icons."""
    done = run_generator(tmp_path, value, sharp_stub(tmp_path / "stub"))

    assert done.returncode == 0, done.stderr
    copied = tmp_path / "apps" / "agent" / "assets" / "tray"
    assert b"stub:16" in (copied / "connected.ico").read_bytes()


@pytest.mark.skipif(shutil.which("node") is None, reason="precisa do node")
@pytest.mark.parametrize("value", ["6", "10", "16"])
def test_the_icon_generator_rejects_a_radius_that_cuts_the_arrows(
    value: str, tmp_path: Path
) -> None:
    """A radius within the numeric bounds can still put the arrow tips outside the icon."""
    done = run_generator(tmp_path, value)

    assert done.returncode != 0
    assert "puts the arrows outside the icon" in done.stderr, done.stderr
    copied = tmp_path / "apps" / "agent" / "assets" / "tray"
    assert [p.read_bytes() for p in sorted(copied.glob("*.ico"))] == [
        p.read_bytes() for p in sorted(assets_dir().glob("*.ico"))
    ]


@pytest.mark.skipif(shutil.which("node") is None, reason="precisa do node")
@pytest.mark.parametrize("value", ["17", "25", "34"])
def test_the_icon_generator_accepts_a_radius_whose_arrows_fit(value: str, tmp_path: Path) -> None:
    done = run_generator(tmp_path, value)

    assert "UNIOVER_BADGE" not in done.stderr, done.stderr


def sharp_is_resolvable() -> bool:
    """O `sharp` do app web só existe onde alguém rodou `npm ci`; os jobs do agente não rodam."""
    node = shutil.which("node")
    if node is None:
        return False
    web = os.environ.get(
        "UNIOVER_SHARP_FROM", str(assets_dir().parents[2] / "web" / "package.json")
    )
    script = "require('node:module').createRequire(process.argv[1]).resolve('sharp')"
    done = subprocess.run(  # noqa: S603
        [node, "-e", script, web], capture_output=True, timeout=60, check=False
    )
    return done.returncode == 0


@pytest.mark.skipif(shutil.which("node") is None, reason="precisa do node")
def test_the_icon_generator_reproduces_the_committed_icons(tmp_path: Path) -> None:
    if not sharp_is_resolvable():
        pytest.skip("o pacote sharp não está instalado (npm ci em apps/web ou UNIOVER_SHARP_FROM)")
    done = run_generator(tmp_path, None)

    assert done.returncode == 0, done.stderr
    copied = tmp_path / "apps" / "agent" / "assets" / "tray"
    for ico in assets_dir().glob("*.ico"):
        assert (copied / ico.name).read_bytes() == ico.read_bytes(), ico.name
