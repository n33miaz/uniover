"""Arquivos de mídia no PC: `<raiz>\\videos\\<código>.mp4`, `.jpg` e `transcricoes\\<código>.json`.

A raiz é `%LOCALAPPDATA%\\UniOver\\midia`. O código vem da caixa de entrada, então só vale como
nome de arquivo se for curto e sem separador: qualquer outro é recusado antes de tocar o disco.
A transcrição é gravada por troca atômica, e a entrega ao site é por pedaços (`read_chunk`),
sobre a conexão que o agente já abre para fora (ADR 0040).

No link or reparse point is followed from the root down: a linked folder or file is refused, so
nothing outside the root is read, written or deleted. Folders above the root are not checked.
"""

import json
import os
import re
import stat
import tempfile
from collections.abc import Sequence
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO, Final, Literal

from uniover_agent.adapters.presence_elevation import is_link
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


class LinkedMediaPathError(OSError):
    """A folder or file of the store is a link, so using it could reach outside the root."""


def _refuse_link(path: Path) -> os.stat_result:
    info = os.lstat(path)
    if is_link(info):
        raise LinkedMediaPathError(f"media path is a link: {path}")
    return info


def default_root(local_app_data: str | None = None) -> Path:
    """Sem `LOCALAPPDATA` não há raiz: um caminho relativo gravaria vídeos na pasta atual."""
    base = local_app_data if local_app_data is not None else os.environ.get("LOCALAPPDATA", "")
    if not base.strip():
        raise RuntimeError("LOCALAPPDATA is not set")
    return Path(base) / "UniOver" / MEDIA_FOLDER


class MediaStore:
    def __init__(self, root: Path) -> None:
        self._root = root
        self._videos = root / VIDEOS_FOLDER
        self._transcripts = self._videos / TRANSCRIPTS_FOLDER

    def path(self, code: str, kind: MediaKind) -> Path:
        if not _valid_code(code):
            raise InvalidMediaCodeError(code)
        folder = self._transcripts if kind == "transcript" else self._videos
        return folder / f"{code}{_SUFFIX[kind]}"

    def _folders(self, folder: Path) -> tuple[Path, ...]:
        """The store folders down to `folder`, root first."""
        chain = (self._root, self._videos, self._transcripts)
        return chain[: chain.index(folder) + 1]

    def _check_folders(self, folder: Path) -> None:
        """Raises `FileNotFoundError` if one is missing, `LinkedMediaPathError` if one is a link."""
        for level in self._folders(folder):
            _refuse_link(level)

    def _create_folders(self, folder: Path) -> None:
        # One level at a time: creating them all at once would go through a linked one.
        for level in self._folders(folder):
            level.mkdir(parents=level == self._root, exist_ok=True)
            _refuse_link(level)

    def _open(self, path: Path) -> BinaryIO:
        """Opens a plain file of the store, checked again once open in case the path was swapped."""
        self._check_folders(path.parent)
        if not stat.S_ISREG(_refuse_link(path).st_mode):
            raise LinkedMediaPathError(f"media path is not a plain file: {path}")
        handle = path.open("rb")
        try:
            self._check_folders(path.parent)
            opened = os.fstat(handle.fileno())
            # A second name (hard link) may belong to a file outside the store.
            if opened.st_nlink > 1 or not os.path.samestat(opened, _refuse_link(path)):
                raise LinkedMediaPathError(f"media path is not a plain file: {path}")
        except BaseException:
            handle.close()
            raise
        return handle

    def write_transcript(
        self, code: str, segments: Sequence[TranscriptSegment], language: str, model: str
    ) -> None:
        target = self.path(code, "transcript")
        self._create_folders(target.parent)
        with suppress(FileNotFoundError):
            _refuse_link(target)
        body = {
            "language": language,
            "model": model,
            "segments": [{"s": seg.s, "e": seg.e, "t": seg.t} for seg in segments],
        }
        # An exclusive name per write: writers never share it, nor reuse a planted one.
        descriptor, name = tempfile.mkstemp(".tmp", f"{target.name}.", target.parent)
        temporary = Path(name)
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                self._check_folders(target.parent)
                handle.write(json.dumps(body, ensure_ascii=False))
            self._check_folders(target.parent)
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
            with self._open(path) as handle:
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
        Links are not counted, and a file removed during the listing is skipped.
        """
        found: dict[str, list[os.stat_result]] = {}
        layout = ((self._videos, {".mp4", ".jpg"}), (self._transcripts, {".json"}))
        for folder, suffixes in layout:
            try:
                self._check_folders(folder)
                entries = list(folder.iterdir())
            except FileNotFoundError, NotADirectoryError, LinkedMediaPathError:
                continue
            for entry in entries:
                if not _valid_code(entry.stem) or entry.suffix not in suffixes:
                    continue
                try:
                    info = os.lstat(entry)
                except FileNotFoundError:
                    continue
                if stat.S_ISREG(info.st_mode) and not is_link(info):
                    found.setdefault(entry.stem, []).append(info)
        result: list[StoredMedia] = []
        for code, stats in found.items():
            result.append(
                StoredMedia(code, sum(s.st_size for s in stats), max(s.st_mtime for s in stats))
            )
        return result

    def used_bytes(self) -> int:
        return sum(media.size_bytes for media in self.stored())

    def delete(self, code: str) -> None:
        """Removes the names inside the store; a linked file loses only its name here."""
        for kind in _SUFFIX:
            path = self.path(code, kind)
            try:
                self._check_folders(path.parent)
            except FileNotFoundError:
                continue
            path.unlink(missing_ok=True)
