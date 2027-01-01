"""Supervisor `run-agent.ps1`: as rotinas de parada, sem o laço, só alcançam o agente antigo desta
instalação."""

import json
import shutil
import subprocess
from contextlib import ExitStack
from pathlib import Path

from .support_single_agent import FAKE_INVENTORY, ps_quote, run_routines, windows_only
from .test_supervisor_guardrails import SYSTEM32


@windows_only
def test_stop_requires_the_original_pid_and_creation_time_even_if_cim_fails(tmp_path: Path) -> None:
    # Exercita as rotinas de parada sem iniciar o supervisor. O PID existe de verdade, mas
    # pertence a outro processo; toda tentativa de taskkill fica registrada no dublê.
    result = run_routines(
        tmp_path,
        "parada.ps1",
        """
$ErrorActionPreference = 'Stop'
function Write-SupLog($Level, $Message) {
    if ($Message -like '*ainda estava vivo*') { $script:falseAlarm = $true }
}
function taskkill.exe { $script:kills++ }
function Get-CimInstance {
    if ($script:unavailable) { throw 'CIM indisponivel' }
    return $script:entry
}
$kills = 0
$stopWaitSeconds = 0
$now = Get-CimStartTime (Get-Process -Id $PID)
$old = $now.AddMinutes(-1)
$roots = @{ $PID = $old }
$entry = [pscustomobject]@{ ProcessId = $PID; ParentProcessId = 0; CreationDate = $now }
if (-not (Stop-ProcessTrees $roots 'teste')) { throw 'o PID ja foi reutilizado' }
if (-not (Stop-AgentLeftovers $roots) -or $falseAlarm) { throw 'acusou vivo pelo historico' }
$entry.CreationDate = $old
if (-not (Stop-ProcessTrees $roots 'teste')) { throw 'o handle pertence a outro processo' }
$parent = [pscustomobject]@{ Id = $PID; StartTime = $old; ExitTime = $now }
$entry = [pscustomobject]@{ ProcessId = $PID + 1; ParentProcessId = $PID; CreationDate = $old }
foreach ($outside in @($old.AddSeconds(-1), $now.AddSeconds(1))) {
    $entry.CreationDate = $outside
    if (@(Get-ProcessTreeItems @{} $parent).Count) { throw 'o filho pertence a outro pai' }
}
$unavailable = $true
if (Stop-ProcessTrees $roots 'teste') { throw 'consulta falha passou por arvore vazia' }
if (Stop-AgentLeftovers @{}) { throw 'consulta falha passou por instalacao vazia' }
if ($kills -ne 0) { throw 'tentou encerrar um PID sem identidade confirmada' }
""",
    )
    assert result.returncode == 0, result.stderr


@windows_only
def test_a_run_still_alive_after_the_tree_stop_delays_the_new_agent(tmp_path: Path) -> None:
    # A árvore parou "com sucesso", mas a conferência seguinte ainda acha um `run` desta
    # instalação (escapou da árvore ou subiu durante a parada): o novo não pode subir.
    app = tmp_path / "UniOver" / "app"
    result = run_routines(
        tmp_path,
        "conferencia.ps1",
        FAKE_INVENTORY
        + f"""
$paths = @({ps_quote(app)})
$entries = @(New-Run 4242 {ps_quote(app)})
$roots = @{{}}
if (Stop-AgentLeftovers $roots $null $paths) {{ throw 'subiu com um agente da instalacao vivo' }}
if ($stops -ne 1 -or $queries -ne 2) {{ throw "paradas $stops, consultas $queries" }}
if (-not $roots.ContainsKey(4242)) {{ throw 'o sobrevivente nao ficou para a proxima tentativa' }}
if (-not ($log -like '*seguiu de pe depois da parada (pid 4242)*')) {{ throw ($log -join ' | ') }}

$log.Clear(); $queries = 0; $failFrom = 2
if (Stop-AgentLeftovers @{{}} $null $paths) {{ throw 'conferencia falha liberou a partida' }}
if (-not ($log -like '*depois da parada: CIM indisponivel*')) {{ throw ($log -join ' | ') }}

$queries = 0; $failFrom = 0; $entries = @()
if (-not (Stop-AgentLeftovers @{{}} $null $paths)) {{ throw 'sem sobra a partida devia seguir' }}
if ($queries -ne 2) {{ throw "consultas $queries" }}
""",
    )
    assert result.returncode == 0, result.stderr


@windows_only
def test_a_command_that_only_mentions_the_install_is_not_an_old_agent(tmp_path: Path) -> None:
    base = tmp_path / "Uni [Over] x"
    app, venv = base / "app", base / "runtime" / "venv"
    entry = venv / "Scripts" / "uniover-agent.exe"
    python = venv / "Scripts" / "python.exe"
    shell = r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"
    findstr, uv = r"C:\Windows\System32\findstr.exe", r"C:\uv\uv.exe"
    mentions = [
        (findstr, f'findstr.exe /c:"uniover-agent run" "{app}\\agent.log"'),
        (shell, f'powershell.exe -Command "Select-String -Path {app}\\* uniover-agent run"'),
        (r"C:\Windows\System32\cmd.exe", f'cmd.exe /c echo uniover-agent run "{venv}"'),
        (uv, f'uv.exe run --project "C:\\my\\tool" uniover-agent run "{app}"'),
    ]
    agents = [
        (uv, f'"{uv}" run --project "{app}" --no-dev uniover-agent run'),
        (str(entry), f'"{entry}" run'),
        (r"C:\Python\python.exe", f'"{python}" "{entry}" run'),
        ("", f'"{app}\\.venv\\Scripts\\uniover-agent.exe" run'),
    ]
    records = "\n".join(
        f"    [pscustomobject]@{{ ProcessId = {pid}; CreationDate = $created; "
        f"ExecutablePath = {ps_quote(image)}; CommandLine = {ps_quote(line)} }}"
        for pid, (image, line) in enumerate(mentions + agents, start=7001)
    )
    expected = ",".join(str(7001 + len(mentions) + i) for i in range(len(agents)))
    result = run_routines(
        tmp_path,
        "mencoes.ps1",
        FAKE_INVENTORY
        + f"""
$entries = @(
{records}
)
$roots = @{{}}
$null = Stop-AgentLeftovers $roots $null @({ps_quote(app)}, {ps_quote(venv)})
$found = @($roots.Keys | Sort-Object) -join ','
if ($found -ne '{expected}') {{ throw ('encontrados: ' + $found) }}
""",
        base,
    )
    assert result.returncode == 0, result.stderr


