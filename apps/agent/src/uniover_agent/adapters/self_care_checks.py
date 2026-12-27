r"""As verificações e os reparos concretos do auto-diagnóstico (a lógica de quando rodar está em
`core.self_care`).

Cada função devolve uma `Check` pronta. Nada aqui usa o agente em execução como cobaia: o
diagnóstico é de **outro olhar** sobre o mesmo PC (arquivos, a tarefa do Windows, a API por HTTP, a
porta da TV), nunca abre uma segunda conexão com a API (derrubaria a do agente) nem manda tecla à
TV.

Os reparos são os únicos que mexem em algo, e todos são seguros: refazer pastas, registrar de novo a
tarefa de início automático (pela rotina que já confere e desfaz se falhar) e pedir ao supervisor
que reinicie o agente.
"""

import asyncio
import json
import logging
import os
import re
import shutil
import subprocess
import time
from collections.abc import Awaitable, Callable, Collection
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from uniover_agent.adapters import current_pointer
from uniover_agent.adapters.housekeeping import STANDARD_FOLDERS, tidy
from uniover_agent.adapters.installation import (
    PROGRAM_ARGUMENTS,
    TASK_NAME,
    _powershell,
    _program_works,
    _register_launcher_task,
    anchor_dir,
    launcher_task_script,
    program_path,
)
from uniover_agent.adapters.process import run_hidden
from uniover_agent.core.self_care import Check, CheckResult
from uniover_agent.core.supervision import TaskHealth

_log = logging.getLogger(__name__)

LOW_DISK_BYTES: Final = 200 * 1024 * 1024
TIGHT_DISK_BYTES: Final = 1024 * 1024 * 1024
# O supervisor dá sinal a cada poucos segundos, mesmo esperando um filho (toda espera dele tem
# prazo), e o lançador reinicia o que passa de 15 min mudo. Este é o reforço, para o lançador
# morto ou antigo: passados 20 min o supervisor é dado por travado aqui também.
SUPERVISOR_SILENCE_SECONDS: Final = 20 * 60.0
# Antes de dar o supervisor por mudo, confere de novo depois deste tempo (ver `supervisor_check`).
RECHECK_SECONDS: Final = 20.0
# Quanto tempo desconectado antes de olhar a API, e entre dois reinícios pedidos pelo auto-reparo.
CONNECTION_GRACE_SECONDS: Final = 10 * 60.0
RESTART_SPACING_SECONDS: Final = 3 * 3600.0
TV_CLOSED_RUNS: Final = 3
# Por quanto tempo vale a prova do `uniover.exe` com o mesmo arquivo: uma política ou um antivírus
# pode passar a barrá-lo sem mexer nele.
PROGRAM_PROBE_SECONDS: Final = 6 * 3600.0
_VERSION = re.compile(r"[0-9a-f]{40}")


async def _in_thread[T](function: Callable[[], T]) -> T:
    return await asyncio.to_thread(function)


# --- Pasta de instalação
# ---------------------------------------------------------------------------------------


def _installation_result(root: Path) -> CheckResult:  # noqa: PLR0911 - um retorno por achado
    missing = [name for name in STANDARD_FOLDERS if not (root / name).is_dir()]
    if missing:
        return CheckResult(False, "faltam pastas: " + ", ".join(missing), fixable=True)
    app = current_pointer.current_app(root)
    try:
        version = (app / ".version").read_text(encoding="utf-8").strip()
    except OSError:
        version = ""
    if not (app / "pyproject.toml").is_file() or not (app / "tools" / "run-agent.ps1").is_file():
        return CheckResult(False, "a pasta do agente está incompleta", critical=True)
    if not _VERSION.fullmatch(version):
        return CheckResult(False, "a pasta do agente não tem a marca da versão", critical=True)
    try:
        current_pointer.create_exclusive(root / "logs" / ".escrita", "ok").unlink()
    except OSError:
        return CheckResult(False, "não consigo gravar na pasta de registros")
    try:
        free = shutil.disk_usage(root).free
    except OSError:
        return CheckResult(True, "pasta em ordem (espaço em disco desconhecido)")
    megabytes = free // (1024 * 1024)
    if free < LOW_DISK_BYTES:
        return CheckResult(
            False, f"quase sem espaço no disco ({megabytes} MB livres)", fixable=True
        )
    if free < TIGHT_DISK_BYTES:
        return CheckResult(False, f"pouco espaço no disco ({megabytes} MB livres)", severity="warn")
    return CheckResult(True, "pasta de instalação em ordem")


