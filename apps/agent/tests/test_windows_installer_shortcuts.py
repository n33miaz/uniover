"""Limpeza dos atalhos de inicialização antigos pelo instalador Windows."""

import json
import os
import subprocess
from pathlib import Path

import pytest

from uniover_agent.adapters.process import NO_WINDOW

from .test_windows_installer import INSTALLER, POWERSHELL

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
