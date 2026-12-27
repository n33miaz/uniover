"""Formato do quadro da tela: o pedido validado, o recorte em JPEG e o cabeçalho binário."""

import math
import struct
import zlib
from dataclasses import dataclass
from io import BytesIO
from typing import Any

from PIL import Image, ImageChops, ImageDraw
from pydantic import ValidationError

from uniover_agent.contracts.pc_screen_get_v1 import PcScreenGetV1Message

MARKER_BITS = 16
MARKER_CELL = 8
FRAME_MAGIC = b"UOSF"
FRAME_VERSION = 1
# A frame with only the rectangles that changed since the image the phone shows.
BLOCKS_VERSION = 2
BLOCK = 128
# The grid of the JPEG: cut on it, a rectangle decodes to the same pixels as in the whole image.
GRID = 16
MAX_PARTS = 255
# Before the JPEGs: the base and the count; then x, y, width, height and JPEG size of each part.
PARTS_HEADER = struct.Struct(">HH")
PART_HEADER = struct.Struct(">HHHHI")
# Cabeçalho de 16 bytes: magic, versão, flags (reservado), largura, altura, sequência, tamanho.
FRAME_HEADER = struct.Struct(">4sBBHHHI")


@dataclass(frozen=True)
class FrameRequest:
    width: int
    fps: int
    marker: int
    reset: bool
    # Id anunciado em `s.mon`; `None` é o monitor principal.
    monitor: int | None = None
    # Retângulo virtual (esquerda, topo, direita, base) resolvido pela sessão; fora do protocolo.
    area: tuple[int, int, int, int] | None = None
    # The sequence of the image on show at the phone; `None` when it only takes whole images.
    base: int | None = None
    # That image, found by the session when it is still the last one sent; outside the protocol.
    shown: Image.Image | None = None

    @classmethod
    def parse(cls, message: dict[str, Any]) -> FrameRequest:
        """Valida o `s.get` contra o modelo gerado do contrato; o erro não carrega o conteúdo."""
        try:
            validated = PcScreenGetV1Message.model_validate(message)
        except ValidationError:
            raise ValueError("Pedido de quadro inválido.") from None
        monitor, base = validated.monitor, validated.base
        return cls(
            validated.width,
            validated.fps,
            validated.marker,
            validated.reset,
            monitor if isinstance(monitor, int) else None,
            base=base if isinstance(base, int) else None,
        )


@dataclass(frozen=True)
class Capture:
    """Um recorte já reduzido. `jpeg` é `None` quando o CRC32 é igual ao do quadro anterior.

    With `base`, `jpeg` is the body of `BLOCKS_VERSION`: only what changed since that image."""

    crc: int
    width: int
    height: int
    jpeg: bytes | None
    base: int | None = None
    # The reduced pixels, to compare the next image with; `None` when the marker changed them.
    image: Image.Image | None = None


def frame_header(capture: Capture, sequence: int) -> bytes:
    if capture.jpeg is None:
        raise ValueError("Quadro sem imagem.")
    return FRAME_HEADER.pack(
        FRAME_MAGIC,
        FRAME_VERSION if capture.base is None else BLOCKS_VERSION,
        0,
        capture.width,
        capture.height,
        sequence & 0xFFFF,
        len(capture.jpeg),
    )


def changed_areas(
    before: Image.Image, after: Image.Image
) -> list[tuple[int, int, int, int]] | None:
    """The blocks that differ, neighbours joined and cut to what changed in them; `None` when a
    whole image is the better answer."""
    difference = ImageChops.difference(before, after)
    width, height = after.size
    changed = 0
    areas: list[tuple[int, int, int, int]] = []
    for top in range(0, height, BLOCK):
        bottom = min(top + BLOCK, height)
        row: list[tuple[int, int, int, int]] = []
        for left in range(0, width, BLOCK):
            box = (left, top, min(left + BLOCK, width), bottom)
            if difference.crop(box).getbbox() is None:
                continue
            changed += 1
            if row and row[-1][2] == left:
                box = (row.pop()[0], *box[1:])
            row.append(box)
        for left, _, right, _ in row:
            above = next((a for a in areas if (a[0], a[2], a[3]) == (left, right, top)), None)
            if above is not None:
                areas.remove(above)
            areas.append((left, above[1] if above else top, right, bottom))
    blocks = math.ceil(width / BLOCK) * math.ceil(height / BLOCK)
    if 2 * changed > blocks or len(areas) > MAX_PARTS:
        return None
    return [_cut(difference, area) for area in areas]


def _cut(difference: Image.Image, area: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    left, top, right, bottom = area
    inner = difference.crop(area).getbbox()
    if inner is None:
        return area
    return (
        left + inner[0] // GRID * GRID,
        top + inner[1] // GRID * GRID,
        min(left + math.ceil(inner[2] / GRID) * GRID, right),
        min(top + math.ceil(inner[3] / GRID) * GRID, bottom),
    )


def _jpeg(image: Image.Image) -> bytes:
    with BytesIO() as output:
        image.save(output, format="JPEG", quality=60)
        return output.getvalue()


def _changed_blocks(request: FrameRequest, image: Image.Image) -> bytes | None:
    """The body of `BLOCKS_VERSION`; `None` when the phone needs a whole image."""
    shown = request.shown
    if request.base is None or shown is None or request.reset or shown.size != image.size:
        return None
    areas = changed_areas(shown, image)
    if areas is None:
        return None
    jpegs = [_jpeg(image.crop(area)) for area in areas]
    table = (
        PART_HEADER.pack(left, top, right - left, bottom - top, len(jpeg))
        for (left, top, right, bottom), jpeg in zip(areas, jpegs, strict=True)
    )
    return b"".join((PARTS_HEADER.pack(request.base, len(areas)), *table, *jpegs))


def encode_frame(
    image: Image.Image, request: FrameRequest, previous_crc: int | None = None
) -> Capture:
    image = image.convert("RGB")
    if image.width > request.width:
        height = max(1, round(image.height * request.width / image.width))
        image = image.resize((request.width, height), Image.Resampling.BOX)
    # O CRC cobre só o recorte, antes da marca de medição, que muda a cada pedido.
    # As dimensões entram na semente: os mesmos bytes em 1920x1080 e 1080x1920 diferem.
    crc = zlib.crc32(image.tobytes(), zlib.crc32(struct.pack(">HH", image.width, image.height)))
    if request.marker == 0 and not request.reset and crc == previous_crc:
        return Capture(crc, image.width, image.height, None)
    if request.marker:
        marker = ImageDraw.Draw(image)
        for bit in range(MARKER_BITS):
            x = bit * MARKER_CELL
            tone = 255 if request.marker & (1 << bit) else 0
            marker.rectangle((x, 0, x + MARKER_CELL - 1, MARKER_CELL - 1), fill=(tone, tone, tone))
        return Capture(crc, image.width, image.height, _jpeg(image))
    blocks = _changed_blocks(request, image)
    if blocks is not None:
        return Capture(crc, image.width, image.height, blocks, request.base, image)
    return Capture(crc, image.width, image.height, _jpeg(image), image=image)
