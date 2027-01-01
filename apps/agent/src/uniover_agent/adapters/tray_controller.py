r"""O comportamento do ícone da bandeja, sem Windows nem pystray: o que cada item do menu faz e
quando avisar.

`adapters/tray.py` liga isto ao pystray; os testes ligam a fakes. Regras que moram aqui:

- "Sair" só fecha o ícone. Deixa `runtime\tray-closed` (para o supervisor não o reabrir sozinho) e
  para o ícone; o agente não é tocado. O ícone volta pelo atalho "uniover" do menu Iniciar ou
  no próximo logon.
- Nenhum balão de rotina abre sozinho: a tela sendo vista e a falha de atualização aparecem na
  legenda do ícone e no menu. Só abre balão o que a pessoa pede no menu ("Status" e "Ver Registro"
  sem registro).
- `TrayEnv.automatic_balloons` (desligado) liga os dois balões automáticos: a falha de atualização,
  uma vez por resultado (a lembrança fica em `runtime\tray-notified.json`, então reabrir o ícone não
  repete o aviso), e o começo de uma visualização da tela.
- A trava da tela de bloqueio que precisa ser ligada de novo (ADR 0042) é a exceção: um balão por
  mudança, com ou sem `automatic_balloons`. O agente deixa a mudança em `LOCK_CHANGE_FILE`; a
  lembrança do aviso fica em `LOCK_WARNED_FILE` e vale também depois de reabrir o ícone.
- O ajudante da tela de bloqueio com código diferente do deste agente é outra: um balão por versão
  do código (`HELPER_CHANGE_FILE` e `HELPER_WARNED_FILE`). O comando que o instala de novo só vai
  no balão quando é provado que ele é anterior.
- O item da trava liga, atualiza ou desliga, conforme o que o agente deixou em `LOCK_CHANGE_FILE`, e
  só existe com o serviço instalado. O pedido de administrador só nasce do clique, um por vez e fora
  da thread do menu; a recusa e a falha viram um balão curto. O código nunca passa por aqui.
- O item dos arquivos desliga na hora ou pede ao agente a janela que os liga; os avisos dele estão
  em `tray_files.py`.
- "Parar de mostrar a tela" pede o fim da visualização que o menu mostrava, nunca de outra.
- Qualquer erro do próprio ícone vira ocorrência de diagnóstico (componente `tray`), que o agente
  envia à API.
"""

import json
import logging
import re
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import datetime
from pathlib import Path
from typing import Final, Literal

from uniover_agent.adapters.installed_helper import HELPER_CHANGE_FILE, HelperChange
from uniover_agent.adapters.tray_files import FilesTray
from uniover_agent.adapters.unlock_candidates import (
    LOCK_CHANGE_FILE,
    LOCK_OFF,
    LOCK_UP_TO_DATE,
)
from uniover_agent.core.diagnostics import describe_exception
from uniover_agent.core.tray_model import (
    APP_NAME,
    HEARTBEAT_STALE,
    LOCK_LABELS,
    VIEWING_RESUMES_WITHIN,
    LockStep,
    TrayInputs,
    TrayView,
    should_notify_update_failure,
    status_summary,
    view_of,
)
from uniover_agent.core.tray_promotion import PromotionResult, promote_once
from uniover_agent.ports.diagnostics import Severity
from uniover_agent.ports.tray import NotifyIconSettings, PromotionMarker

_log = logging.getLogger(__name__)

CLOSED_FLAG: Final = "tray-closed"
NOTIFIED_FILE: Final = "tray-notified.json"
LOCK_WARNED_FILE: Final = "unlock-warned"
HELPER_WARNED_FILE: Final = "helper-warned"
HELPER_TITLE: Final = "Controle na Tela de Bloqueio"
_LOCK_CHANGE: Final = re.compile(rf"{LOCK_UP_TO_DATE}|[0-9a-f]{{64}}")
LOCK_TITLE: Final = "Trava da Tela de Bloqueio"
_LOCK_REASON: Final = (
    "Este PC foi pareado de novo ou o servidor trocou a chave. Para liberar a tela de bloqueio "
    "pelo celular, "
)
LOCK_MESSAGE: Final = f"{_LOCK_REASON}ligue a trava de novo: uniover-agent secure-desktop lock-on"
# Com o item no menu, o aviso aponta para ele.
LOCK_MENU_MESSAGE: Final = f'{_LOCK_REASON}use "{LOCK_LABELS["update"]}" no ícone do UniOver.'
FILES_TITLE: Final = "Arquivos pelo Celular"
FILES_FAILED: Final = "Não consegui mudar os arquivos pelo celular. Veja o registro."
FILES_NO_AGENT: Final = (
    "O agente do UniOver não está rodando. Espere ele voltar e tente ligar os arquivos de novo."
)
LOCK_FAILED: Final = "Não consegui pedir a mudança da trava. Veja o registro."
TITLE: Final = APP_NAME
VIEWING_TITLE: Final = "Tela do PC"
VIEWING_MESSAGE: Final = (
    "Um aparelho está vendo a tela deste PC. Para encerrar, use "
    '"Parar de mostrar a tela" no ícone do UniOver.'
)
PROMOTE_EVERY_SECONDS: Final = 3.0
PROMOTE_FOR_SECONDS: Final = 120.0

