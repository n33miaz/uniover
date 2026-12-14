"""O que o ícone da bandeja mostra: a cor, o recorte de "atualizando", texto e menu. Lógica pura.

O ícone só tem duas cores: verde (conectado, ou alguém vendo a tela) e vermelho (reconectando ou sem
conexão). Enquanto o agente verifica ou aplica uma atualização, o selo verde ganha um recorte
circular no canto inferior direito, aberto até a borda, com duas setas que giram devagar no começo,
rápido no meio e devagar no fim de cada meia volta. A falha de atualização não desenha nada no
ícone: ela aparece na legenda e no balão. O estado "vendo" passa à frente dos outros na legenda e
no menu.
"""

import math
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Final, Literal

import grapheme  # type: ignore[import-untyped]

from uniover_agent.core.net_status import NetProblem
from uniover_agent.core.pc.devices import clean_name
from uniover_agent.core.update_report import UPDATING_STALE_AFTER

ConnectionState = Literal["connected", "reconnecting", "error", "updating"]
TrayState = ConnectionState | Literal["viewing"]
MenuAction = Literal["stop_screen", "open", "status", "log", "update", "restart", "quit"]

# Desconectado há menos que isto é "reconectando" (queda de rede, API acordando); depois disso é
# erro.
RECONNECT_GRACE: Final = timedelta(minutes=3)
# O agente regrava o `last-alive` a cada minuto: sem sinal por tanto tempo, o processo parou ou
# travou.
HEARTBEAT_STALE: Final = timedelta(minutes=5)
# Resultados da atualização que pedem atenção do dono (o selo aparece enquanto valerem).
ATTENTION_OUTCOMES: Final = frozenset({"failed", "blocked", "rolled_back"})
# Só estes resultados abrem o balão do Windows: o resto é a rotina e não interrompe ninguém.
BALLOON_OUTCOMES: Final = frozenset({"failed", "rolled_back"})
# Uma falha mais velha que isto não vira balão num ícone que acabou de abrir.
BALLOON_FRESH_FOR: Final = timedelta(hours=24)
# O app reabre a tela ao fim da vida de cada sessão: voltar dentro deste prazo é a mesma
# visualização, sem balão novo.
VIEWING_RESUMES_WITHIN: Final = timedelta(seconds=30)
TOOLTIP_LIMIT: Final = 120

# Os `.ico` da bandeja: duas cores e, para "atualizando", as voltas das setas e a abertura.
ICON_CONNECTED: Final = "connected.ico"
ICON_ERROR: Final = "error.ico"
# Estados em vermelho; os demais, em verde. "Reconectando" é vermelho porque o PC ainda não está
# conectado (a legenda diz que é passageiro).
RED_STATES: Final = frozenset({"reconnecting", "error"})
# As duas setas são iguais: 18 posições de 10 graus cobrem a meia volta que se repete.
SPIN_FRAMES: Final = 18
FADE_FRAMES: Final = 3
# O ritmo com que o anfitrião troca de quadro: a cada `SPIN_TICK_MS` mostra o próximo item de
# `spin_schedule()`, e cada meia volta dura `SPIN_CYCLE_MS`.
SPIN_TICK_MS: Final = 40
SPIN_CYCLE_MS: Final = 1400
FADE_FRAME_MS: Final = 60

_STATE_TEXT: Final[dict[TrayState, str]] = {
    "connected": "conectado",
    "reconnecting": "reconectando",
    "error": "sem conexão",
    "updating": "atualizando",
    "viewing": "tela sendo vista",
}
_VIEWING_TITLE: Final = "UniOver: um aparelho está vendo a tela"
# O host WinForms corta a legenda em 63 unidades UTF-16.
_VIEWING_TOOLTIP_LIMIT: Final = 63
# Uma queda mais curta que isto não ganha motivo: um tropeço de DNS não vira "sem internet".
NET_PROBLEM_AFTER: Final = timedelta(seconds=60)
# Motivo da queda, curto (cabe na legenda do ícone, cortada em 63 caracteres, e na linha de estado
# do menu). A cor do ícone continua a do estado: só o texto fica mais preciso.
_PROBLEM_TEXT: Final[dict[NetProblem, str]] = {
    "no_internet": "sem internet em casa",
    "api_down": "servidor fora do ar",
    "no_network": "PC sem rede",
}
# O que fazer, em português simples (menu e item "Status").
_PROBLEM_HINT: Final[dict[NetProblem, str]] = {
    "no_internet": (
        "A internet de casa caiu. Para o celular voltar a controlar já, ligue-o ao PC por cabo "
        "USB e ative o compartilhamento de internet, sem tirar o PC do Wi-Fi de casa."
    ),
    "api_down": (
        "A internet funciona, mas o servidor do UniOver não respondeu. O agente volta sozinho "
        "quando ele voltar."
    ),
    "no_network": (
        "Este PC não está em nenhuma rede. Confira o Wi-Fi ou o cabo e se o roteador está ligado."
    ),
}


