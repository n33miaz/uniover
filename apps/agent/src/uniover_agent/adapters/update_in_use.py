"""Espera da atualização enquanto a TV ou o controle do PC estão em uso.

Só lê e grava as marcas em `runtime`; `self_update` reexporta tudo, com os mesmos objetos.
"""

import logging
import math
from pathlib import Path

from uniover_agent.adapters.current_pointer import base_of

_log = logging.getLogger("uniover_agent.adapters.self_update")

# A TV conta como em uso se alguém a usou há menos disto (a marca `runtime\tv-last-use`, ver
# `tv_in_use`), e a atualização espera até este teto antes de ir assim mesmo.
# A atualização é aplicada logo; a espera só existe porque a troca por reinício derruba o agente
# por uns 5 a 15 s (com a TV ou o PC em uso, espera ficar 60 s parado, no máximo 10 min).
TV_IDLE_SECONDS = 60.0
TV_MAX_DEFER_SECONDS = 600.0
TV_LAST_USE_FILE = "tv-last-use"
# A mesma marca para o controle do PC (ver `pc_in_use`): a atualização espera por qualquer uma.
PC_LAST_USE_FILE = "pc-last-use"
TV_WAIT_FILE = ".update-waiting-for-tv"
TV_AGAIN_FLAG = "again"


def _used_within(path: Path, now: float, idle_seconds: float) -> bool:
    if idle_seconds <= 0:
        return False
    try:
        stamp = path.stat().st_mtime
    except OSError:
        return False
    return -idle_seconds < now - stamp < idle_seconds


def pc_in_use(source: Path, now: float, idle_seconds: float = TV_IDLE_SECONDS) -> bool:
    r"""Alguém controlou o PC (touchpad, teclado, mídia) há menos de `idle_seconds`?

    O agente em execução grava o instante do último comando `pc.*` executado como a data de
    `runtime\pc-last-use`, do mesmo jeito que faz com a TV. Sem o arquivo conta como parado."""
    return _used_within(base_of(source) / "runtime" / PC_LAST_USE_FILE, now, idle_seconds)


def control_in_use(source: Path, now: float, idle_seconds: float = TV_IDLE_SECONDS) -> bool:
    """A TV ou o controle do PC foram usados há pouco? É o que adia a atualização do agente."""
    return tv_in_use(source, now, idle_seconds) or pc_in_use(source, now, idle_seconds)


def tv_in_use(source: Path, now: float, idle_seconds: float = TV_IDLE_SECONDS) -> bool:
    """Alguém usou a TV há menos de `idle_seconds`?

    O agente em execução grava o instante do último uso real (comando, toque na tela do controle)
    como a data de `runtime\\tv-last-use`; aqui só se lê essa data. Sem o arquivo (agente sem TV,
    agente antigo, supervisor que ainda não o criou) a TV conta como parada, como antes. Uma data
    no futuro além da janela é relógio errado e também não prova uso."""
    if idle_seconds <= 0:
        return False
    try:
        stamp = (base_of(source) / "runtime" / TV_LAST_USE_FILE).stat().st_mtime
    except OSError:
        return False
    return -idle_seconds < now - stamp < idle_seconds


def _clear_tv_wait(source: Path) -> None:
    try:
        (base_of(source) / "runtime" / TV_WAIT_FILE).unlink(missing_ok=True)
    except OSError:
        _log.debug("não consegui apagar a marca de espera pela TV")


def _read_tv_wait(path: Path) -> tuple[str, float, bool] | None:
    """O relógio da espera: (commit, início, a TV voltou a ser usada na checagem anterior)."""
    try:
        sha, _, rest = path.read_text(encoding="utf-8").strip().partition("|")
        stamp, _, flag = rest.partition("|")
        since = float(stamp)
    except OSError, ValueError:
        return None
    # Com `nan` as comparações de `should_wait_for_tv` falham e o teto nunca chega.
    return (sha, since, flag == TV_AGAIN_FLAG) if math.isfinite(since) else None


def _write_tv_wait(path: Path, sha: str, since: float, *, again: bool) -> bool:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        flag = f"|{TV_AGAIN_FLAG}" if again else ""
        path.write_text(f"{sha}|{since:.0f}{flag}\n", encoding="utf-8")
    except OSError:
        return False
    return True


def settle_tv_wait(source: Path, *, in_use: bool, max_defer_seconds: float) -> None:
    """Começo de toda checagem: a TV parada fecha ou mantém o relógio da espera.

    Aplicada uma vez, ANTES de qualquer desfecho antecipado da checagem (consulta que falha, versão
    bloqueada ou adiada, pouco espaço), senão uma TV que já parou deixaria o relógio velho para
    sempre. Com a TV em uso nada muda. Parada, o relógio é apagado, salvo se a checagem anterior
    terminou com a TV voltando a ser usada durante a preparação (`mark_tv_busy_again`): então só a
    marca `again` cai, o início continua valendo até a troca, e a TV já precisou ficar parada pela
    janela inteira (`tv_in_use`) para este ponto ser alcançado."""
    if in_use and max_defer_seconds > 0:
        return
    path = base_of(source) / "runtime" / TV_WAIT_FILE
    state = _read_tv_wait(path)
    if state is None:
        return
    if state[2]:
        _write_tv_wait(path, state[0], state[1], again=False)
    else:
        _clear_tv_wait(source)


def should_wait_for_tv(
    source: Path,
    now: float,
    *,
    sha: str,
    in_use: bool,
    max_defer_seconds: float = TV_MAX_DEFER_SECONDS,
) -> bool:
    """A atualização para `sha` deve esperar a TV parar? Espera no máximo `max_defer_seconds`.

    O relógio da espera começa na primeira checagem em que havia atualização e a TV estava em uso,
    e fica em `runtime\\.update-waiting-for-tv` (`sha|epoch[|again]`; um reinício do agente não o
    zera, senão reinícios seguidos adiariam para sempre). Vale o início MAIS ANTIGO: outro commit
    no meio da espera só troca o `sha` (informativo), e uma checagem que falha não o apaga, senão
    uma TV usada o tempo todo nunca deixaria o teto de 24 h chegar. Só se apaga com a versão atual
    em dia, depois da troca ou pela regra de `settle_tv_wait`. Se o relógio não puder ser gravado
    (disco), não espera: sem como contar, o teto não se faria valer."""
    if not in_use or max_defer_seconds <= 0:
        return False
    path = base_of(source) / "runtime" / TV_WAIT_FILE
    state = _read_tv_wait(path)
    since = state[1] if state is not None and state[1] <= now else now
    if state is None or state[1] > now or state[0] != sha:
        if not _write_tv_wait(path, sha, since, again=state is not None and state[2]):
            return False
    return now - since < max_defer_seconds


def mark_tv_busy_again(source: Path, sha: str) -> None:
    """A TV voltou a ser usada enquanto a candidata era preparada: a próxima checagem não pode
    apagar o relógio só porque a TV já estava parada quando ela começou."""
    path = base_of(source) / "runtime" / TV_WAIT_FILE
    state = _read_tv_wait(path)
    if state is not None:
        _write_tv_wait(path, sha, state[1], again=True)
