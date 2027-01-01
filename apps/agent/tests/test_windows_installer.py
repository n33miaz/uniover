"""Guardas estáticas do instalador Windows e do wrapper que ele gera."""

import ast
import json
import os
import re
import subprocess
import time
import zipfile
from pathlib import Path

import pytest

from uniover_agent.adapters import installation
from uniover_agent.adapters.process import NO_WINDOW
from uniover_agent.adapters.self_update import PRODUCTION_REF
from uniover_agent.adapters.update_basics import CHANNELS, DEFAULT_CHANNEL

from .launcher_isolation import isolated_launcher

INSTALLER = Path(__file__).parents[1] / "tools" / "install-windows.ps1"
LAUNCHER = Path(__file__).parents[1] / "tools" / "launcher.ps1"
RUNNER = Path(__file__).parents[1] / "tools" / "run-agent.ps1"
STARTUP_NAMES = Path(__file__).parents[1] / "tools" / "windows-startup.json"
UPDATE_CHANNEL = Path(__file__).parents[1] / "tools" / "update-channel.json"
LAUNCHER_VBS = Path(__file__).parents[1] / "tools" / "launcher.vbs"
CMD_COPIES = (
    Path(__file__).parents[1] / "tools" / "conectar-uniover.cmd",
    Path(__file__).parents[2] / "web" / "public" / "conectar" / "conectar-uniover.cmd",
)
SOURCE = Path(__file__).parents[1] / "src" / "uniover_agent"
POWERSHELL = os.path.join(
    os.environ["SystemRoot"], "System32", "WindowsPowerShell", "v1.0", "powershell.exe"
)


def test_the_generated_wrapper_is_ascii_and_recovers_the_uv_and_venv() -> None:
    wrapper = RUNNER.read_text(encoding="utf-8")
    assert wrapper.isascii()
    assert "Microsoft\\WinGet\\Links\\uv.exe" in wrapper
    assert "Microsoft\\WindowsApps\\uv.exe" in wrapper
    assert ".local\\bin\\uv.exe" in wrapper
    assert "Remove-InstallFolder $venv" in wrapper
    assert "Remove-Item -LiteralPath $venv -Recurse" not in wrapper


def test_windows_startup_names_have_one_source_for_install_and_update() -> None:
    names = json.loads(STARTUP_NAMES.read_text(encoding="utf-8"))
    assert names == {
        "startup_app_name": "uniover",
        "scheduled_task_name": "uniover",
        "scheduled_task_priority": 1,
    }
    assert names["startup_app_name"] == names["scheduled_task_name"]
    assert names["startup_app_name"]
    assert (installation.STARTUP_APP_NAME, installation.TASK_NAME) == (
        names["startup_app_name"],
        names["scheduled_task_name"],
    )
    for script in (INSTALLER, RUNNER):
        assert "tools\\windows-startup.json" in script.read_text(encoding="utf-8")
    assert "'Startup'" in RUNNER.read_text(encoding="utf-8")
    assert "Move-StartupApproval" in RUNNER.read_text(encoding="utf-8")
    assert "@($taskName, $previousTaskName)" in INSTALLER.read_text(encoding="utf-8")


def test_startup_shortcut_script_requests_the_tray_without_touching_the_agent(
    tmp_path: Path,
) -> None:
    base = tmp_path / "local" / "UniOver"
    tools = base / "app" / "tools"
    runtime = base / "runtime"
    tools.mkdir(parents=True)
    runtime.mkdir()
    script = tools / "tray-open.vbs"
    script.write_bytes((INSTALLER.parent / "tray-open.vbs").read_bytes())
    closed = runtime / "tray-closed"
    closed.touch()
    wscript = Path(os.environ["SystemRoot"]) / "System32" / "wscript.exe"

    done = subprocess.run(  # noqa: S603 - WScript do sistema em pasta isolada
        [str(wscript), "//B", "//Nologo", str(script)],
        env=os.environ | {"LOCALAPPDATA": str(tmp_path / "local")},
        capture_output=True,
        check=False,
        timeout=15,
        creationflags=0x08000000,
    )
    assert done.returncode == 0
    assert (runtime / "tray-start-request").exists()
    assert not closed.exists()


def test_the_wrapper_checks_for_updates_while_the_agent_is_alive_and_rolls_back_bad_ones() -> None:
    wrapper = RUNNER.read_text(encoding="utf-8")
    assert "AddMinutes(10)" in wrapper
    assert "Get-Random -Minimum 0 -Maximum 120" in wrapper
    assert "app.previous" in wrapper
    assert ".blocked-versions" in wrapper
    assert "$falls -lt 3" in wrapper
    assert "taskkill.exe /PID $Process.Id /T /F" in wrapper
    assert "Stop-Tree $process" in wrapper


def test_the_task_has_no_battery_or_time_limit_and_keeps_the_repairable_launcher() -> None:
    installer = INSTALLER.read_text(encoding="utf-8")
    assert "New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME" in installer
    assert "-RepetitionInterval (New-TimeSpan -Minutes 10)" in installer
    assert "-RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)" in installer
    assert "-StartWhenAvailable" in installer
    assert "-ExecutionTimeLimit ([TimeSpan]::Zero)" in installer
    assert "-AllowStartIfOnBatteries -DontStopIfGoingOnBatteries" in installer
    assert installer.count("Write-AgentLauncher") == 3
    assert "run-agent.fallback.ps1" in installer


