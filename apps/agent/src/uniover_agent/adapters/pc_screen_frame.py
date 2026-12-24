"""Formato do quadro da tela: o pedido validado, o recorte em JPEG e o cabeçalho binário."""

import struct
import zlib
from dataclasses import dataclass
from io import BytesIO
from typing import Any

from PIL import Image, ImageDraw
from pydantic import ValidationError

from uniover_agent.contracts.pc_screen_get_v1 import PcScreenGetV1Message

MARKER_BITS = 16
MARKER_CELL = 8
FRAME_MAGIC = b"UOSF"
FRAME_VERSION = 1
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

    @classmethod
    def parse(cls, message: dict[str, Any]) -> FrameRequest:
        """Valida o `s.get` contra o modelo gerado do contrato; o erro não carrega o conteúdo."""
        try:
            validated = PcScreenGetV1Message.model_validate(message)
        except ValidationError:
            raise ValueError("Pedido de quadro inválido.") from None
        monitor = validated.monitor
        return cls(
            validated.width,
            validated.fps,
            validated.marker,
            validated.reset,
            monitor if isinstance(monitor, int) else None,
        )


@dataclass(frozen=True)
class Capture:
    """Um recorte já reduzido. `jpeg` é `None` quando o CRC32 é igual ao do quadro anterior."""

    crc: int
    width: int
    height: int
    jpeg: bytes | None


def frame_header(capture: Capture, sequence: int) -> bytes:
    if capture.jpeg is None:
        raise ValueError("Quadro sem imagem.")
    return FRAME_HEADER.pack(
        FRAME_MAGIC,
        FRAME_VERSION,
        0,
        capture.width,
        capture.height,
        sequence & 0xFFFF,
        len(capture.jpeg),
    )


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
    with BytesIO() as output:
        image.save(output, format="JPEG", quality=60)
        return Capture(crc, image.width, image.height, output.getvalue())