@windows_only
def test_after_a_handover_the_check_covers_the_slot_now_in_use(tmp_path: Path) -> None:
    # A partida acompanhada foi da versão A; a passagem trocou o processo pelo da versão B sem
    # voltar ao laço. A conferência acha o `run` de B (e o que sobrou de A), mas nada de outra
    # instalação nem de um nome que só começa igual.
    base = tmp_path / "UniOver"
    old_sha, new_sha = "a" * 40, "b" * 40
    slot_a, venv_a = base / "app.staging" / old_sha, base / "runtime" / f"venv-{old_sha}"
    slot_b, venv_b = base / "app.staging" / new_sha, base / "runtime" / f"venv-{new_sha}"
    (base / "runtime").mkdir(parents=True)
    pointer = {
        "v": 1,
        "current": {
            "sha": new_sha,
            "app": f"app.staging\\{new_sha}",
            "venv": f"runtime\\venv-{new_sha}",
        },
        "previous": {
            "sha": old_sha,
            "app": f"app.staging\\{old_sha}",
            "venv": f"runtime\\venv-{old_sha}",
        },
    }
    (base / "runtime" / "current.json").write_text(
        json.dumps(pointer, ensure_ascii=False), encoding="utf-8"
    )
    other = tmp_path / "Outra" / "UniOver" / "app.staging" / new_sha
    result = run_routines(
        tmp_path,
        "passagem.ps1",
        FAKE_INVENTORY
        + f"""
$entries = @(
    (New-Run 5001 {ps_quote(slot_b)}),
    (New-Run 5002 {ps_quote(slot_a)}),
    (New-Run 5003 {ps_quote(other)}),
    (New-Run 5004 {ps_quote(f"{slot_b}x")}),
    (New-Run 5005 {ps_quote(f"{venv_b}-old")}),
    (New-Run 5006 {ps_quote(base / "app.staging")})
)
$roots = @{{}}
$null = Stop-AgentLeftovers $roots $null @({ps_quote(slot_a)}, {ps_quote(venv_a)})
$found = @($roots.Keys | Sort-Object)
if (($found -join ',') -ne '5001,5002') {{ throw ('encontrados: ' + ($found -join ',')) }}
$places = @(Get-InstallationAgentPaths @({ps_quote(slot_a)}, {ps_quote(venv_a)}))
foreach ($need in @({ps_quote(slot_b)}, {ps_quote(venv_b)})) {{
    if ($places -notcontains $need) {{ throw ('faltou ' + $need) }}
}}
""",
    )
    assert result.returncode == 0, result.stderr


@windows_only
def test_leftover_search_only_stops_the_executable_from_its_own_install(tmp_path: Path) -> None:
    venv = tmp_path / "UniOver" / "runtime" / "venv"
    other_venv = tmp_path / "outra pasta" / "UniOver" / "runtime" / "venv"
    with ExitStack() as stack:
        agents = []
        for directory in (venv, other_venv):
            executable = directory / "Scripts" / "uniover-agent.exe"
            executable.parent.mkdir(parents=True)
            shutil.copyfile(SYSTEM32 / "cmd.exe", executable)
            # Cada cópia espera pela entrada padrão, com o mesmo nome e o mesmo argumento run.
            agent = stack.enter_context(
                subprocess.Popen(  # noqa: S603 - cópia do cmd do sistema na instalação de teste
                    [str(executable), "run", "/d", "/q"],
                    stdin=subprocess.PIPE,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=0x08000000,
                )
            )
            stack.callback(agent.kill)
            agents.append(agent)
        own, other = agents
        result = run_routines(
            tmp_path,
            "instalacoes.ps1",
            rf"""
$ErrorActionPreference = 'Stop'
$filter = 'ProcessId = {own.pid} OR ProcessId = {other.pid}'
function Write-SupLog($Level, $Message) {{ [Console]::Error.WriteLine($Message) }}
function Get-CimInstance {{
    CimCmdlets\Get-CimInstance Win32_Process -Filter $filter -ErrorAction Stop
}}
if (@(Get-CimInstance).Count -ne 2) {{ throw 'inventario incompleto' }}
$stopWaitSeconds = 5
$roots = @{{}}
if (-not (Stop-AgentLeftovers $roots $null @({ps_quote(venv)}))) {{ throw 'falha na parada' }}
if ($roots.Count -ne 1 -or -not $roots.ContainsKey({own.pid})) {{
    throw ('selecionados: ' + ($roots.Keys -join ','))
}}
""",
        )
        assert result.returncode == 0, (result.stdout, result.stderr)
        assert own.poll() is not None
        assert other.poll() is None
