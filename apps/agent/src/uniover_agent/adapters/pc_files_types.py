"""Types of the `files` worker: the offer the agent hands to it and what it needs of a store."""

import json
from collections.abc import Sequence
from contextlib import AbstractContextManager
from dataclasses import dataclass
from typing import Any, Protocol

from uniover_agent.adapters.pc_files_store import Limits
from uniover_agent.config_checks import IceServer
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


def ice_servers_to_wire(servers: Sequence[IceServer]) -> list[dict[str, Any]]:
    """As JSON for the pipe of the worker, the only place where the credential is written out."""
    return [
        {
            "urls": list(server.urls),
            **{
                name: secret.get_secret_value()
                for name, secret in (
                    ("username", server.username),
                    ("credential", server.credential),
                )
                if secret is not None
            },
        }
        for server in servers
    ]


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
    ice_servers: tuple[IceServer, ...] = ()

    @classmethod
    def parse(cls, line: bytes) -> WorkerOffer:
        data = json.loads(line)
        limits, job = Limits(**data.pop("limits")), Job.from_wire(data.pop("job"))
        ranges, roots = tuple(data.pop("extra_ranges")), tuple(data.pop("roots"))
        servers = tuple(map(IceServer.model_validate, data.pop("ice_servers", ())))
        return cls(
            **data,
            extra_ranges=ranges,
            roots=roots,
            limits=limits,
            job=job,
            ice_servers=servers,
        )
