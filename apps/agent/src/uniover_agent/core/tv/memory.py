"""O que o agente lembra de cada TV entre dois comandos, num lugar só, pelo id da TV.

O id é o `tv_name`: o mesmo nome da pasta da TV e das chaves dela no cofre. Aqui ficam só os dados;
conexão, trava e tarefa são do objeto que as abriu e acabam com ele.
"""

from dataclasses import dataclass, field

from uniover_agent.core.tv.adb_permission import AdbFailures, AdbPermissionMemory
from uniover_agent.core.tv.apps import AppsMemory
from uniover_agent.core.tv.locator import TvIdentity, TvKnown
from uniover_agent.core.tv.permission import SamsungAccess
from uniover_agent.core.tv.prompt_lease import QuestionMemory
from uniover_agent.core.tv.session_types import OpeningFailures


@dataclass(slots=True)
class TvMemory:
    host: str
    known: TvKnown
    access: SamsungAccess = field(default_factory=SamsungAccess)
    adb_permission: AdbPermissionMemory = field(default_factory=AdbPermissionMemory)
    question: QuestionMemory = field(default_factory=QuestionMemory)
    opening: OpeningFailures = field(default_factory=OpeningFailures)
    adb_failures: AdbFailures = field(default_factory=AdbFailures)
    apps: AppsMemory = field(default_factory=AppsMemory)


class TvMemories:
    """Uma memória por TV: nasce no primeiro uso e some inteira quando a TV sai ou muda."""

    def __init__(self) -> None:
        self._by_id: dict[str, TvMemory] = {}

    def of(self, tv_id: str, host: str, known: TvKnown) -> TvMemory:
        """A memória desta TV; outro endereço, ou outro aparelho com este id, começa do zero."""
        memory = self._by_id.get(tv_id)
        identity = TvIdentity((known.hint,) if known.hint else (), known.mac)
        if memory is None or memory.host != host or memory.known.conflicts(identity):
            memory = self._by_id[tv_id] = TvMemory(host, known)
        return memory

    def forget(self, tv_id: str) -> None:
        self._by_id.pop(tv_id, None)