Record = Callable[[str, Severity, str], None]


@dataclass(slots=True)
class TrayEnv:
    """O que o controlador pede ao mundo de fora (cada peça é trocada por um falso nos testes)."""

    base: Path
    now: Callable[[], datetime]
    read_inputs: Callable[[datetime], TrayInputs]
    open_url: Callable[[str], None]
    open_file: Callable[[Path], None]
    # Devolve se o aviso foi entregue (sem ícone na bandeja ainda, não há como mostrar balão).
    notify: Callable[[str, str], bool]
    stop: Callable[[], None]
    # Pede o fim daquela visualização da tela; `False` se ela já tinha acabado.
    stop_screen: Callable[[str], bool]
    record: Callable[[str, Severity, str], None]
    site_url: str
    version: Callable[[], str | None] = lambda: None
    # Balões que ninguém pediu (tela sendo vista, falha de atualização). Os do menu não dependem
    # disto.
    automatic_balloons: bool = False
    # O serviço da tela de bloqueio está instalado? Só é perguntado com a trava oferecida.
    lock_installed: Callable[[], bool] = lambda: False
    # Muda a trava e espera o fim; devolve a frase do que impediu, ou vazio.
    switch_lock: Callable[[Literal["on", "off"]], str] = lambda _: LOCK_FAILED
    # Desliga os arquivos e espera o fim; devolve a frase do que impediu, ou vazio.
    files_off: Callable[[], str] = lambda: FILES_FAILED