@dataclass(frozen=True, slots=True)
class TrayInputs:
    """Tudo que a decisão precisa, já lido dos arquivos pequenos de `runtime`."""

    now: datetime
    connected: bool = False
    # Quando `connected` mudou pela última vez (nulo se ninguém soube dizer).
    since: datetime | None = None
    power: str = "unknown"
    tv_name: str = "TV"
    update_outcome: str = "not_checked"
    update_checked_at: datetime | None = None
    # Há quanto tempo o agente deu sinal de vida; nulo quando não há como saber.
    heartbeat_age: timedelta | None = None
    # Por que o agente não alcança a API, segundo ele mesmo (nulo quando não se sabe).
    net_problem: NetProblem | None = None
    # Identificador da visualização da tela em curso; nulo quando ninguém está vendo.
    screen_session: str | None = None
    screen_device_name: str | None = None


@dataclass(frozen=True, slots=True)
class TrayView:
    state: TrayState
    attention: bool
    title: str
    # Motivo da queda, só quando sem conexão há algum tempo e o agente soube dizer.
    problem: NetProblem | None = None
    # A visualização que o "Parar de mostrar a tela" encerra; nulo esconde o item do menu.
    screen_session: str | None = None

    @property
    def status_text(self) -> str:
        """A linha de estado do menu: o motivo da queda, quando há, no lugar do estado."""
        text = _PROBLEM_TEXT[self.problem] if self.problem else _STATE_TEXT[self.state]
        return text[:1].upper() + text[1:]

    @property
    def hint(self) -> str:
        """O que fazer com a queda (vazio quando não há motivo conhecido)."""
        return _PROBLEM_HINT[self.problem] if self.problem else ""

    @property
    def icon_file(self) -> str:
        """O `.ico` parado desta vista: vermelho, verde ou, atualizando, o 1º quadro da volta."""
        if self.state == "updating":
            return spin_files()[0]
        return ICON_ERROR if self.state in RED_STATES else ICON_CONNECTED

    @property
    def spinning(self) -> bool:
        """Verdadeiro quando o ícone anima (só enquanto atualiza)."""
        return self.state == "updating"


def spin_files() -> tuple[str, ...]:
    """As voltas das setas, em ordem; o anfitrião repete até a atualização acabar."""
    return tuple(f"updating-{step:02d}.ico" for step in range(SPIN_FRAMES))


def spin_schedule() -> tuple[str, ...]:
    """O `.ico` de cada tique (`SPIN_TICK_MS`) de uma meia volta, com a velocidade suave (senoidal):
    parte devagar, acelera no meio e desacelera até parar na posição de partida."""
    ticks = SPIN_CYCLE_MS // SPIN_TICK_MS
    names = spin_files()
    return tuple(
        names[round(SPIN_FRAMES * (1 - math.cos(math.pi * tick / ticks)) / 2) % SPIN_FRAMES]
        for tick in range(ticks)
    )


def fade_in_files() -> tuple[str, ...]:
    """O recorte abrindo (do quase fechado ao aberto); ao fim da atualização, toca ao contrário."""
    return tuple(f"updating-fade-{step}.ico" for step in range(1, FADE_FRAMES + 1))


def fade_out_files() -> tuple[str, ...]:
    """O recorte fechando. Não termina em cor nenhuma: o anfitrião fica no `icon` do estado que
    chegou (verde ou vermelho), sem mostrar um verde de passagem num agente desconectado."""
    return tuple(reversed(fade_in_files()))


def _tv_text(inputs: TrayInputs) -> str:
    if inputs.power == "on":
        return f"{inputs.tv_name} ligada"
    if inputs.power == "off":
        return f"{inputs.tv_name} desligada"
    return inputs.tv_name


def decide_state(inputs: TrayInputs) -> TrayState:
    """O aviso de que alguém vê a tela nunca é encoberto por outro estado."""
    return "viewing" if inputs.screen_session else connection_state(inputs)


def connection_state(inputs: TrayInputs) -> ConnectionState:
    """Atualizando manda (o agente reinicia no meio); sem sinal de vida é erro mesmo se o arquivo
    diz "conectado"."""
    if inputs.update_outcome == "updating" and (
        inputs.update_checked_at is None
        or inputs.now - inputs.update_checked_at <= UPDATING_STALE_AFTER
    ):
        return "updating"
    if inputs.heartbeat_age is not None and inputs.heartbeat_age > HEARTBEAT_STALE:
        return "error"
    if inputs.connected:
        return "connected"
    if inputs.since is None or inputs.now - inputs.since <= RECONNECT_GRACE:
        return "reconnecting"
    return "error"


def needs_attention(inputs: TrayInputs) -> bool:
    return inputs.update_outcome in ATTENTION_OUTCOMES