def installation_check(root: Path) -> Check:
    async def run() -> CheckResult:
        return await _in_thread(lambda: _installation_result(root))

    async def repair() -> str | None:
        await _in_thread(lambda: tidy(root))
        return None

    return Check("instalacao", run, repair, "pastas refeitas e restos de atualização removidos")


# --- Tarefa de início automático
# -------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class TaskState:
    present: bool
    enabled: bool = True
    execute: str = ""
    arguments: str = ""
    triggers: int = 0


def _own_task_script(anchor: Path, task: str, then: str) -> str:
    """`then` com `$t`: a tarefa `task` na raiz do Agendador, só se for nossa. A regra é a do começo
    de `launcher_task_script`, que define `$own` e `$name`: a nossa descrição ou uma ação que abre o
    lançador em `anchor`."""
    rule, found, _ = launcher_task_script(anchor, task).partition("\ntry {\n")
    if not found or "\n$own={" not in rule:
        raise ValueError("a regra da tarefa mudou de lugar")
    return f"{rule}\n$t=& $own $name\n{then}"


_QUERY_SCRIPT = (
    # Sem isto a resposta sai na página de código do console e um caminho com acento volta trocado.
    "try{[Console]::OutputEncoding=[Text.Encoding]::UTF8}catch{};"
    "if(-not $t){'{\"present\":false}';exit 0};"
    "$a=@($t.Actions)|Select-Object -First 1;"
    "@{present=$true;enabled=($t.State -ne 'Disabled');execute=[string]$a.Execute;"
    "arguments=[string]$a.Arguments;triggers=@($t.Triggers).Count}|ConvertTo-Json -Compress"
)
_ENABLE_SCRIPT = "if($t){Enable-ScheduledTask -TaskName $name -TaskPath '\\' | Out-Null}"
_START_SCRIPT = "if(-not $t){exit 1};Start-ScheduledTask -TaskName $name -TaskPath '\\'"


def _powershell_run(script: str, timeout: float = 60.0) -> subprocess.CompletedProcess[str]:
    return run_hidden(
        [
            _powershell(),
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-WindowStyle",
            "Hidden",
            "-Command",
            script,
        ],
        check=False,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
    )


def query_task(task: str = TASK_NAME, anchor: Path | None = None) -> TaskState | None:
    """A nossa tarefa com este nome (a de outro programa conta como ausente); `None` se não deu para
    perguntar."""
    try:
        done = _powershell_run(_own_task_script(anchor or anchor_dir(), task, _QUERY_SCRIPT))
        data = json.loads(done.stdout.strip().splitlines()[-1])
    except OSError, subprocess.TimeoutExpired, ValueError, IndexError:
        return None
    if done.returncode != 0 or not isinstance(data, dict):
        return None
    if not data.get("present"):
        return TaskState(False)
    return TaskState(
        True,
        bool(data.get("enabled", True)),
        str(data.get("execute", "")),
        str(data.get("arguments", "")),
        int(data.get("triggers", 0)),
    )


class _ProgramProbe:
    """`_program_works`, repetida só se o arquivo mudou, após um reparo ou passado o prazo."""

    def __init__(self, anchor: Path, root: Path, clock: Callable[[], float]) -> None:
        self._anchor, self._root, self._clock = anchor, root, clock
        self._seen: tuple[tuple[str, int, int], float, bool] | None = None

    def forget(self) -> None:
        self._seen = None

    def works(self) -> bool:
        program = program_path(self._anchor)
        try:
            found = program.stat()
        except OSError:
            return False
        key, now = (str(program), found.st_size, found.st_mtime_ns), self._clock()
        seen = self._seen
        if seen is not None and seen[0] == key and now - seen[1] < PROGRAM_PROBE_SECONDS:
            return seen[2]
        result = _program_works(self._anchor, self._root)
        self._seen = (key, now, result)
        return result


