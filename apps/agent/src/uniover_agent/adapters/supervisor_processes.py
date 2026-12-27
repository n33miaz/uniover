"""Os processos do supervisor do Windows desta instalação: achar os vivos e encerrar o travado."""

import os
import subprocess
from collections.abc import Collection
from pathlib import Path

from uniover_agent.adapters.installation import _powershell
from uniover_agent.adapters.process import run_hidden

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
