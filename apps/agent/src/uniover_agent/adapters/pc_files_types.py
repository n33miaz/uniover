"""Types of the `files` worker: the offer the agent hands to it and what it needs of a store."""

import json
from collections.abc import Sequence
from contextlib import AbstractContextManager
from dataclasses import dataclass
from typing import Protocol

from uniover_agent.adapters.pc_files_store import Limits
from uniover_agent.core.pc.files.transfer import INBOX, FileStore, Job


class OpenedFile(Protocol):
    @property
    def size(self) -> int: ...
    @property
    def stamp(self) -> int: ...

    def block(self, offset: int) -> tuple[bytes, bytes]: ...


class TransferStore(FileStore, Protocol):
    def write(self, transfer: str, size: int, offset: int, data: bytes, digest: bytes) -> int: ...

    def read(self, path: Sequence[str]) -> AbstractContextManager[OpenedFile]: ...


@dataclass(frozen=True, slots=True)
class WorkerOffer:
    sdp: str
    token: str
    token_ttl: float
    lifetime: float
    idle: float
    extra_ranges: tuple[str, ...]
    limits: Limits
    job: Job
    roots: tuple[str, ...] = (INBOX,)

    @classmethod
    def parse(cls, line: bytes) -> WorkerOffer:
        data = json.loads(line)
        limits, job = Limits(**data.pop("limits")), Job.from_wire(data.pop("job"))
        ranges, roots = tuple(data.pop("extra_ranges")), tuple(data.pop("roots"))
        return cls(**data, extra_ranges=ranges, roots=roots, limits=limits, job=job)