def _task_problem(state: TaskState, anchor: Path, program_works: Callable[[], bool]) -> str | None:
    if not state.present:
        return "a tarefa de início automático não existe mais"
    if not state.enabled:
        return "a tarefa de início automático foi desativada"
    expected = str(anchor / "launcher.vbs")
    uses_script_host = (
        os.path.normcase(state.execute).endswith("wscript.exe")
        and expected.lower() in state.arguments.lower()
    )
    uses_powershell = "launcher.ps1" in state.arguments and state.execute.lower().endswith(
        "powershell.exe"
    )
    # Instalado pelo instalador baixado. Se o programa sumiu ou não roda, o reparo volta ao
    # Script Host.
    program = program_path(anchor)
    uses_program = (
        os.path.normcase(state.execute) == os.path.normcase(program)
        and state.arguments.strip() == PROGRAM_ARGUMENTS
        and program_works()
    )
    if not uses_script_host and not uses_powershell and not uses_program:
        return "a tarefa de início automático não aponta mais para o lançador do UniOver"
    if state.triggers < 1:
        return "a tarefa de início automático ficou sem gatilho"
    return None


def startup_task_check(  # noqa: PLR0913 - injectable seams for the tests
    root: Path,
    anchor: Path,
    *,
    name: str = TASK_NAME,
    query: Callable[[str], TaskState | None] | None = None,
    register: Callable[[Path, Path, str], bool] | None = None,
    clock: Callable[[], float] = time.monotonic,
) -> Check:
    """A tarefa que abre o agente no logon existe, está ativa e aponta para o lançador.

    Só se monta numa instalação de verdade (ou, nos testes, com um nome de tarefa só do teste): a
    tarefa é da máquina inteira.
    """

    def register_task(anchor_dir: Path, root_dir: Path, task: str) -> bool:
        return _register_launcher_task(anchor_dir, root_dir, name=task)

    do_register = register or register_task
    do_query = query or (lambda task: query_task(task, anchor))
    probe = _ProgramProbe(anchor, root, clock)

    async def run() -> CheckResult:
        state = await _in_thread(lambda: do_query(name))
        if state is None:
            return CheckResult(True, "não consegui consultar o Agendador agora")
        launcher_missing = [
            item for item in ("launcher.ps1", "launcher.vbs") if not (anchor / item).is_file()
        ]
        if launcher_missing:
            return CheckResult(
                False,
                "faltam arquivos de inicialização: " + ", ".join(launcher_missing),
                fixable=True,
            )
        problem = await _in_thread(lambda: _task_problem(state, anchor, probe.works))
        if problem is not None:
            return CheckResult(False, problem, fixable=True)
        return CheckResult(True, "início automático em ordem")

    async def repair() -> str | None:
        def work() -> str | None:
            probe.forget()
            app_tools = current_pointer.current_app(root) / "tools"
            for item in ("launcher.ps1", "launcher.vbs"):
                source = app_tools / item
                if source.is_file() and not (anchor / item).is_file():
                    shutil.copyfile(source, anchor / item)
            if not do_register(anchor, root, name):
                return "o Agendador não aceitou a tarefa nova"
            try:
                _powershell_run(_own_task_script(anchor, name, _ENABLE_SCRIPT))
            except OSError, subprocess.TimeoutExpired:
                return "não consegui reativar a tarefa"
            return None

        return await _in_thread(work)

    return Check("inicio_automatico", run, repair, "tarefa de início automático refeita")


# --- Supervisor do Windows
# -------------------------------------------------------------------------------------


# Quem mata (o agente) costuma ser DESCENDENTE do supervisor que mata: supervisor -> uv -> agente ->
# este PowerShell. `taskkill /T` o levaria junto, antes de qualquer outra coisa acontecer. Então o
# supervisor que está na cadeia de ancestrais de quem chama morre sozinho (sem `/T`: quem chama e
# os irmãos ficam, e o supervisor novo os recolhe na varredura da partida); os outros morrem com
# toda a árvore.
# Os filhos e descendentes por pai E por data: um processo cujo pai morreu e cujo PID foi
# reaproveitado pelo supervisor (o `explorer.exe`, por exemplo) tem `ParentProcessId` igual, mas é
# MAIS ANTIGO que ele.
DESCENDANTS_SCRIPT = (
    "function Get-Kids($all,$p){@($all|"
    "Where-Object{[int]$_.ParentProcessId -eq [int]$p.ProcessId -and "
    "$_.CreationDate -gt $p.CreationDate})};"
    "function Get-Descendants($all,$root){$out=New-Object System.Collections.ArrayList;"
    "$queue=New-Object System.Collections.ArrayList;[void]$queue.Add($root);"
    "while($queue.Count -gt 0){$cur=$queue[0];$queue.RemoveAt(0);"
    "foreach($kid in (Get-Kids $all $cur)){[void]$out.Add($kid);[void]$queue.Add($kid)}};"
    ",$out};"
)

