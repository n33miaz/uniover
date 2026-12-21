"""Fila de mídia da caixa de entrada (ADR 0040): decide o que baixar e transcrever, sem disco."""

from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import time
from typing import Final, Literal

Decision = Literal["pending", "transcribe", "keep", "trash"]

DEFAULT_DOWNLOAD_DECISIONS: Final[frozenset[str]] = frozenset({"transcribe", "keep"})
DEFAULT_WINDOW_START: Final = time(1, 0)
DEFAULT_WINDOW_END: Final = time(6, 0)
DEFAULT_MIN_GAP_SECONDS: Final = 30.0
DEFAULT_DISK_CAP_BYTES: Final = 10 * 1024**3


@dataclass(frozen=True, slots=True)
class MediaItem:
    code: str
    url: str
    decision: Decision


@dataclass(frozen=True, slots=True)
class StoredMedia:
    """Um vídeo que já está no disco, com o tamanho de todos os seus arquivos."""

    code: str
    size_bytes: int
    modified_at: float


@dataclass(frozen=True, slots=True)
class MediaPolicy:
    download_decisions: frozenset[str] = DEFAULT_DOWNLOAD_DECISIONS
    window_start: time = DEFAULT_WINDOW_START
    window_end: time = DEFAULT_WINDOW_END
    min_gap_seconds: float = DEFAULT_MIN_GAP_SECONDS
    disk_cap_bytes: int = DEFAULT_DISK_CAP_BYTES


def in_window(now: time, start: time, end: time) -> bool:
    """`start` inclusive, `end` exclusive; atravessa a meia-noite; iguais = sempre fechada."""
    if start == end:
        return False
    if start < end:
        return start <= now < end
    return now >= start or now < end


def codes_to_evict(
    stored: Iterable[StoredMedia], cap_bytes: int, keep: frozenset[str] = frozenset()
) -> list[str]:
    """Códigos a apagar, do mais antigo ao mais novo, até caber no teto. Os de `keep` ficam."""
    items = sorted(stored, key=lambda media: (media.modified_at, media.code))
    total = sum(media.size_bytes for media in items)
    evict: list[str] = []
    for media in items:
        if total <= cap_bytes:
            break
        if media.code in keep:
            continue
        evict.append(media.code)
        total -= media.size_bytes
    return evict


@dataclass(slots=True)
class MediaQueue:
    policy: MediaPolicy = field(default_factory=MediaPolicy)
    _items: dict[str, MediaItem] = field(default_factory=dict)
    _downloaded: set[str] = field(default_factory=set)
    _transcribed: set[str] = field(default_factory=set)
    _failed: set[str] = field(default_factory=set)
    _last_download_at: float | None = None
    _busy: str | None = None
    _busy_download: bool = False

    def sync(self, items: Iterable[MediaItem]) -> None:
        """Troca a lista; o item em andamento só sai da vaga em `end` (o processo ainda roda)."""
        self._items = {item.code: item for item in items}

    def deliverable(self, code: str) -> bool:
        """Se o site pode receber os arquivos do código: só item da caixa, fora da lixeira."""
        item = self._items.get(code)
        return item is not None and item.decision != "trash"

    def mark_downloaded(self, code: str) -> None:
        self._downloaded.add(code)

    def forget(self, code: str) -> None:
        """Arquivos fora do disco: só volta à fila quem espera a transcrição (senão o teto gira)."""
        item = self._items.get(code)
        if item is not None and item.decision == "transcribe" and code not in self._transcribed:
            self._downloaded.discard(code)

    def protected(self) -> frozenset[str]:
        """O que o teto não apaga: o item em andamento e o baixado que espera a transcrição."""
        waiting = {
            code
            for code, item in self._items.items()
            if item.decision == "transcribe"
            and code in self._downloaded
            and code not in self._transcribed | self._failed
        }
        return frozenset(waiting | ({self._busy} if self._busy else set()))

    def mark_transcribed(self, code: str) -> None:
        self._transcribed.add(code)

    def mark_failed(self, code: str) -> None:
        self._failed.add(code)

    def retry(self, code: str) -> None:
        self._failed.discard(code)

    @property
    def busy(self) -> str | None:
        return self._busy

    def next_download(
        self, monotonic: float, free_budget_bytes: int | None = None
    ) -> MediaItem | None:
        """O próximo a baixar, ou `None`: ocupado, no intervalo, sem orçamento ou nada pendente."""
        if self._busy is not None:
            return None
        if free_budget_bytes is not None and free_budget_bytes <= 0:
            return None
        last = self._last_download_at
        if last is not None and monotonic - last < self.policy.min_gap_seconds:
            return None
        for item in self._items.values():
            if (
                item.decision in self.policy.download_decisions
                and item.code not in self._downloaded
                and item.code not in self._failed
            ):
                return item
        return None

    def next_transcription(self, now: time) -> MediaItem | None:
        if self._busy is not None or not in_window(
            now, self.policy.window_start, self.policy.window_end
        ):
            return None
        for item in self._items.values():
            if (
                item.decision == "transcribe"
                and item.code in self._downloaded
                and item.code not in self._transcribed
                and item.code not in self._failed
            ):
                return item
        return None

    def begin(self, item: MediaItem, monotonic: float, *, download: bool) -> None:
        """Marca o item como em andamento; o intervalo dos downloads conta do início e do fim."""
        if self._busy is not None:
            raise RuntimeError(f"media slot busy with {self._busy}")
        self._busy = item.code
        self._busy_download = download
        if download:
            self._last_download_at = monotonic

    def end(self, monotonic: float) -> None:
        """Libera a vaga. Um download longo não encosta no próximo: o intervalo recomeça aqui."""
        if self._busy is not None and self._busy_download:
            self._last_download_at = monotonic
        self._busy = None
        self._busy_download = False