def test_the_launcher_falls_back_when_the_updated_wrapper_is_absent() -> None:
    launcher = LAUNCHER.read_text(encoding="utf-8")
    assert launcher.isascii()
    assert "Test-Path -LiteralPath $current" in launcher
    assert "Test-Path -LiteralPath $legacy" in launcher
    assert "Test-Path -LiteralPath $fallback" in launcher
    assert "run-agent.fallback.ps1" in launcher


def test_launcher_runs_its_fallback_when_updated_wrapper_is_missing(tmp_path: Path) -> None:
    base = tmp_path / "UniOver"
    base.mkdir()
    marker = tmp_path / "fallback.txt"
    # O `Set-Content` cria o arquivo e o mantém aberto sem deixar ler até terminar: o marcador
    # existir não quer dizer que já dá para lê-lo. Grava ao lado e renomeia, já fechado.
    (base / "run-agent.fallback.ps1").write_text(
        "$partial = $env:UNIOVER_TEST_MARKER + '.partial'\n"
        "Set-Content -LiteralPath $partial -Value fallback\n"
        "Move-Item -LiteralPath $partial -Destination $env:UNIOVER_TEST_MARKER\n",
        encoding="ascii",
    )
    environment = os.environ | {
        "LOCALAPPDATA": str(tmp_path),
        "UNIOVER_TEST_MARKER": str(marker),
    }
    process = subprocess.Popen(  # noqa: S603 - executável e argumentos fixos do Windows
        [
            POWERSHELL,
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(isolated_launcher(tmp_path)),
        ],
        env=environment,
    )
    try:
        # O lançador lista os processos (Get-CimInstance) antes do fallback: com muitos processos
        # abertos, ou outros testes rodando, isso leva bem mais que 10 s.
        deadline = time.monotonic() + 90
        while not marker.exists() and time.monotonic() < deadline:
            time.sleep(0.1)
        assert marker.read_text(encoding="utf-8").strip() == "fallback"
    finally:
        process.terminate()
        process.wait(timeout=5)


def test_installer_migrates_the_old_layout_and_creates_the_user_facing_files() -> None:
    installer = INSTALLER.read_text(encoding="utf-8")
    for old, new in (
        ("agent-src", "app"),
        ("agent.toml", "config\\agent.toml"),
        ("agent.log", "logs\\agent.log"),
        ("conectar.html", "web\\conectar.html"),
        (".blocked-versions", "runtime\\.blocked-versions"),
        ("update-trial.txt", "runtime\\update-trial.txt"),
    ):
        assert old in installer and new in installer
    assert "LEIA-ME.txt" in installer
    assert "$startupAppName + '.lnk'" in installer


def test_powershell_scripts_are_ascii_and_parse_in_windows_powershell() -> None:
    for script in (INSTALLER, LAUNCHER, RUNNER):
        assert script.read_bytes().isascii()
        escaped = str(script).replace("'", "''")
        command = (
            "$tokens=$null;$errors=$null;"
            "[System.Management.Automation.Language.Parser]::ParseFile("
            f"'{escaped}',[ref]$tokens,[ref]$errors)|Out-Null;"
            "if($errors.Count){$errors|ForEach-Object {$_.ToString()};exit 1}"
        )
        result = subprocess.run(  # noqa: S603 - executável fixo; script é arquivo do repositório
            [POWERSHELL, "-NoProfile", "-Command", command],
            check=False,
            capture_output=True,
            text=True,
        )
        assert result.returncode == 0, result.stderr or result.stdout


def test_launcher_also_respects_the_old_mutex_only_in_the_real_installation_folder() -> None:
    text = LAUNCHER.read_text(encoding="utf-8")
    old_name = "'Local" + chr(92) + "UniOverLauncher'"  # o nome antigo, sem a pasta
    new_name = "'Local" + chr(92) + "UniOverLauncher-' + $key"  # o novo, com o hash da pasta
    assert old_name in text
    assert new_name in text
    # O antigo só é disputado quando a pasta é a instalação real (não em pasta temporária).
    guard = text.index("-ieq $realBase")
    assert guard < text.index(old_name) < text.index("while ($true)")
    assert text.index(new_name) < guard
    assert text.count("exit 0") >= 2


def test_the_tray_never_holds_the_executable_that_the_sync_replaces() -> None:
    # O ícone roda do mesmo ambiente: aberto durante o sync, prende o uniover-agent.exe e o agente
    # nunca mais sobe depois de uma atualização.
    runner = RUNNER.read_text(encoding="utf-8")
    sync_body = runner.split("function Sync-Agent", 1)[1].split("function ", 1)[0]
    assert sync_body.lstrip().split("\n", 1)[1].strip().startswith("Stop-VenvUsers")
    loop = runner.split("while ($true) {", 1)[1]
    assert loop.index("Sync-Agent $uv") < loop.index("Update-Tray $uv")
    startup_update = loop.split("$updated = Invoke-Update $uv", 1)[1].split("exit 42", 1)[0]
    assert "Stop-Tree $tray" in startup_update


# ---- nenhuma janela de console, nem por um instante ----