# Supervisor é o PowerShell que RODA o `run-agent.ps1` (`-File`), na forma em que o lançador o abre.
# Citar o caminho (`-Command`, argumento de outro script) não basta. `[char]34` é a aspa dupla, que
# assim não precisa atravessar o escape da linha de comando.
_FIND_SUPERVISORS = (
    "$ErrorActionPreference='SilentlyContinue';"
    "$all=@(Get-CimInstance Win32_Process -OperationTimeoutSec 30);"
    "$q=[string][char]34;$path=[regex]::Escape($env:UNIOVER_RUNNER);"
    "$word='(?:'+$q+'[^'+$q+']*'+$q+'|[^\\s'+$q+']+)';"
    "$switch='(?:NoProfile|NoLogo|NonInteractive|Sta|(?:ExecutionPolicy|WindowStyle)\\s+\\w+)';"
    "$runs='^\\s*'+$word+'(?:\\s+-'+$switch+')*\\s+-File\\s+"
    "(?:'+$q+$path+$q+'|'+$path+')(?:\\s|$)';"
    "$found=@($all|Where-Object{$_.ProcessId -ne $PID -and $_.Name -eq 'powershell.exe' -and "
    "$_.CommandLine -match $runs});"
)
_LIST_SUPERVISORS_SCRIPT = _FIND_SUPERVISORS + "$found|ForEach-Object{[string]$_.ProcessId}"
# Com `UNIOVER_ONLY_PIDS` só esses morrem: um supervisor NOVO (subido pelo lançador entre a
# observação do silêncio e a morte) tem outro PID e fica. Dos ancestrais de quem chama, os filhos
# diretos que não estão na cadeia (ícone, `uv` de um `self-update` em curso) morrem com a árvore
# e só então o próprio ancestral, sem `/T`.
_KILL_SUPERVISOR_SCRIPT = (
    DESCENDANTS_SCRIPT + _FIND_SUPERVISORS + "$mine=@{};$id=[int]$env:UNIOVER_SELF_PID;"
    "while($id -and -not $mine.ContainsKey($id)){$mine[$id]=1;"
    "$row=$all|Where-Object{$_.ProcessId -eq $id}|Select-Object -First 1;"
    "if($row){$id=[int]$row.ParentProcessId}else{$id=0}};"
    "$only=$null;if($null -ne $env:UNIOVER_ONLY_PIDS){"
    "$only=@($env:UNIOVER_ONLY_PIDS.Split(',')|Where-Object{$_}|ForEach-Object{[int]$_})};"
    "$found|Where-Object{$null -eq $only -or $only -contains [int]$_.ProcessId}|"
    "ForEach-Object{$sup=[int]$_.ProcessId;"
    "if($mine.ContainsKey($sup)){"
    "$victims=@(foreach($kid in (Get-Kids $all $_)){"
    "if(-not $mine.ContainsKey([int]$kid.ProcessId)){@($kid)+(Get-Descendants $all $kid)}});"
    "Stop-Process -Id $sup -Force}"
    "else{$victims=Get-Descendants $all $_;& taskkill.exe /PID $sup /F *> $null};"
    "foreach($d in $victims){& taskkill.exe /PID $d.ProcessId /F *> $null};'killed'}"
)


def supervisor_pids(runner: Path) -> list[int]:
    """Os PIDs dos supervisores desta instalação vivos agora (pelo caminho do `run-agent.ps1`)."""
    if not runner.is_file():
        return []
    try:
        done = run_hidden(
            [
                _powershell(),
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Hidden",
                "-Command",
                _LIST_SUPERVISORS_SCRIPT,
            ],
            check=False,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=60.0,
            env={**os.environ, "UNIOVER_RUNNER": str(runner)},
        )
    except OSError, subprocess.TimeoutExpired:
        return []
    return [int(line) for line in done.stdout.split() if line.isdigit()]


