"""What the service, the store and the worker process of the files say to each other."""

from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass
from typing import Any, Final, Literal, Protocol, Self

from uniover_agent.core.pc.files.messages import Listed
from uniover_agent.core.pc.files.paths import FileRefusedError

Kind = Literal["put", "get"]
Conflict = Literal["rename", "replace", "refuse"]
INBOX: Final = "inbox"
INBOX_LABEL: Final = "Arquivos recebidos"


@dataclass(frozen=True, slots=True)
class Job:
    """One accepted transfer. `stamp` is the time of change of a file being fetched."""

    transfer: str
    kind: Kind
    path: tuple[str, ...]
    size: int
    offset: int
    conflict: Conflict = "rename"
    stamp: int = 0
    root: str = INBOX

    def to_wire(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_wire(cls, data: dict[str, Any]) -> Self:
        return cls(**{**data, "path": tuple(data["path"])})


class ListedPage(Protocol):
    @property
    def entries(self) -> Sequence[Listed]: ...
    @property
    def next(self) -> int | None: ...


class FileStore(Protocol):
    """The confined store, as the service uses it (always in another thread)."""

    def list(
        self, path: Sequence[str] = (), after: int = 0, *, recent: bool = False
    ) -> ListedPage: ...

    def state(self, path: Sequence[str]) -> tuple[int, int]: ...

    def taken(self, path: Sequence[str]) -> bool: ...

    def begin(self, transfer: str, size: int) -> int: ...

    def finish(
        self,
        transfer: str,
        size: int,
        path: Sequence[str],
        *,
        replace: bool = False,
        refuse: bool = False,
    ) -> str: ...

    def identity(self, path: Sequence[str]) -> str:
        """Which very file is there now; another one, or the same one changed, has another."""
        ...

    def discard(self, path: Sequence[str], identity: str) -> bool:
        """Removes for good the file with this `identity`; `False` leaves any other one there."""
        ...

    def cancel(self, transfer: str) -> None: ...

    def clean_parts(self, transfer: str | None = None) -> int:
        """Removes the parts left behind; with `transfer`, also makes room for its new one."""
        ...


class SentFiles(Protocol):
    """The copies the agent placed in the inbox for the phone (always in another thread)."""

    def downloaded(self, store: FileStore, path: Sequence[str]) -> None:
        """The phone has the whole file. One that the agent did not place is left alone."""
        ...

    def expire(self) -> int: ...


@dataclass(frozen=True, slots=True)
class Root[S: FileStore]:
    """One allowed folder. The list of them is closed, and only this PC makes it."""

    id: str
    label: str
    store: S


def finish(store: FileStore, job: Job, *, may_replace: bool = False) -> None:
    """Gives a whole received file its final name, by the rule the person chose. Only the agent can
    ask whether the device `may_replace` a file: the worker refuses and leaves the whole part, and
    the agent gives it its name when the phone begins it again."""
    if job.conflict == "replace" and not may_replace:
        raise FileRefusedError("changed")
    store.finish(
        job.transfer,
        job.size,
        job.path,
        replace=job.conflict == "replace",
        refuse=job.conflict == "refuse",
    )


# The transfer that ended in the worker and whether the whole file went through.
OnEnd = Callable[[str, bool], None]


class FilesChannel(Protocol):
    """The worker process that owns the `files` channel of one offer."""

    async def accept_offer(
        self, sdp: str, token: str, ttl_seconds: int, lifetime_seconds: int, job: Job
    ) -> str: ...

    async def open(self, job: Job) -> None:
        """Another accepted transfer goes through the channel that is already open."""
        ...

    async def drop(self, transfer: str) -> None:
        """Returns once the worker no longer touches that transfer."""
        ...

    def stop(self) -> None: ...

    async def wait(self) -> None: ...


ChannelFactory = Callable[[OnEnd], FilesChannel]


class ControlChannel(Protocol):
    """The direct control channel every `files` channel hangs from."""

    @property
    def session_id(self) -> str | None: ...
    @property
    def authenticated(self) -> bool: ...