def net_problem(state: TrayState, inputs: TrayInputs) -> NetProblem | None:
    """O motivo vale só para "reconectando" ou "sem conexão", e depois de um minuto de queda."""
    if state not in {"reconnecting", "error"} or inputs.net_problem is None:
        return None
    if inputs.heartbeat_age is not None and inputs.heartbeat_age > HEARTBEAT_STALE:
        return None  # o agente parou: o motivo gravado por ele já não vale (o cabo não resolve)
    if inputs.since is None or inputs.now - inputs.since < NET_PROBLEM_AFTER:
        return None
    return inputs.net_problem


def _truncate_to_utf16_graphemes(text: str, limit: int) -> str:
    """Trunca `text` para no máximo `limit` unidades UTF-16 em fronteiras de grafemas."""
    # Itera pelos grafemas e acumula até estourar o limite UTF-16.
    graphemes = list(grapheme.graphemes(text))
    result = []
    utf16_count = 0
    for g in graphemes:
        g_utf16 = len(g.encode("utf-16-le")) // 2
        if utf16_count + g_utf16 > limit:
            break
        result.append(g)
        utf16_count += g_utf16
    return "".join(result)


def tooltip(
    state: TrayState, attention: bool, inputs: TrayInputs, problem: NetProblem | None = None
) -> str:
    """Texto do balãozinho ao parar o mouse; o Windows corta em 127 caracteres, então fica curto."""
    text = f"UniOver: {_PROBLEM_TEXT[problem] if problem else _STATE_TEXT[state]}"
    if state == "viewing":
        # O nome vem do aparelho: sem controle nem formatação invisível; vazio fica a legenda
        # genérica. O host WinForms corta a legenda em 63 unidades UTF-16; truncamos em
        # fronteiras de grafema para não partir emoji/compostos.
        name = clean_name(inputs.screen_device_name, fallback="")
        if name:
            label = f"UniOver: tela vista por {name}"
            return _truncate_to_utf16_graphemes(label, _VIEWING_TOOLTIP_LIMIT).rstrip()
        text = _VIEWING_TITLE
    if state == "connected":
        text += f" - {_tv_text(inputs)}"
    if attention and state != "viewing":  # o ícone não desenha o aviso: a legenda diz
        text += " - atenção: falha na atualização"
    return text[:TOOLTIP_LIMIT]


def view_of(inputs: TrayInputs) -> TrayView:
    state = decide_state(inputs)
    attention = needs_attention(inputs)
    problem = net_problem(state, inputs)
    return TrayView(
        state, attention, tooltip(state, attention, inputs, problem), problem, inputs.screen_session
    )


def status_summary(view: TrayView, inputs: TrayInputs, version: str | None) -> str:
    """O que o item "Status" mostra: uma linha por assunto, sem dado pessoal."""
    link = connection_state(inputs)
    lines = [f"Agente: {_PROBLEM_TEXT[view.problem] if view.problem else _STATE_TEXT[link]}"]
    if link == "connected":
        lines.append(f"TV: {_tv_text(inputs)}")
    if view.screen_session:
        lines.append("Tela: um aparelho está vendo")
    if view.hint:
        lines.append(view.hint)
    if view.attention:
        lines.append("Atualização: falhou; veja o registro")
    elif inputs.update_outcome == "updating":
        lines.append("Atualização: em andamento")
    if version:
        lines.append(f"Versão: {version[:12]}")
    return "\n".join(lines)


@dataclass(frozen=True, slots=True)
class MenuEntry:
    action: MenuAction
    label: str
    default: bool = False


# `None` é um separador. O "Sair" só fecha o ícone: o agente segue (ver `adapters/tray.py`).
# O "Parar de mostrar a tela" só aparece enquanto alguém vê (ver `TrayView.screen_session`).
MENU: Final[tuple[MenuEntry | None, ...]] = (
    MenuEntry("stop_screen", "Parar de mostrar a tela"),
    MenuEntry("open", "Abrir UniOver", default=True),
    MenuEntry("status", "Status"),
    MenuEntry("log", "Ver Registro"),
    None,
    MenuEntry("update", "Atualizar Agora"),
    MenuEntry("restart", "Reiniciar"),
    None,
    MenuEntry("quit", "Sair"),
)


def menu_for(screen_session: str | None) -> tuple[MenuEntry | None, ...]:
    """Os itens visíveis agora: sem ninguém vendo a tela, não há o que parar."""
    if screen_session:
        return MENU
    return tuple(entry for entry in MENU if entry is None or entry.action != "stop_screen")


def should_notify_update_failure(
    outcome: str, checked_at: datetime | None, last_notified: str | None, now: datetime
) -> bool:
    """Balão só numa falha nova: o mesmo resultado (mesmo `checked_at`) nunca avisa duas vezes."""
    if outcome not in BALLOON_OUTCOMES or checked_at is None:
        return False
    if now - checked_at > BALLOON_FRESH_FOR:
        return False
    return checked_at.isoformat() != last_notified