def kill_wedged_supervisor(runner: Path, only: Collection[int] | None = None) -> bool:
    """Encerra o PowerShell do supervisor (só ele, pelo caminho completo do `run-agent.ps1` desta
    instalação); o lançador, que o vigia, sobe outro. `True` se encerrou algum.

    Ele estar vivo e mudo é o caso em que `Start-ScheduledTask` não adianta: o lançador está vivo e
    o mutex dele recusa um segundo."""
    if not runner.is_file() or (only is not None and not only):
        # Lista vazia é "ninguém", não "todos" (uma variável de ambiente vazia some no Windows).
        return False
    try:
        done = run_hidden(
            [
                _powershell(),
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Hidden",
                "-Command",
                _KILL_SUPERVISOR_SCRIPT,
            ],
            check=False,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=60.0,
            env={
                **os.environ,
                "UNIOVER_RUNNER": str(runner),
                "UNIOVER_SELF_PID": str(os.getpid()),
                **({} if only is None else {"UNIOVER_ONLY_PIDS": ",".join(str(p) for p in only)}),
            },
        )
    except OSError, subprocess.TimeoutExpired:
        return False
    return "killed" in done.stdout


def supervisor_check(  # noqa: PLR0913 - dependências injetadas deixam o teste sem relógio nem Agendador
    runtime: Path,
    *,
    name: str = TASK_NAME,
    now: Callable[[], float] = time.time,
    start_task: Callable[[str], bool] | None = None,
    kill_supervisor: Callable[[], bool] | None = None,
    recheck: float = RECHECK_SECONDS,
) -> Check:
    """O supervisor (script do Windows) deu sinal de vida há pouco? Sem ele, ninguém reinicia."""
    alive = runtime / "supervisor-alive"
    runner = current_pointer.current_app(runtime.parent) / "tools" / "run-agent.ps1"

    def launch(task: str) -> bool:
        try:
            done = _powershell_run(_own_task_script(anchor_dir(), task, _START_SCRIPT))
        except OSError, subprocess.TimeoutExpired:
            return False
        return done.returncode == 0

    do_start = start_task or launch

    def age_of_signal() -> float:
        return now() - alive.stat().st_mtime

    async def run() -> CheckResult:
        try:
            age = age_of_signal()
            if age > SUPERVISOR_SILENCE_SECONDS:
                # Logo depois de o PC acordar de uma suspensão longa o sinal parece velho de horas
                # (o supervisor dormiu junto e ainda não renovou): dá-lhe um instante antes de agir.
                await asyncio.sleep(recheck)
                age = age_of_signal()
        except OSError:
            return CheckResult(False, "o supervisor nunca deu sinal de vida", fixable=True)
        if age > SUPERVISOR_SILENCE_SECONDS:
            return CheckResult(False, f"o supervisor está mudo há {age / 60:.0f} min", fixable=True)
        return CheckResult(True, "supervisor ativo")

    async def repair() -> str | None:
        # O sinal pode ter voltado entre a verificação e o reparo (o PC acordou, o supervisor
        # terminou a volta lenta): não se mata um supervisor que já está bem.
        try:
            if age_of_signal() <= SUPERVISOR_SILENCE_SECONDS:
                return None
        except OSError:
            pass
        # Os PIDs vistos AGORA são os únicos que morrem: um supervisor novo, subido pelo lançador
        # que o pedido abaixo traz de volta, tem outro PID e fica.
        seen = (
            None
            if kill_supervisor is not None
            else await _in_thread(lambda: supervisor_pids(runner))
        )
        # Primeiro pede o lançador: com um vivo o mutex dele recusa o segundo e nada acontece; com
        # o lançador morto este sobe e a varredura inicial dele resolve. Só depois tira de cena um
        # supervisor vivo e mudo (travado), que serve ao lançador antigo, síncrono: enquanto o
        # supervisor existir esse lançador espera por ele. A ordem importa: quem mata costuma
        # estar dentro da árvore que morre e não chegaria a pedir o lançador.
        started = await _in_thread(lambda: do_start(name))
        if kill_supervisor is not None:
            await _in_thread(kill_supervisor)
        elif seen:
            await _in_thread(lambda: kill_wedged_supervisor(runner, only=seen))
        return None if started else "não consegui pedir ao Agendador que inicie o lançador"

    return Check("supervisor", run, repair, "lançador iniciado de novo pelo Agendador")