def _vbs_run_calls(script: str, tmp_path: Path, build: str = "26100") -> list[str]:
    """Executa o VBS com um Shell falso que so anota `Run(comando, estilo, espera)`.

    `build` e o numero da versao do Windows que o falso devolve ao `RegRead`.
    """
    fake = (
        "Class FakeShell\r\n"
        "  Public Sub Run(a, b, c)\r\n"
        '    WScript.Echo "RUN|" & b & "|" & c & "|" & a\r\n'
        "  End Sub\r\n"
        "  Public Function RegRead(a)\r\n"
        f'    RegRead = "{build}"\r\n'
        "  End Function\r\n"
        "  Public Function ExpandEnvironmentStrings(a)\r\n"
        '    ExpandEnvironmentStrings = "C:\\Fake"\r\n'
        "  End Function\r\n"
        "End Class\r\n"
        "Class FakeFso\r\n"
        "  Public Sub DeleteFile(a)\r\n"
        "  End Sub\r\n"
        "End Class\r\n"
        "Function MakeObj(name)\r\n"
        '  If name = "WScript.Shell" Then\r\n'
        "    Set MakeObj = New FakeShell\r\n"
        "  Else\r\n"
        "    Set MakeObj = New FakeFso\r\n"
        "  End If\r\n"
        "End Function\r\n"
    )
    wrapped = tmp_path / "check.vbs"
    body = script.replace("Option Explicit\r\n", "").replace("Option Explicit\n", "")
    wrapped.write_bytes((fake + body.replace("CreateObject(", "MakeObj(")).encode("ascii"))
    cscript = Path(os.environ["SystemRoot"]) / "System32" / "cscript.exe"
    result = subprocess.run(  # noqa: S603 - executável do sistema; script gerado pelo teste
        [str(cscript), "//nologo", str(wrapped)],
        check=False,
        capture_output=True,
        text=True,
        creationflags=0x08000000,
    )
    assert result.returncode == 0, result.stderr or result.stdout
    return [line for line in result.stdout.splitlines() if line.startswith("RUN|")]


def test_launcher_vbs_is_ascii_and_opens_the_powershell_launcher_with_a_hidden_window(
    tmp_path: Path,
) -> None:
    text = LAUNCHER_VBS.read_text(encoding="ascii")
    calls = _vbs_run_calls(text, tmp_path)
    assert len(calls) == 1
    style, wait, command = calls[0].split("|")[1:]
    assert style == "0", "estilo 0 = janela oculta desde a criacao"
    assert wait.lower() in ("false", "falso")
    # Windows 10 2004 em diante: o PowerShell nasce num console sem janela (o Terminal do
    # Windows nao o adota).
    assert command.startswith(
        "C:\\Fake\\System32\\conhost.exe --headless powershell.exe -NoProfile"
    )
    assert "-ExecutionPolicy Bypass -WindowStyle Hidden -File" in command
    assert command.endswith('\\launcher.ps1"')
    # Windows mais antigo (sem `--headless`): o PowerShell oculto direto, como antes.
    (old_style, _, old_command) = _vbs_run_calls(text, tmp_path, build="17763")[0].split("|")[1:]
    assert old_style == "0"
    assert old_command.startswith(
        "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File"
    )


def test_the_vbs_written_by_the_migration_is_the_same_as_the_one_in_tools() -> None:
    shipped = LAUNCHER_VBS.read_text(encoding="ascii").replace("\r\n", "\n")
    assert installation.LAUNCHER_VBS.replace("\r\n", "\n") == shipped


def test_the_task_survives_crashes_and_stays_interactive_for_the_credential_vault() -> None:
    """Sobe no logon, sobe de novo a cada 10 min e reinicia por falha; sem S4U nem inicialização."""
    installer = INSTALLER.read_text(encoding="utf-8")
    action = installer[installer.index("function Register-AgentTask") :]
    action = action[: action.index("function Move-LegacyLayout")]
    assert "-LogonType Interactive" in action
    assert "S4U" not in action
    assert "AtStartup" not in action
    assert "WakeToRun" not in action
    assert "-MultipleInstances IgnoreNew" in action
    # O atualizador aplica exatamente os mesmos gatilhos e limites que o instalador.
    updater = installation.launcher_task_script(Path("C:/x"))
    for fragment in (
        "-AtLogOn",
        "-RepetitionInterval (New-TimeSpan -Minutes 10)",
        "-RestartCount 999",
        "-RestartInterval (New-TimeSpan -Minutes 1)",
        "-MultipleInstances IgnoreNew",
        "-StartWhenAvailable",
        # O rótulo de inicialização vai na descrição: os dois a gravam.
        "-Description",
    ):
        assert fragment in updater
        assert fragment in action


def test_the_updater_replaces_action_triggers_and_settings_and_reverts_all_three_on_failure() -> (
    None
):
    script = installation.launcher_task_script(Path("C:/x"))
    assert "Set-ScheduledTask -TaskName $name -Action $a -Trigger $t -Settings $s" in script
    assert "-Action $old -Trigger $oldT -Settings $oldS" in script
    assert "$read.Settings.RestartCount -ne 999" in script
    # A tarefa já instalada ganha o rótulo na descrição sem refazer ação, gatilhos nem limites.
    assert "$read.Description" in script
    assert "Set-ScheduledTask -InputObject $read" in script
    # Um agente já instalado refaz a tarefa quando a versão do ajuste muda.
    assert installation.LAUNCHER_TASK_VERSION != "wscript-1"


def test_the_registered_task_opens_wscript_not_powershell(tmp_path: Path) -> None:
    script = installation.launcher_task_script(tmp_path)
    assert "wscript.exe" in script
    assert "//B //Nologo" in script
    assert str(tmp_path / "launcher.vbs") in script
    assert "powershell" not in script.lower()
    installer = INSTALLER.read_text(encoding="utf-8")
    action = installer[installer.index("function Register-AgentTask") :]
    primary = action[: action.index("else {")]
    assert "New-ScheduledTaskAction -Execute $wscript" in primary
    assert "//B //Nologo" in primary
    assert "powershell.exe" not in primary


