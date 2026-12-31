"""Os processos do supervisor do Windows desta instalação: achar os vivos e encerrar o travado."""

import logging
import os
import subprocess
from collections.abc import Collection
from pathlib import Path
from typing import Final

from uniover_agent.adapters.installation import _powershell
from uniover_agent.adapters.process import run_hidden

_log = logging.getLogger(__name__)

# Por quanto tempo se insiste com um processo que não encerra (cabe no prazo do PowerShell).
KILL_LIMIT_SECONDS: Final = 12

# Quem mata (o agente) costuma ser DESCENDENTE do supervisor que mata: supervisor -> uv -> agente ->
# este PowerShell. `taskkill /T` o levaria junto, antes de qualquer outra coisa acontecer. Então o
# supervisor que está na cadeia de ancestrais de quem chama morre sozinho (sem `/T`: quem chama e
# os irmãos ficam, e o supervisor novo os recolhe na varredura da partida); os outros morrem com
# toda a árvore.
# Os filhos e descendentes por pai E por data: um processo cujo pai morreu e cujo PID foi
# reaproveitado pelo supervisor (o `explorer.exe`, por exemplo) tem `ParentProcessId` igual, mas é
# MAIS ANTIGO que ele. Os de `$skip` (a cadeia de quem chama) ficam, com o que está abaixo deles.
DESCENDANTS_SCRIPT = (
    "function Get-Kids($all,$p){@($all|"
    "Where-Object{[int]$_.ParentProcessId -eq [int]$p.ProcessId -and "
    "$_.CreationDate -gt $p.CreationDate})};"
    "function Get-Descendants($all,$root,$skip=@{}){$out=New-Object System.Collections.ArrayList;"
    "$queue=New-Object System.Collections.ArrayList;[void]$queue.Add($root);"
    "while($queue.Count -gt 0){$cur=$queue[0];$queue.RemoveAt(0);"
    "foreach($kid in (Get-Kids $all $cur)){if(-not $skip.ContainsKey([int]$kid.ProcessId)){"
    "[void]$out.Add($kid);[void]$queue.Add($kid)}}};"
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
# que não estão na cadeia (ícone, `uv` de um `self-update` em curso) morrem com a árvore deles.
# A cadeia sobe por pai E por data: o ancestral mais alto costuma ter o pai morto, e o PID desse
# pai pode ser hoje o de um filho do supervisor, que não é ancestral de ninguém.
_CALLER_CHAIN = (
    "$mine=@{};$row=$all|Where-Object{[int]$_.ProcessId -eq [int]$env:UNIOVER_SELF_PID}|"
    "Select-Object -First 1;"
    "while($row -and -not $mine.ContainsKey([int]$row.ProcessId)){$mine[[int]$row.ProcessId]=1;"
    "$born=$row.CreationDate;$parent=[int]$row.ParentProcessId;"
    "$row=$all|Where-Object{$parent -and [int]$_.ProcessId -eq $parent -and "
    "$_.CreationDate -le $born}|Select-Object -First 1};"
    "$mine[[int]$env:UNIOVER_SELF_PID]=1;"
)
# `Pin` segura o processo aberto: enquanto isso o Windows não dá o número dele a outro. `Sure` vem
# de uma leitura feita DEPOIS de segurar, com o mesmo número e o mesmo nascimento. Só morre quem
# tem os dois; sem poder abrir o processo não há essa garantia, e ele fica e é contado.
_PIN_TREE = (
    "$known=[ordered]@{};"
    "function Add-Tree($list,$root){foreach($one in @($root)+(Get-Descendants $list $root $mine)){"
    "$key=[string]$one.ProcessId;if(-not $known.Contains($key)){$pin=$null;"
    "try{$pin=[Diagnostics.Process]::GetProcessById([int]$one.ProcessId);[void]$pin.Handle}"
    "catch{$pin=$null};"
    "$known[$key]=[pscustomobject]@{Id=[int]$one.ProcessId;Row=$one;Pin=$pin;Sure=$false}}}};"
)
# Cada volta lê os processos de novo, confere, encerra os vivos e junta os filhos nascidos depois
# da leitura anterior. Acaba quando uma leitura feita com todos já mortos não traz ninguém novo.
_KILL_SUPERVISOR_SCRIPT = (
    DESCENDANTS_SCRIPT
    + _FIND_SUPERVISORS
    + _CALLER_CHAIN
    + _PIN_TREE
    + "$only=$null;if($null -ne $env:UNIOVER_ONLY_PIDS){"
    "$only=@($env:UNIOVER_ONLY_PIDS.Split(',')|Where-Object{$_}|ForEach-Object{[int]$_})};"
    "$roots=@($found|Where-Object{$null -eq $only -or $only -contains [int]$_.ProcessId});"
    "foreach($root in $roots){Add-Tree $all $root};"
    "$clock=[Diagnostics.Stopwatch]::StartNew();$alive=@($known.Values);"
    "while($known.Count){"
    "$now=@(Get-CimInstance Win32_Process -OperationTimeoutSec 5);$fresh=$false;"
    "if($now.Count){$alive=@();foreach($item in @($known.Values)){"
    "$same=@($now|Where-Object{[int]$_.ProcessId -eq $item.Id -and "
    "$_.CreationDate -eq $item.Row.CreationDate}).Count -gt 0;"
    "if($same){$item.Sure=$true}elseif(-not $item.Sure){$known.Remove([string]$item.Id);continue};"
    "if($item.Pin){$lives=-not $item.Pin.HasExited}else{$lives=$same};if($lives){$alive+=$item};"
    "if($item.Pin -or $same){$count=$known.Count;Add-Tree $now $item.Row;"
    "if($known.Count -gt $count){$fresh=$true}}};"
    "$targets=@($alive|Where-Object{$_.Pin});"
    "foreach($item in $targets){& taskkill.exe /PID $item.Id /F *> $null};"
    "foreach($item in $targets){[void]$item.Pin.WaitForExit(500)};"
    "if(-not $alive.Count -and -not $fresh){break}};"
    "if($clock.Elapsed.TotalSeconds -ge [int]$env:UNIOVER_KILL_LIMIT){break};"
    "Start-Sleep -Milliseconds 100};"
    "$left=@($alive|Where-Object{-not $_.Pin -or -not $_.Pin.HasExited}|ForEach-Object{$_.Id});"
    "foreach($root in $roots){if($left -notcontains [int]$root.ProcessId){'killed'}};"
    "foreach($id in $left){'left:'+$id}"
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
                "UNIOVER_KILL_LIMIT": str(KILL_LIMIT_SECONDS),
                **({} if only is None else {"UNIOVER_ONLY_PIDS": ",".join(str(p) for p in only)}),
            },
        )
    except OSError, subprocess.TimeoutExpired:
        return False
    lines = done.stdout.split()
    left = [line.removeprefix("left:") for line in lines if line.startswith("left:")]
    if left:
        _log.warning(
            "%d processo(s) do supervisor não encerraram (PID %s)", len(left), ", ".join(left)
        )
    return "killed" in lines