# --- Conexão com a API
# -----------------------------------------------------------------------------------------


class ConnectionWatch:
    """Desde quando o agente está sem conexão com a API (o diagnóstico só olha queda longa)."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._since: float | None = None
        self.connected = False

    def connected_now(self) -> None:
        self.connected = True
        self._since = None

    def disconnected_now(self) -> None:
        if self.connected or self._since is None:
            self._since = self._clock()
        self.connected = False

    def seconds_down(self) -> float:
        """Há quanto tempo está fora; zero se conectado."""
        if self.connected:
            return 0.0
        if self._since is None:
            self._since = self._clock()
        return self._clock() - self._since


def connection_check(
    watch: ConnectionWatch,
    api_reachable: Callable[[], Awaitable[bool]],
    *,
    request_restart: Callable[[], None] | None,
    restarts_marker: Path,
    now: Callable[[], float] = time.time,
) -> Check:
    """Conectado ou fora há pouco: tudo bem. Fora há muito: a API responde? Se sim, é daqui."""

    async def run() -> CheckResult:
        down = watch.seconds_down()
        if down < CONNECTION_GRACE_SECONDS:
            return CheckResult(True, "conectado" if watch.connected else "reconectando")
        minutes = down / 60
        if not await api_reachable():
            return CheckResult(
                False,
                f"sem conexão há {minutes:.0f} min e a API não responde (internet ou servidor)",
                severity="warn",
            )
        return CheckResult(
            False,
            f"a API responde, mas o agente não conecta há {minutes:.0f} min",
            fixable=request_restart is not None and _may_restart(restarts_marker, now()),
        )

    async def repair() -> str | None:
        if request_restart is None:
            return "sem supervisor para reiniciar"
        await _in_thread(request_restart)
        await _in_thread(lambda: _mark_restart(restarts_marker))
        return None

    return Check("conexao", run, repair, "reinício do agente pedido ao supervisor")


def api_check(reachable: Callable[[], Awaitable[bool]]) -> Check:
    """A API responde por HTTP (sem abrir o canal do agente)? Dormindo ela demora a acordar."""

    async def run() -> CheckResult:
        if await reachable():
            return CheckResult(True, "a API responde")
        return CheckResult(
            False, "a API não respondeu agora (pode estar acordando)", severity="warn"
        )

    return Check("api", run)


def _may_restart(marker: Path, moment: float) -> bool:
    try:
        return moment - marker.stat().st_mtime >= RESTART_SPACING_SECONDS
    except OSError:
        return True


def _mark_restart(marker: Path) -> None:
    try:
        current_pointer.replace_text(marker, str(int(time.time())), encoding="ascii")
    except OSError:
        _log.warning("não consegui anotar o reinício pedido pelo auto-reparo", exc_info=True)


# --- TV e tarefas de fundo
# -------------------------------------------------------------------------------------


def tv_check(reachable: Callable[[], Awaitable[bool]]) -> Check:
    """A TV responde na porta do controle? Desligada é normal: só avisa depois de várias vezes."""
    closed = 0

    async def run() -> CheckResult:
        nonlocal closed
        if await reachable():
            closed = 0
            return CheckResult(True, "TV alcançável")
        closed += 1
        if closed < TV_CLOSED_RUNS:
            return CheckResult(True, "a TV não respondeu (talvez desligada)")
        return CheckResult(False, "a TV não responde há um bom tempo", severity="warn")

    return Check("tv", run)


def background_tasks_check(health: TaskHealth, *, limit: int = 3) -> Check:
    """Alguma tarefa de fundo caiu várias vezes na última hora? Elas voltam, mas vale olhar."""

    async def run() -> CheckResult:
        shaky = {name: count for name, count in health.recent_failures().items() if count >= limit}
        if not shaky:
            return CheckResult(True, "tarefas de fundo estáveis")
        listed = ", ".join(f"{name} ({count} vezes)" for name, count in sorted(shaky.items()))
        return CheckResult(False, f"tarefas de fundo que caíram na última hora: {listed}")

    return Check("tarefas", run)
