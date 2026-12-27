"""Processos do ensaio de atualização: lista, papel de cada um e quais são do ensaio."""

import json
import os
import re
import subprocess
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path

# Abaixo disso ficam o Ocioso (0) e o System (4): nunca sao processos do ensaio.
LAST_SYSTEM_PID = 4
SYSTEM32 = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32"
POWERSHELL = SYSTEM32 / "WindowsPowerShell" / "v1.0" / "powershell.exe"
CREATE_NO_WINDOW = 0x08000000


@dataclass(frozen=True, slots=True)
class Proc:
    pid: int
    ppid: int
    name: str
    exe: str
    cmd: str
    created: int
    session: int

    @property
    def key(self) -> tuple[int, int]:
        """PID e instante de criação: o PID sozinho pode ser reaproveitado pelo Windows."""
        return (self.pid, self.created)


_ROLE = re.compile(r"uniover-agent(?:\.exe)?\"?\s+(run|tray)(?:\s+--handover)?\s*$", re.IGNORECASE)


def role(proc: Proc) -> str:
    """Papel do processo no agente instalado: lançador, supervisor, agente, ícone ou outro."""
    cmd = proc.cmd
    if proc.name.lower() == "powershell.exe":
        if "launcher.ps1" in cmd:
            return "launcher"
        if "run-agent.ps1" in cmd:
            return "supervisor"
    if "self-update" in cmd:
        return "update"
    found = _ROLE.search(cmd)
    if found:
        return "agent" if found.group(1).lower() == "run" else "tray"
    return "other"


_LIST_PROCESSES = (
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8;"
    "$ErrorActionPreference='SilentlyContinue';"
    "@(Get-CimInstance Win32_Process|ForEach-Object{[pscustomobject]@{"
    "p=[int]$_.ProcessId;pp=[int]$_.ParentProcessId;n=$_.Name;e=$_.ExecutablePath;"
    "c=$_.CommandLine;t=[int64]$_.CreationDate.ToFileTimeUtc();s=[int]$_.SessionId}})"
    "|ConvertTo-Json -Compress"
)


def snapshot() -> list[Proc]:
    """Todos os processos do Windows (nome, caminho, linha de comando, criação)."""
    done = subprocess.run(  # noqa: S603 - executável do Windows e texto fixo
        [str(POWERSHELL), "-NoProfile", "-NonInteractive", "-Command", _LIST_PROCESSES],
        check=True,
        capture_output=True,
        creationflags=CREATE_NO_WINDOW,
        timeout=180,  # o PC pode estar muito carregado: listar processos chega a passar de 1 min
    )
    rows = json.loads(done.stdout.decode("utf-8-sig") or "[]")
    if isinstance(rows, dict):
        rows = [rows]
    return [
        Proc(r["p"], r["pp"], r["n"] or "", r["e"] or "", r["c"] or "", r["t"] or 0, r["s"] or 0)
        for r in rows
    ]


# A tarefa agendada da instalação real se repete de 10 em 10 minutos: cada repetição abre um
# `wscript.exe launcher.vbs` (e um lançador que logo desiste, pelo mutex) que dura segundos.
TRANSIENT_SECONDS = 120


def is_transient(proc: Proc, now: float) -> bool:
    """Processo da instalação real que nasce e morre sozinho (não prova que o ensaio a tocou)."""
    if proc.name.lower() == "wscript.exe":
        return True
    started = proc.created / 10_000_000 - 11_644_473_600  # FILETIME -> segundos desde 1970
    return now - started < TRANSIENT_SECONDS


def ancestors_of(pid: int, procs: Iterable[Proc]) -> set[int]:
    by_pid = {p.pid: p for p in procs}
    chain = {pid}
    while pid in by_pid and by_pid[pid].ppid not in chain and by_pid[pid].ppid in by_pid:
        pid = by_pid[pid].ppid
        chain.add(pid)
    return chain


@dataclass(slots=True)
class Tracker:
    """Quais processos pertencem ao ensaio: os que citam a pasta temporária e os descendentes
    dos que já eram do ensaio. Nunca inclui o próprio ensaio nem a instalação real."""

    root: str
    real_base: str
    started: int = 0
    known: dict[tuple[int, int], Proc] = field(default_factory=dict)
    protected: set[int] = field(default_factory=set)

    def is_candidate(self, proc: Proc) -> bool:
        """Processo que pode pertencer ao ensaio: criado depois dele e fora da sessao do sistema."""
        return proc.pid > LAST_SYSTEM_PID and proc.session != 0 and proc.created >= self.started

    def current(self, procs: list[Proc]) -> list[Proc]:
        root, real = self.root.lower(), self.real_base.lower()
        member: dict[int, Proc] = {}
        for proc in procs:
            text = f"{proc.exe}\n{proc.cmd}".lower()
            if proc.pid in self.protected or real in text or not self.is_candidate(proc):
                continue
            if root in text:
                member[proc.pid] = proc
        grew = True
        while grew:
            grew = False
            for proc in procs:
                if (
                    proc.ppid in member
                    and proc.pid not in member
                    and proc.pid not in self.protected
                    and self.is_candidate(proc)
                    and proc.created >= member[proc.ppid].created
                ):
                    member[proc.pid] = proc
                    grew = True
        for proc in member.values():
            self.known[proc.key] = proc
        return sorted(member.values(), key=lambda p: p.pid)
