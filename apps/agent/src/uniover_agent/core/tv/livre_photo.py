"""The background photo of the free TV: its pieces, the final check and the `tv.livre.photo.v1`."""

import asyncio
import base64
import hashlib
import io
from typing import Final

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.tv.livre_types import LivreError
from uniover_agent.ports import Clock

MAX_PHOTO_BYTES: Final = 400 * 1024
PHOTO_TTL_SECONDS: Final = 600.0
MAX_PHOTO_SIDE: Final = 4096


def is_decodable_jpeg(photo: bytes) -> bool:
    """JPEG de verdade: o cabeçalho diz JPEG com lados razoáveis e a imagem inteira decodifica.

    Três bytes iniciais não bastam: um arquivo truncado ou corrompido chegaria à TV e o launcher
    cairia para o degradê sem ninguém saber por quê.
    """
    from PIL import Image, UnidentifiedImageError  # noqa: PLC0415 - só quando chega uma foto

    try:
        with Image.open(io.BytesIO(photo)) as image:
            width, height = image.size
            if image.format != "JPEG" or not (
                0 < width <= MAX_PHOTO_SIDE and 0 < height <= MAX_PHOTO_SIDE
            ):
                return False
            image.load()
    except UnidentifiedImageError, OSError, SyntaxError, ValueError:
        return False
    return True


def _photo_matches(photo: bytes, sha256: str) -> bool:
    """JPEG que decodifica e tem o hash anunciado (roda numa thread: é a parte pesada)."""
    return is_decodable_jpeg(photo) and hashlib.sha256(photo).hexdigest() == sha256


class PhotoStaging:
    """Junta os pedaços da foto do fundo e a guarda, na memória, até o `apply` que a cita."""

    def __init__(self, clock: Clock) -> None:
        self._clock = clock
        self._photo_id: str | None = None
        self._parts: dict[int, bytes] = {}
        self._ready: bytes | None = None
        self._since = 0.0

    async def add(self, photo_id: str, index: int, total: int, sha256: str, data: str) -> None:
        """Guarda um pedaço; ao completar, confere tamanho, JPEG e hash (senão `LivreError`).

        Os pedaços chegam pelo leitor da conexão, na ordem. Só a conferência final (decodificar
        até 400 KiB de JPEG e o hash) vai para uma thread: o laço segue livre e quem chama ainda
        espera por ela, então o `apply` que vem depois já encontra a foto pronta."""
        now = self._clock.monotonic()
        if photo_id != self._photo_id or now - self._since > PHOTO_TTL_SECONDS:
            self._photo_id, self._parts, self._ready, self._since = photo_id, {}, None, now
        try:
            self._parts[index] = base64.b64decode(data, validate=True)
        except ValueError:
            self._reset()
            raise LivreError("invalid_photo", "A foto veio corrompida.", rejected=True) from None
        if len(self._parts) < total:
            return
        photo = b"".join(self._parts[i] for i in range(total) if i in self._parts)
        valid = (
            len(self._parts) == total
            and 0 < len(photo) <= MAX_PHOTO_BYTES
            and await asyncio.to_thread(_photo_matches, photo, sha256)
        )
        if not valid:
            self._reset()
            raise LivreError("invalid_photo", "A foto veio corrompida.", rejected=True)
        self._ready = photo

    def take(self, photo_id: str) -> bytes | None:
        if (
            self._ready is None
            or photo_id != self._photo_id
            or self._clock.monotonic() - self._since > PHOTO_TTL_SECONDS
        ):
            return None
        return self._ready

    def _reset(self) -> None:
        self._photo_id, self._parts, self._ready = None, {}, None


def tv_livre_photo_handler(photos: PhotoStaging) -> Handler:
    """`tv.livre.photo.v1`: recebe um pedaço da foto do fundo (rápido, no laço de mensagens)."""

    async def handle(command: Command) -> CommandResult:
        body = command.body
        try:
            await photos.add(
                str(body["photoId"]),
                int(body["index"]),
                int(body["total"]),
                str(body["sha256"]),
                str(body["data"]),
            )
        except LivreError as exc:
            return CommandResult(command.id, ResultStatus.REJECTED, exc.message, exc.code)
        return CommandResult(command.id, ResultStatus.OK)

    return handle
