"""Arquivos do PC: a pergunta ao dono, o seu texto e a condição da capacidade."""

import logging
import sys
import time
from collections.abc import Callable
from dataclasses import replace

from uniover_agent.adapters import pc_approval_prompt
from uniover_agent.adapters.pc_dialog import Dialog, show_dialog, uses_portuguese
from uniover_agent.core.pc.files.paths import FileRefusedError
from uniover_agent.core.pc.files.transfer import FileStore
from uniover_agent.ports.pc_devices import ApprovalScope

_log = logging.getLogger("uniover_agent")


class FilesApprovalPrompt:
    """A pergunta ao dono, na mesma janela das outras permissões, com o texto dos arquivos ou, com
    `manager`, o do gerenciador."""

    def __init__(self, *, manager: bool = False) -> None:
        self._manager = manager
        self._asked = ("", "")
        self._prompt = pc_approval_prompt.WindowsApprovalPrompt(message_box=self._show)

    async def ask(
        self, name: str, scope: ApprovalScope = ApprovalScope.CONTROL, code: str = ""
    ) -> bool | None:
        if sys.platform != "win32":
            return None
        self._asked = (name, code)
        return await self._prompt.ask(name, scope, code)

    async def aclose(self) -> None:
        await self._prompt.aclose()

    def _show(self, _question: str, title: str, _flags: int) -> int:
        return show_dialog(files_dialog(*self._asked, manager=self._manager), title)


def files_dialog(name: str, code: str, *, manager: bool = False) -> Dialog:
    """O aparelho, a sessão, o usuário e os botões são os das outras permissões."""
    deadline = time.monotonic() + pc_approval_prompt.ASK_TIMEOUT_SECONDS
    dialog = pc_approval_prompt.approval_dialog(name, ApprovalScope.CONTROL, deadline, code)
    details = dialog.text.partition("\n\n")[0]
    pt = uses_portuguese()
    if pt and manager:
        heading = f"Permitir que {name} organize os arquivos deste PC?"
        permission = (
            "Ver, abrir, trazer, enviar, renomear, copiar, mover e mandar para a Lixeira os "
            "arquivos da Área de trabalho, Documentos, Downloads, Imagens, Músicas e Vídeos. Nada "
            "é apagado de vez."
        )
    elif manager:
        heading = f"Allow {name} to organize the files on this PC?"
        permission = (
            "View, open, bring, send, rename, copy, move, and send to the Recycle Bin the files in "
            "Desktop, Documents, Downloads, Pictures, Music, and Videos. Nothing is permanently "
            "deleted."
        )
    elif pt:
        heading = f"Permitir que {name} veja e troque arquivos com este PC?"
        permission = (
            "Ver os arquivos da pasta uniover, em Downloads, trazê-los para o celular e enviar "
            "arquivos do celular para ela."
        )
    else:
        heading = f"Allow {name} to see and exchange files with this PC?"
        permission = (
            "See the files in the uniover folder, in Downloads, bring them to the phone, and send "
            "files from the phone to it."
        )
    return replace(dialog, heading=heading, text=f"{details}\n\n{permission}")


class TurnOnPrompt:
    """Asks at this PC whether the files may be turned on for the whole account. As in the other
    questions, what comes from the app stays away from the window (`pc_input_guard`)."""

    def __init__(self, *, manager: bool) -> None:
        self._manager = manager
        self._prompt = pc_approval_prompt.WindowsApprovalPrompt(message_box=self._show)

    async def ask(self) -> bool | None:
        return await self._prompt.ask("") if sys.platform == "win32" else None

    async def aclose(self) -> None:
        await self._prompt.aclose()

    def _show(self, _question: str, title: str, _flags: int) -> int:
        return show_dialog(turn_on_dialog(manager=self._manager), title)


def turn_on_dialog(*, manager: bool) -> Dialog:
    deadline = time.monotonic() + pc_approval_prompt.ASK_TIMEOUT_SECONDS
    dialog = pc_approval_prompt.approval_dialog("", ApprovalScope.CONTROL, deadline)
    yes, no = (button for button, _ in dialog.buttons)
    if uses_portuguese():
        heading = "Ligar os arquivos pelo celular?"
        text = (
            "Os celulares da conta que pareou este PC poderão ver, trazer e enviar arquivos, sem "
            "outra pergunta aqui: os da pasta uniover, em Downloads"
        )
        text += (
            ", e os da Área de trabalho, Documentos, Downloads, Imagens, Músicas e Vídeos, que "
            "também poderão organizar, renomear, copiar, mover e mandar para a Lixeira."
            if manager
            else "."
        )
        names = ("Ligar", "Cancelar")
    else:
        heading = "Turn on files from the phone?"
        text = (
            "The phones of the account that paired this PC will be able to see, bring and send "
            "files, with no other question here: the ones in the uniover folder, in Downloads"
        )
        text += (
            ", and the ones in Desktop, Documents, Downloads, Pictures, Music, and Videos, which "
            "they can also organize, rename, copy, move, and send to the Recycle Bin."
            if manager
            else "."
        )
        names = ("Turn on", "Cancel")
    return replace(dialog, heading=heading, text=text, buttons=((yes, names[0]), (no, names[1])))


class FilesReady:
    """Este PC pode trocar arquivos agora? O `hello` só declara `pc.files.v1` com a API listando a
    capacidade, o agente sem privilégio e a pasta de entrada aberta. O sim fica guardado; o não é
    perguntado de novo no `hello` seguinte."""

    def __init__(self, open_store: Callable[[], FileStore], privileged: Callable[[], bool]) -> None:
        self.api_lists: Callable[[], bool] = lambda: False
        self._open_store = open_store
        self._privileged = privileged
        self._ready = False

    def __call__(self) -> bool:
        if not self.api_lists():
            return False
        if not self._ready:
            self._ready = self._ask()
        return self._ready

    def _ask(self) -> bool:
        reason = "privileged"
        try:
            if not self._privileged():
                self._open_store().clean_parts()
                return True
        except FileRefusedError as refusal:
            reason = refusal.reason
        except OSError as error:
            reason = type(error).__name__
        _log.info("arquivos do PC fora de oferta (%s)", reason)
        return False