def test_an_old_installation_is_pointed_to_the_hidden_launcher_once(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    (tmp_path / "runtime").mkdir()
    calls: list[Path] = []

    def register(root: Path, **_kwargs: str) -> bool:
        calls.append(root)
        return True

    monkeypatch.setattr(installation, "_register_launcher_task", register)

    installation._ensure_hidden_launcher_task(tmp_path)
    installation._ensure_hidden_launcher_task(tmp_path)

    assert calls == [tmp_path]
    marker = tmp_path / "runtime" / "launcher-task"
    assert marker.read_text(encoding="utf-8") == (
        f"{installation.LAUNCHER_TASK_VERSION}|{installation.TASK_NAME}"
    )


def test_a_failed_registration_is_tried_again_next_time(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    (tmp_path / "runtime").mkdir()
    results = iter([False, True])
    monkeypatch.setattr(
        installation, "_register_launcher_task", lambda _root, **_kwargs: next(results)
    )

    installation._ensure_hidden_launcher_task(tmp_path)
    assert not (tmp_path / "runtime" / "launcher-task").exists()
    failed = tmp_path / "runtime" / "launcher-task.failed"
    assert failed.exists()
    # Dentro do prazo de espera nem tenta (cada tentativa custa segundos no PC da pessoa).
    installation._ensure_hidden_launcher_task(tmp_path)
    assert not (tmp_path / "runtime" / "launcher-task").exists()
    old = time.time() - installation.RETRY_AFTER_SECONDS - 10
    os.utime(failed, (old, old))
    installation._ensure_hidden_launcher_task(tmp_path)
    assert (tmp_path / "runtime" / "launcher-task").exists()
    assert not failed.exists()


def test_the_real_install_reregisters_the_task_and_the_takeover_starts_wscript_not_powershell(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    tools = tmp_path / "app" / "tools"
    tools.mkdir(parents=True)
    for name in ("launcher.ps1", "run-agent.ps1"):
        (tools / name).write_bytes((Path(__file__).parents[1] / "tools" / name).read_bytes())
    registered: list[Path] = []
    started: list[tuple[list[str], int]] = []

    def register(root: Path, **_kwargs: str) -> bool:
        registered.append(root)
        return True

    def popen(command: list[str], **kwargs: int) -> None:
        started.append((command, kwargs["creationflags"]))

    monkeypatch.setattr(installation, "_is_real_installation", lambda _root: True)
    monkeypatch.setattr(installation, "_register_launcher_task", register)
    monkeypatch.setattr(installation, "_windows_script_host_works", lambda _root: True)
    monkeypatch.setattr(installation, "_apply_power_settings", lambda *_args: None)
    monkeypatch.setattr(subprocess, "Popen", popen)
    monkeypatch.delenv("UNIOVER_LEGACY_TAKEOVER", raising=False)

    installation._install_launcher(tmp_path, start_now=True, real=True)

    assert registered == [tmp_path]
    ((command, flags),) = started
    assert Path(command[0]).name.lower() == "wscript.exe"
    assert command[1:3] == ["//B", "//Nologo"]
    assert command[3] == str(tmp_path / "launcher.vbs")
    assert flags == NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP
    monkeypatch.delenv("UNIOVER_LEGACY_TAKEOVER", raising=False)


def test_no_python_call_opens_a_process_without_hiding_its_console() -> None:
    """Todo subprocess passa por `adapters/process.py` (ou leva `creationflags`)."""
    sync_spawners = {"run", "Popen", "check_output", "check_call", "call"}
    missing: list[str] = []
    # Os demais adaptadores seguem a regra pelo `process.py` (teste em test_process_and_arp).
    for name in ("installation.py", "tv_pairing.py"):
        path = SOURCE / "adapters" / name
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Attribute):
                continue
            owner = ast.unparse(node.func.value)
            spawns = (owner == "subprocess" and node.func.attr in sync_spawners) or (
                owner in ("asyncio", "asyncio.subprocess")
                and node.func.attr.startswith("create_subprocess_")
            )
            if spawns and not any(keyword.arg == "creationflags" for keyword in node.keywords):
                missing.append(f"{path.name}:{node.lineno} {owner}.{node.func.attr}")
    assert missing == []


def test_no_powershell_script_starts_a_console_process_through_start_process() -> None:
    """Start-Process cria um console novo e so o esconde depois (pisca); filhos herdam o oculto."""
    allowed = (
        "Start-Process -FilePath $pageFile",  # abre o navegador (programa de janela)
        "Start-Process -FilePath $systemShell -Verb RunAs -WindowStyle Hidden",  # o UAC, oculto
    )
    offenders: list[str] = []
    for script in (INSTALLER, LAUNCHER, RUNNER):
        for number, line in enumerate(script.read_text(encoding="utf-8").splitlines(), start=1):
            code = line.split("#", 1)[0]
            if "Start-Process" in code and not any(item in code for item in allowed):
                offenders.append(f"{script.name}:{number}: {line.strip()}")
    assert offenders == []
    runner = RUNNER.read_text(encoding="utf-8")
    assert "$info.CreateNoWindow = $true" in runner
    assert "$info.UseShellExecute = $false" in runner
    assert "Start-Hidden $uv $arguments" in runner


def test_the_installer_has_no_console_prompts_in_the_automatic_mode() -> None:
    installer = INSTALLER.read_text(encoding="utf-8")
    automatic = installer[
        installer.index("function Invoke-AutomaticInstall") : installer.index("# --- Modo manual")
    ]
    assert "Read-Host" not in automatic
    assert "-Verb RunAs" in installer
    assert installer.count("Read-Host") == 1  # so o modo manual (terminal visivel)
    assert "Write-Page 'Tudo pronto'" in installer
    assert "Show-TvOutcome $tvState" in automatic
    assert "pair --if-needed --no-browser --installing" in automatic
    # O uv e o Python (a regra do Firewall leva o caminho dele), o aviso do
    # O QR do celular, depois o unico aviso do Windows, depois a TV, depois o inicio automatico.
    order = [
        "Find-Uv",
        "Find-AgentPython",
        "Invoke-Prepare $uv",
        "Install-Adb",
        "uniover-agent pair",
        "Get-DesktopPlan $uv",
        "Set-SystemSettings $agentPython",
        "'tv-find'",
        "tv-pair --if-needed --installing --code-on-phone",
        "Register-AgentTask",
    ]
    positions = [automatic.index(item) for item in order]
    assert positions == sorted(positions)
    # Nenhuma janela alem do aviso do Windows: sem pergunta de pasta e sem caixa do codigo da
    # TV no PC.
    assert "Select-InstallFolder" not in installer
    assert "FolderBrowserDialog" not in installer


def test_the_elevated_part_only_applies_system_settings() -> None:
    installer = INSTALLER.read_text(encoding="utf-8")
    start = installer.index("$elevated = @'")
    block = installer[start : installer.index("'@", start + 20)]
    forbidden = (
        "LOCALAPPDATA",
        "USERNAME",
        "Register-ScheduledTask",
        "Credential",
        "icacls",
        "APPDATA",
    )
    for word in forbidden:
        assert word not in block
    assert "& $powercfg /change standby-timeout-ac 0" in block
    assert "& $powercfg /change hibernate-timeout-ac 0" in block
    assert "monitor-timeout" not in block  # a tela pode apagar
    assert "-Protocol UDP -LocalPort 1900" in block
    assert "-Profile Private,Domain" in block
    assert "Public" not in block
    assert "-RemoteAddress LocalSubnet" in block
    assert "Remove-NetFirewallRule" in block  # idempotente: recria a regra em vez de empilhar
    after = installer[installer.index("function Get-AdministratorCommand") :]
    assert "-EncodedCommand" in after
    assert "-Verb RunAs -WindowStyle Hidden -Wait:(-not $Desktop) -PassThru" in after
    assert (
        "catch {" in after[after.index("-Verb RunAs") :]
    )  # UAC recusado: segue sem as configuracoes
    assert block.isascii()


@pytest.mark.parametrize("copy", CMD_COPIES)
def test_the_cmd_leaves_no_console_open_and_both_copies_are_equal(copy: Path) -> None:
    data = copy.read_bytes()
    assert data == CMD_COPIES[0].read_bytes()
    assert data.isascii()
    assert b"\r\n" in data
    text = data.decode("ascii").lower()
    assert "pause" not in text
    assert 'start "" wscript.exe //b //nologo' in text
    assert text.rstrip().endswith("exit")


def test_the_cmd_writes_a_vbs_that_runs_the_installer_hidden(tmp_path: Path) -> None:
    script = CMD_COPIES[0].read_text(encoding="ascii")
    generating = "\r\n".join(
        line for line in script.splitlines() if not line.startswith(("start ", "exit"))
    )
    runner = tmp_path / "generate.cmd"
    runner.write_bytes((generating + "\r\n").encode("ascii"))
    subprocess.run(  # noqa: S603 - cmd.exe do sistema; so grava o arquivo VBS no TEMP do teste
        [str(Path(os.environ["SystemRoot"]) / "System32" / "cmd.exe"), "/c", str(runner)],
        check=True,
        env=os.environ | {"TEMP": str(tmp_path)},
        creationflags=0x08000000,
    )
    (generated,) = tmp_path.glob("conectar-uniover-*.vbs")
    calls = _vbs_run_calls(generated.read_text(encoding="ascii"), tmp_path)
    assert len(calls) == 1
    style, _wait, command = calls[0].split("|")[1:]
    assert style == "0"
    assert command.startswith(
        "C:\\Fake\\System32\\conhost.exe --headless powershell.exe -NoProfile -ExecutionPolicy"
        " Bypass -WindowStyle Hidden -Command"
    )
    (old_command,) = (
        line.split("|", 3)[3]
        for line in _vbs_run_calls(generated.read_text(encoding="ascii"), tmp_path, "17763")
    )
    assert old_command.startswith(
        "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command"
    )
    assert "/main/apps/agent/tools/update-channel.json" in command
    assert "/'+$r+'/apps/agent/tools/install-windows.ps1" in command
    assert "^" not in command


def test_bootstrap_follows_the_production_ref_configured_once() -> None:
    """O instalador e os agentes instalados seguem o mesmo JSON."""
    installer = INSTALLER.read_text(encoding="utf-8")
    default_ref = re.search(r"\[string\]\$Ref = '([a-z]+)'", installer)
    assert default_ref is not None
    assert default_ref.group(1) == DEFAULT_CHANNEL
    for copy in CMD_COPIES:
        text = copy.read_text(encoding="ascii")
        assert "/main/apps/agent/tools/update-channel.json" in text
        assert "/'+$r+'/apps/agent/tools/install-windows.ps1" in text
    # O valor antigo develop no agent.toml segue a branch ativa do canal de produção.
    assert "update_channel" in installer
    assert set(CHANNELS) == {"main", "develop", "homolog"}
    assert (
        json.loads(UPDATE_CHANNEL.read_text(encoding="utf-8"))["production_ref"] == PRODUCTION_REF
    )


def test_every_uv_sync_and_run_of_the_installed_agent_leaves_out_the_dev_group() -> None:
    # O grupo `dev` do pyproject (pytest, mypy, ruff...) é do repositório e do CI, nunca do PC.
    # A flag vai em cada comando (uv antigos ignoram `UV_NO_DEV`); a variável é só reforço.
    def code(script: Path) -> list[str]:
        lines = script.read_text(encoding="utf-8").splitlines()
        return [line for line in lines if not line.lstrip().startswith("#")]

    installer = [line for line in code(INSTALLER) if re.search(r"&\s*\$uv\s+(?!@)", line, re.I)]
    find = [line for line in code(INSTALLER) if "$findArguments = @('run'" in line]
    runner = [line for line in code(RUNNER) if re.search(r"'(?:sync|run) --", line)]
    assert len(installer) >= 9
    assert len(find) == 1
    assert len(runner) >= 6
    assert [line for line in installer + find + runner if "--no-dev" not in line] == []
    for script in (INSTALLER, RUNNER):
        assert "$env:UV_NO_DEV = '1'" in script.read_text(encoding="utf-8")


WSCRIPT = os.path.join(os.environ["SystemRoot"], "System32", "wscript.exe")
STAGED_SHA = "a" * 40


def _run_cleanup(
    tmp_path: Path, links: dict[str, tuple[str, str]], label: str = "", *, uninstall: bool = False
) -> Path:
    """Cria .lnk de verdade numa pasta isolada e roda a limpeza de atalhos do instalador.

    `links`: caminho relativo a `Programs` -> (alvo, argumentos). Devolve a pasta `Programs`.
    """
    programs = tmp_path / "appdata" / "Microsoft" / "Windows" / "Start Menu" / "Programs"
    runtime = tmp_path / "UniOver" / "runtime"
    (programs / "Startup").mkdir(parents=True, exist_ok=True)
    runtime.mkdir(parents=True, exist_ok=True)
    (runtime / "startup-label.txt").write_text(label, encoding="utf-8")
    spec = tmp_path / "links.json"
    spec.write_text(
        json.dumps(
            [
                {"path": str(programs / name), "target": target, "arguments": arguments}
                for name, (target, arguments) in links.items()
            ]
        ),
        encoding="utf-8",
    )
    script = tmp_path / "test_cleanup.ps1"
    script.write_text(
        "\n".join(
            [
                "$ErrorActionPreference = 'Stop'",
                "$shell = New-Object -ComObject WScript.Shell",
                "$spec = [System.IO.File]::ReadAllText($env:UNIOVER_TEST_LINKS) | ConvertFrom-Json",
                "foreach ($item in $spec) {",
                "    $link = $shell.CreateShortcut($item.path)",
                "    $link.TargetPath = $item.target",
                "    $link.Arguments = $item.arguments",
                "    $link.Save()",
                "}",
                "$tokens = $null; $errors = $null",
                "$ast = [System.Management.Automation.Language.Parser]::ParseFile("
                "$env:UNIOVER_TEST_INSTALLER, [ref]$tokens, [ref]$errors)",
                "$found = $ast.Find({ param($node) "
                "($node -is [System.Management.Automation.Language.FunctionDefinitionAst]) "
                "-and ($node.Name -eq 'Cleanup-OldStartupShortcuts') }, $true)",
                "if ($null -eq $found) { throw 'Cleanup-OldStartupShortcuts ausente' }",
                "if ($found.Extent.Text -match '-Recurse') { throw 'nao pode usar -Recurse' }",
                "Invoke-Expression $found.Extent.Text",
                "foreach ($name in 'Get-FullPath', 'Test-InsideRoot', 'Get-TrayShortcutFile') {",
                "    $rule = $ast.Find({ param($node) "
                "($node -is [System.Management.Automation.Language.FunctionDefinitionAst]) "
                "-and ($node.Name -eq $name) }, $true)",
                "    Invoke-Expression $rule.Extent.Text",
                "}",
                "$base = $env:UNIOVER_TEST_BASE",
                "$startupAppName = 'uniover'",
                *(
                    [
                        "function Test-OwnFolder { $true }",
                        "function Set-InstalledNames {}",
                        "function Stop-Agent {}",
                        "function Get-ScheduledTask { param($TaskName) [pscustomobject]"
                        "@{ TaskName = $TaskName; Description = 'uniover' } }",
                        "foreach ($name in 'Get-OwnTask', 'Get-InstalledTasks') {",
                        "    $search = $ast.Find({ param($node) "
                        "($node -is [System.Management.Automation.Language.FunctionDefinitionAst]) "
                        "-and ($node.Name -eq $name) }, $true)",
                        "    Invoke-Expression $search.Extent.Text",
                        "}",
                        "$anchor = $base",
                        "function Unregister-ScheduledTask { param($TaskName) $TaskName }",
                        "$taskName = 'uniover'; $previousTaskName = 'UniOver agente'",
                        "function Remove-SystemParts { @{ Lines = @(); Services = @() } }",
                        "function Get-AdapterRestore {}",
                        "function Restore-PowerSettings {}",
                        "$launcher = Join-Path $base 'launcher.ps1'",
                        "$launcherVbs = Join-Path $base 'launcher.vbs'",
                        "$program = Join-Path $base 'uniover.exe'",
                        "$fallback = Join-Path $base 'run-agent.fallback.ps1'",
                        "$Uninstall = $true",
                        "$block = $ast.Find({ param($node) "
                        "($node -is [System.Management.Automation.Language.IfStatementAst]) "
                        "-and ($node.Clauses[0].Item1.Extent.Text -eq '$Uninstall') }, $false)",
                        "Invoke-Expression $block.Extent.Text",
                    ]
                    if uninstall
                    else ["Cleanup-OldStartupShortcuts"]
                ),
            ]
        ),
        encoding="ascii",
    )

    result = subprocess.run(  # noqa: S603 - PowerShell do sistema em pasta temporaria isolada
        [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
        env=os.environ
        | {
            "APPDATA": str(tmp_path / "appdata"),
            "UNIOVER_TEST_INSTALLER": str(INSTALLER),
            "UNIOVER_TEST_BASE": str(tmp_path / "UniOver"),
            "UNIOVER_TEST_LINKS": str(spec),
        },
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
        creationflags=NO_WINDOW,
    )
    assert result.returncode == 0, result.stderr or result.stdout
    if uninstall:
        # A tarefa sai com o nome de hoje e com os antigos; as letras não mudam o nome.
        gone = {line.lower() for line in result.stdout.splitlines()}
        assert {"uniover", "uniover agente", "uniover agent", "uniover-spare"} <= gone
    return programs


def _tray_argument(*parts: str | Path) -> str:
    return f'"{Path(*parts)}"'


@pytest.mark.skipif(not Path(POWERSHELL).is_file(), reason="precisa do Windows")
def test_uninstall_removes_only_owned_tray_shortcuts(tmp_path: Path) -> None:
    owned = (WSCRIPT, _tray_argument(tmp_path / "UniOver", "app", "tools", "tray-open.vbs"))
    outside = (WSCRIPT, _tray_argument(tmp_path / "Other", "app", "tools", "tray-open.vbs"))
    notepad = str(Path(os.environ["SystemRoot"]) / "System32" / "notepad.exe")
    removed = [
        "Startup/UniOver.lnk",
        "UniOver Agente.lnk",
        "UniOver Agent.lnk",
        "Startup/Saved Label.lnk",
    ]
    preserved = {
        "UniOver.lnk": (notepad, owned[1]),
        "Startup/UniOver Agente.lnk": outside,
        "Saved Label.lnk": outside,
    }

    programs = _run_cleanup(
        tmp_path,
        dict.fromkeys(removed, owned)
        | {removed[0]: (str(tmp_path / "UniOver/app/tools/uniover.exe"), "--tray")}
        | preserved,
        label="Saved Label",
        uninstall=True,
    )

    assert [name for name in removed if (programs / name).exists()] == []
    assert [name for name in preserved if not (programs / name).exists()] == []


@pytest.mark.skipif(not Path(POWERSHELL).is_file(), reason="precisa do Windows")
def test_cleanup_old_startup_shortcuts_removes_only_the_old_tray_links(tmp_path: Path) -> None:
    base = tmp_path / "UniOver"
    app = (WSCRIPT, _tray_argument(base, "app", "tools", "tray-open.vbs"))
    staged = (
        WSCRIPT,
        _tray_argument(base, "app.staging", STAGED_SHA, "tools", "tray-open.vbs"),
    )
    removed = [
        "UniOver Agente.lnk",
        "Startup/UniOver Agente.lnk",
        "UniOver Agent.lnk",
        "UniOver Antigo.lnk",
    ]
    preserved = ["UniOver.lnk", "Startup/UniOver.lnk", "Outro App.lnk"]
    links = {
        "UniOver Agente.lnk": app,
        "Startup/UniOver Agente.lnk": staged,
        "UniOver Agent.lnk": app,
        "UniOver Antigo.lnk": app,
    } | dict.fromkeys(preserved, app)

    programs = _run_cleanup(tmp_path, links, label="UniOver Antigo\n")

    assert [name for name in removed if (programs / name).exists()] == []
    assert [name for name in preserved if not (programs / name).exists()] == []


@pytest.mark.skipif(not Path(POWERSHELL).is_file(), reason="precisa do Windows")
@pytest.mark.parametrize(
    ("target", "script"),
    [
        pytest.param("notepad.exe", "UniOver/app/tools/tray-open.vbs", id="foreign-target"),
        pytest.param("notwscript.exe", "UniOver/app/tools/tray-open.vbs", id="lookalike-target"),
        pytest.param("wscript.exe", "Outro/app/tools/tray-open.vbs", id="outside-base"),
        pytest.param("wscript.exe", "UniOver-2/app/tools/tray-open.vbs", id="sibling-of-base"),
        pytest.param("wscript.exe", "UniOver/../Outro/tray-open.vbs", id="escapes-base"),
        pytest.param("wscript.exe", "UniOver/app/tools/other.vbs", id="other-script"),
    ],
)
def test_cleanup_old_startup_shortcuts_keeps_a_legacy_named_link_it_does_not_own(
    tmp_path: Path, target: str, script: str
) -> None:
    # Sem `Path`: o `..` do caso `escapes-base` tem de chegar ao atalho como esta escrito.
    argument = '"' + str(tmp_path) + "\\" + script.replace("/", "\\") + '"'
    link = (os.path.join(os.environ["SystemRoot"], "System32", target), argument)
    names = ["UniOver Agente.lnk", "Startup/UniOver Agente.lnk"]

    programs = _run_cleanup(tmp_path, dict.fromkeys(names, link))

    assert [name for name in names if not (programs / name).exists()] == []


@pytest.mark.skipif(not Path(POWERSHELL).is_file(), reason="precisa do Windows")
def test_cleanup_old_startup_shortcuts_keeps_a_folder_with_a_legacy_name(tmp_path: Path) -> None:
    programs = tmp_path / "appdata" / "Microsoft" / "Windows" / "Start Menu" / "Programs"
    folder = programs / "UniOver Agente.lnk"
    folder.mkdir(parents=True)

    _run_cleanup(tmp_path, {})

    assert folder.is_dir()


@pytest.mark.skipif(not Path(POWERSHELL).is_file(), reason="precisa do Windows")
def test_cleanup_old_startup_shortcuts_ignores_a_label_that_is_a_path(tmp_path: Path) -> None:
    # `Programs\..\..\fora.lnk`: um atalho nosso que so um rotulo com caminho alcancaria.
    ours = (WSCRIPT, _tray_argument(tmp_path / "UniOver", "app", "tools", "tray-open.vbs"))

    programs = _run_cleanup(tmp_path, {"../../fora.lnk": ours}, label="..\\..\\fora")

    assert (programs.parents[1] / "fora.lnk").exists()


def test_old_startup_shortcuts_are_removed_only_after_the_task_is_registered() -> None:
    installer = INSTALLER.read_text(encoding="utf-8")
    automatic = installer[
        installer.index("function Invoke-AutomaticInstall") : installer.index("# --- Modo manual")
    ]
    manual = installer[installer.index("# --- Modo manual") :]
    accepted = manual[manual.index("if ($answer -match") : manual.index("\nelse {\n    Remove-")]
    for branch in (automatic, accepted):
        assert branch.count("Cleanup-OldStartupShortcuts") == 1
        order = [
            "Register-AgentTask",
            "Cleanup-OldStartupShortcuts",
            "Start-AgentTask",
        ]
        positions = [branch.index(item) for item in order]
        assert positions == sorted(positions)
    assert manual.count("Cleanup-OldStartupShortcuts") == 1


def test_the_readme_sends_people_to_installed_apps_to_remove_uniover(tmp_path: Path) -> None:
    # O uniover.exe ignora `-Uninstall` e abre a instalacao: a dica aponta a entrada do Windows.
    supervisor = RUNNER.read_text(encoding="utf-8")
    name = re.search(r"\$ProductName = '([^']+)'", supervisor)
    assert name is not None
    installation._write_readme(tmp_path)
    installer = INSTALLER.read_text(encoding="utf-8")
    from_installer = installer.split("function Write-Readme", 1)[1].split("\n'@", 1)[0]
    for readme in (from_installer, (tmp_path / "LEIA-ME.txt").read_text(encoding="utf-8")):
        assert "-Uninstall" not in readme
        assert "Aplicativos instalados" in readme
        assert name.group(1) in readme


CSC = Path(os.environ["SystemRoot"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"


@pytest.mark.skipif(not CSC.is_file(), reason="precisa do compilador do .NET Framework")
def test_a_local_build_embeds_the_script_of_the_commit_it_declares(tmp_path: Path) -> None:
    root = Path(__file__).parents[3]
    repo = tmp_path / "repo"
    installer_dir = root / "apps" / "windows-installer"
    sources = [
        *installer_dir.glob("*.cs"),
        *(installer_dir / name for name in ("build.ps1", "uniover.ico", "uniover.manifest")),
        INSTALLER,
        UPDATE_CHANNEL,
        root / "apps" / "web" / "public" / "icons" / "icon-192.png",
        root / "VERSION",
        root / ".gitattributes",
    ]
    for source in sources:
        copy = repo / source.resolve().relative_to(root.resolve())
        copy.parent.mkdir(parents=True, exist_ok=True)
        copy.write_bytes(source.read_bytes())

    def run(*command: str) -> None:
        done = subprocess.run(  # noqa: S603 - git e PowerShell em repositorio temporario
            command,
            cwd=repo,
            capture_output=True,
            text=True,
            errors="replace",
            check=False,
            timeout=180,
            # O Windows PowerShell nao carrega os modulos de um PSModulePath herdado do pwsh.
            env={k: v for k, v in os.environ.items() if k.upper() != "PSMODULEPATH"},
            creationflags=NO_WINDOW,
        )
        assert done.returncode == 0, done.stderr or done.stdout

    run("git", "init", "-q")
    run("git", "add", "-A")
    identity = ("-c", "user.name=test", "-c", "user.email=test@example.invalid")
    run("git", *identity, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "test: seed")
    edited = repo / "apps" / "agent" / "tools" / "install-windows.ps1"
    edited.write_bytes(edited.read_bytes() + b"# uncommitted change\r\n")
    run(
        POWERSHELL,
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "& .\\apps\\windows-installer\\build.ps1",
    )
    # Le os recursos sem executar o programa: o que vai embutido e o que esta no pacote.
    run(
        POWERSHELL,
        "-NoProfile",
        "-Command",
        "$ErrorActionPreference='Stop';"
        "Add-Type -AssemblyName System.IO.Compression.FileSystem;"
        "$out=Join-Path $PWD 'apps\\windows-installer\\out';"
        "$exe=[Reflection.Assembly]::Load([IO.File]::ReadAllBytes((Join-Path $out 'uniover.exe')));"
        "$memory=New-Object IO.MemoryStream;"
        "$exe.GetManifestResourceStream('install-windows.ps1').CopyTo($memory);"
        "[IO.File]::WriteAllBytes((Join-Path $PWD 'embedded.ps1'),$memory.ToArray())",
    )
    archive = repo / "apps" / "windows-installer" / "out" / "build" / "agent.zip"
    with zipfile.ZipFile(archive) as package:
        (entry,) = (n for n in package.namelist() if n.endswith("/tools/install-windows.ps1"))
        assert (repo / "embedded.ps1").read_bytes() == package.read(entry)
