"""Arquivos de mídia no PC: `<raiz>\\videos\\<código>.mp4`, `.jpg` e `transcricoes\\<código>.json`.

A raiz é `%LOCALAPPDATA%\\UniOver\\midia`. O código vem da caixa de entrada, então só vale como
nome de arquivo se for curto e sem separador: qualquer outro é recusado antes de tocar o disco.
A transcrição é gravada por troca atômica, e a entrega ao site é por pedaços (`read_chunk`),
sobre a conexão que o agente já abre para fora (ADR 0040).
"""

import json
import os
import re
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Final, Literal

from uniover_agent.core.media_queue import StoredMedia

MediaKind = Literal["video", "poster", "transcript"]

MEDIA_FOLDER: Final = "midia"
VIDEOS_FOLDER: Final = "videos"
TRANSCRIPTS_FOLDER: Final = "transcricoes"
MAX_CHUNK_BYTES: Final = 1024 * 1024
_CODE: Final = re.compile(r"[A-Za-z0-9_-]{1,64}")
# Nomes de dispositivo do Windows: `CON.mp4` abre o console, não um arquivo.
_DEVICE: Final = re.compile(r"(?i)(con|prn|aux|nul|com[0-9]|lpt[0-9])")
_SUFFIX: Final[dict[MediaKind, str]] = {"video": ".mp4", "poster": ".jpg", "transcript": ".json"}


def _valid_code(code: str) -> bool:
    return _CODE.fullmatch(code) is not None and _DEVICE.fullmatch(code) is None


@dataclass(frozen=True, slots=True)
class TranscriptSegment:
    s: float
    e: float
    t: str


class InvalidMediaCodeError(ValueError):
    pass


def default_root(local_app_data: str | None = None) -> Path:
    """Sem `LOCALAPPDATA` não há raiz: um caminho relativo gravaria vídeos na pasta atual."""
    base = local_app_data if local_app_data is not None else os.environ.get("LOCALAPPDATA", "")
    if not base.strip():
        raise RuntimeError("LOCALAPPDATA is not set")
    return Path(base) / "UniOver" / MEDIA_FOLDER


class MediaStore:
    def __init__(self, root: Path) -> None:
        self._videos = root / VIDEOS_FOLDER
        self._transcripts = self._videos / TRANSCRIPTS_FOLDER

    def path(self, code: str, kind: MediaKind) -> Path:
        if not _valid_code(code):
            raise InvalidMediaCodeError(code)
        folder = self._transcripts if kind == "transcript" else self._videos
        return folder / f"{code}{_SUFFIX[kind]}"

    def write_transcript(
        self, code: str, segments: Sequence[TranscriptSegment], language: str, model: str
    ) -> None:
        target = self.path(code, "transcript")
        target.parent.mkdir(parents=True, exist_ok=True)
        body = {
            "language": language,
            "model": model,
            "segments": [{"s": seg.s, "e": seg.e, "t": seg.t} for seg in segments],
        }
        temporary = target.with_name(target.name + ".tmp")
        try:
            temporary.write_text(json.dumps(body, ensure_ascii=False), encoding="utf-8")
            os.replace(temporary, target)
        except BaseException:
            temporary.unlink(missing_ok=True)
            raise

    def read_chunk(
        self, code: str, kind: MediaKind, offset: int, length: int
    ) -> tuple[bytes, bool] | None:
        """Um pedaço do arquivo e se é o último; `None` se não existe ou o pedido é inválido.

        Não decide quem pode receber: quem atende o pedido do site confere antes
        `MediaQueue.deliverable` (ADR 0040).
        """
        if offset < 0 or length <= 0:
            return None
        path = self.path(code, kind)
        try:
            with path.open("rb") as handle:
                handle.seek(offset)
                data = handle.read(min(length, MAX_CHUNK_BYTES))
                done = handle.read(1) == b""
        except OSError:
            return None
        return data, done

    def stored(self) -> list[StoredMedia]:
        """Cada vídeo no disco com o total dos seus arquivos; o mais recente dos três dá a data.

        Só conta o que `delete` apaga: cada extensão na pasta dela. Um arquivo fora do lugar
        contaria para o teto sem nunca sair, e o teto ficaria estourado para sempre.
        """
        found: dict[str, list[Path]] = {}
        layout = ((self._videos, {".mp4", ".jpg"}), (self._transcripts, {".json"}))
        for folder, suffixes in layout:
            if not folder.is_dir():
                continue
            for entry in folder.iterdir():
                if entry.is_file() and _valid_code(entry.stem) and entry.suffix in suffixes:
                    found.setdefault(entry.stem, []).append(entry)
        result: list[StoredMedia] = []
        for code, files in found.items():
            stats = [file.stat() for file in files]
            result.append(
                StoredMedia(code, sum(s.st_size for s in stats), max(s.st_mtime for s in stats))
            )
        return result

    def used_bytes(self) -> int:
        return sum(media.size_bytes for media in self.stored())

    def delete(self, code: str) -> None:
        for kind in _SUFFIX:
            self.path(code, kind).unlink(missing_ok=True)