class TrayController:
    def __init__(self, env: TrayEnv) -> None:
        self._env = env
        self.view: TrayView | None = None
        self.inputs: TrayInputs | None = None
        # O último aviso dado nesta execução: vale mesmo se o disco não deixar gravar a lembrança.
        self._announced: str | None = None
        # O mesmo para a trava da tela de bloqueio.
        self._lock_warned: str | None = None
        # E para o ajudante da tela de bloqueio.
        self._helper_warned: str | None = None
        # Preso enquanto um pedido da trava está aberto: outro clique não faz nada.
        self._lock_busy = threading.Lock()
        self._files = FilesTray(env.base)
        self._files_busy = threading.Lock()
        # Quando a visualização já avisada foi vista pela última vez (nulo: a próxima é nova).
        self._viewing_seen: datetime | None = None
        # O identificador da última sessão notificada ou emendada (some junto com `_viewing_seen`).
        self._viewing_session: str | None = None
        # A que o dono mandou parar: segue visível até o processo da tela sair.
        self._stopped_screen: str | None = None

    # -- sinais para o supervisor
    # ------------------------------------------------------------------------

    def _signal(self, name: str) -> None:
        runtime = self._env.base / "runtime"
        runtime.mkdir(parents=True, exist_ok=True)
        (runtime / name).touch()

    # -- itens do menu
    # ------------------------------------------------------------------------------------

    def handle(self, action: str, shown: str | None = None) -> None:
        """Executa um item do menu. Falha de um item vira diagnóstico e nunca derruba o ícone.

        `shown` é o que o menu mostrava quando o item foi escolhido: a visualização, em "Parar de
        mostrar a tela", ou o que o item da trava dizia fazer."""
        try:
            self._dispatch(action, shown)
        except Exception as exc:
            self._action_failed(action, exc)

    def _action_failed(self, action: str, exc: Exception) -> None:
        _log.warning("item do menu da bandeja falhou (%s)", action, exc_info=exc)
        self._env.record("tray.action_failed", "error", f"{action}: {describe_exception(exc)}")

    def _dispatch(self, action: str, shown: str | None) -> None:
        env = self._env
        if action == "stop_screen":
            if shown and env.stop_screen(shown):
                self._stopped_screen = shown
                # O aparelho que pedir a tela de novo começa outra visualização.
                self._viewing_seen = None
                self._viewing_session = None
        elif action == "open":
            env.open_url(env.site_url)
        elif action == "status":
            self.refresh()
            if self.view is not None and self.inputs is not None:
                env.notify(status_summary(self.view, self.inputs, env.version()), TITLE)
        elif action == "log":
            path = env.base / "logs" / "agent.log"
            if path.exists():
                env.open_file(path)
            else:
                env.notify("Ainda não há registro para mostrar.", TITLE)
        elif action in {"lock", "files"}:
            (self._start_lock if action == "lock" else self._start_files)(shown)
        elif action in {"update", "restart"}:
            # Sem balão: quem pediu já sabe.
            self._signal(f"{action}-now")
        elif action == "quit":
            # Só o ícone fecha: o agente e o supervisor seguem. Sem o sinal, o supervisor abriria o
            # ícone de novo.
            self._signal(CLOSED_FLAG)
            env.stop()
        else:
            raise ValueError(f"item de menu desconhecido: {action}")

    def _start_lock(self, step: str | None) -> None:
        if step not in LOCK_LABELS:
            raise ValueError("passo da trava desconhecido")
        if not self._lock_busy.acquire(blocking=False):
            return
        state = "off" if step == "off" else "on"
        try:
            threading.Thread(
                target=self._switch_lock, args=(state,), name="tray-lock", daemon=True
            ).start()
        except BaseException:
            self._lock_busy.release()
            raise

    def _switch_lock(self, state: Literal["on", "off"]) -> None:
        """Espera o pedido inteiro. Sem balão quando deu certo: o texto do item muda."""
        try:
            refusal = self._env.switch_lock(state)
            if refusal:
                self._env.notify(refusal, LOCK_TITLE)
        except Exception as exc:
            self._action_failed("lock", exc)
            self._env.notify(LOCK_FAILED, LOCK_TITLE)
        finally:
            self._lock_busy.release()

    def _start_files(self, step: str | None) -> None:
        if step == "on":
            # Quem mostra a janela é o agente: só ele segura a entrada do celular enquanto isso.
            age = self._env.read_inputs(self._env.now()).heartbeat_age
            if age is None or age > HEARTBEAT_STALE:
                self._env.notify(FILES_NO_AGENT, FILES_TITLE)
            else:
                self._files.ask_to_turn_on()
            return
        if step != "off":
            raise ValueError("passo dos arquivos desconhecido")
        if not self._files_busy.acquire(blocking=False):
            return
        try:
            threading.Thread(target=self._turn_files_off, name="tray-files", daemon=True).start()
        except BaseException:
            self._files_busy.release()
            raise

    def _turn_files_off(self) -> None:
        """Sem balão quando deu certo: o texto do item muda."""
        try:
            refusal = self._env.files_off()
            if refusal:
                self._env.notify(refusal, FILES_TITLE)
        except Exception as exc:
            self._action_failed("files", exc)
            self._env.notify(FILES_FAILED, FILES_TITLE)
        finally:
            self._files_busy.release()

    # -- estado e balão
    # ------------------------------------------------------------------------------------

    def refresh(self, *, announce: bool = True) -> TrayView:
        """Lê o estado e decide o ícone; só com `automatic_balloons` ligado abre balão.

        `announce=False` é a primeira leitura, antes de o ícone existir: o balão fica para a
        próxima, senão a falha de uma atualização feita no logon (a mais comum) seria dada como
        avisada sem ninguém ter visto. Já uma visualização da tela em curso nessa hora não está
        começando: não ganha balão."""
        env = self._env
        now = env.now()
        inputs = env.read_inputs(now)
        change = self._note(LOCK_CHANGE_FILE)
        view = replace(view_of(inputs), lock=self._lock_step(change), files=self._files.item())
        self.inputs, self.view = inputs, view
        if announce:
            self._maybe_warn_lock(change, LOCK_MENU_MESSAGE if view.lock else LOCK_MESSAGE)
            self._maybe_warn_helper()
            self._files.tell(lambda message: self._env.notify(message, FILES_TITLE))
        if not env.automatic_balloons:
            return view
        if announce:
            self._notify_viewing(inputs.screen_session, now)
            self._maybe_notify(inputs, now)
        elif inputs.screen_session:
            self._viewing_seen = now
            self._viewing_session = inputs.screen_session
        return view

    def _notify_viewing(self, session: str | None, now: datetime) -> None:
        """Balão só quando a visualização começa; sem entrega, a próxima leitura tenta de novo."""
        if session is None or session == self._stopped_screen:
            return
        seen = self._viewing_seen
        # A mesma sessão já avisada é a mesma visualização, mesmo após uma pausa longa do laço
        # (ex.: suspensão). Já outra sessão só emenda se a anterior foi vista há pouco (renovação).
        same_session = seen is not None and session == self._viewing_session
        renewed = seen is not None and now - seen <= VIEWING_RESUMES_WITHIN
        if same_session or renewed or self._env.notify(VIEWING_MESSAGE, VIEWING_TITLE):
            self._viewing_seen = now
            self._viewing_session = session

    def _note(self, name: str) -> str | None:
        try:
            return (self._env.base / "runtime" / name).read_text(encoding="ascii")
        except OSError, ValueError:
            return None

    def _maybe_warn_helper(self) -> None:
        note = self._note(HELPER_CHANGE_FILE)
        if note is None or note == self._helper_warned:
            return
        change = HelperChange.from_note(note)
        if change is None:
            return
        if note != self._note(HELPER_WARNED_FILE):
            if not self._env.notify(change.message, HELPER_TITLE):
                return
            try:
                path = self._env.base / "runtime" / HELPER_WARNED_FILE
                path.write_text(note, encoding="ascii")
            except OSError:
                _log.warning("não consegui lembrar do aviso do ajudante")
        self._helper_warned = note

    def _lock_step(self, change: str | None) -> LockStep | None:
        step: LockStep
        if change == LOCK_OFF:
            step = "on"
        elif change == LOCK_UP_TO_DATE:
            step = "off"
        elif change is not None and _LOCK_CHANGE.fullmatch(change):
            step = "update"
        else:
            return None
        return step if self._env.lock_installed() else None

    def _maybe_warn_lock(self, change: str | None, message: str) -> None:
        """Um balão por mudança. Só o PC em dia apaga a lembrança: um arquivo que falta, não abre
        ou está pela metade não faz o mesmo aviso voltar."""
        if change is None:
            return
        runtime = self._env.base / "runtime"
        if self._lock_warned is None:
            try:
                self._lock_warned = (runtime / LOCK_WARNED_FILE).read_text(encoding="ascii")
            except FileNotFoundError:
                self._lock_warned = ""
            except OSError, ValueError:
                return  # sem saber se já avisou, a próxima leitura tenta de novo
        if change == self._lock_warned or not _LOCK_CHANGE.fullmatch(change):
            return
        if change != LOCK_UP_TO_DATE and not self._env.notify(message, LOCK_TITLE):
            return
        self._lock_warned = change
        try:
            (runtime / LOCK_WARNED_FILE).write_text(change, encoding="ascii")
        except OSError:
            _log.warning("não consegui lembrar do aviso da trava")

    def _maybe_notify(self, inputs: TrayInputs, now: datetime) -> None:
        checked = inputs.update_checked_at
        if not should_notify_update_failure(
            inputs.update_outcome, checked, self._last_notified(), now
        ):
            return
        assert checked is not None  # noqa: S101 - `should_notify...` já exigiu
        delivered = self._env.notify(
            "A atualização do UniOver falhou. Veja o registro.", "Falha na Atualização"
        )
        if delivered:
            self._remember(checked.isoformat())

    def _last_notified(self) -> str | None:
        if self._announced is not None:
            return self._announced
        try:
            data = json.loads(
                (self._env.base / "runtime" / NOTIFIED_FILE).read_text(encoding="utf-8")
            )
        except OSError, ValueError:
            return None
        value = data.get("checkedAt") if isinstance(data, dict) else None
        return value if isinstance(value, str) else None

    def _remember(self, checked_at: str) -> None:
        self._announced = checked_at
        try:
            path = self._env.base / "runtime" / NOTIFIED_FILE
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps({"checkedAt": checked_at}), encoding="utf-8")
        except OSError:
            _log.warning("não consegui lembrar do aviso de atualização")


def promote_in_background(  # noqa: PLR0913 - cada peça é injetada para o teste
    settings: NotifyIconSettings,
    marker: PromotionMarker,
    own_executable: str,
    record: Record,
    *,
    sleep: Callable[[float], None] = time.sleep,
    every: float = PROMOTE_EVERY_SECONDS,
    window: float = PROMOTE_FOR_SECONDS,
) -> PromotionResult:
    """Espera o Windows criar a linha do ícone e o promove uma vez. Devolve o resultado final."""
    waited = 0.0
    result = promote_once(settings, marker, own_executable)
    while result == "not_found" and waited < window:
        sleep(every)
        waited += every
        result = promote_once(settings, marker, own_executable)
    if result == "failed":
        record("tray.promote_failed", "error", "não consegui deixar o ícone visível na barra")
    return result
