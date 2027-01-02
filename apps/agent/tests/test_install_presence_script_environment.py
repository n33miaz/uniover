"""O ambiente que o `uv` e o Python da instalação recebem."""

import sys

import pytest

from tests.support_presence_script import (
    HARNESS,
    Layout,
    Run,
    layout_fixture,  # noqa: F401
    run_harness,
    write,
)

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell só no Windows")

# Anota o ambiente que cada chamada do `uv` e do Python recebe e o do processo antes e depois.
ENVIRONMENT_HARNESS = HARNESS.replace(
    '    $Calls.Add("run:$What")\n',
    """    $Calls.Add("run:$What")
    $Calls.Add("temp:$What=$env:TEMP|$env:TMP|" + (Test-Path -LiteralPath $env:TEMP))
    $Calls.Add("active:$What=$env:CONDA_PREFIX|$env:CONDA_DEFAULT_ENV|$env:VIRTUAL_ENV")
""",
).replace(
    'Write-Output "CALL code:$ExitCode"\n',
    """Write-Output "CALL code:$ExitCode"
Write-Output "CALL after:$env:TEMP|$env:TMP"
""",
)
INSTALL_RUNS = [
    "uv python install",
    "uv python find",
    "uv export",
    "uv pip install",
    "site-packages",
    "compileall",
    "importa o servico",
]


def requester_temp(lay: Layout) -> dict[str, str]:
    folders = {name: lay.root / "requester" / name.lower() for name in ("TEMP", "TMP")}
    for folder in folders.values():
        folder.mkdir(parents=True)
    return {name: str(folder) for name, folder in folders.items()}


def recorded(run: Run, kind: str) -> dict[str, str]:
    calls = [call[len(kind) + 1 :] for call in run.calls if call.startswith(f"{kind}:")]
    return dict(call.split("=", 1) for call in calls)


def test_every_program_of_the_install_uses_the_temp_folder_of_the_service(layout: Layout) -> None:
    folder = layout.program / "temp"
    write(folder / "old" / "leftover.txt", "old")
    harness = ENVIRONMENT_HARNESS.replace(
        "'uv python install' {\n",
        "'uv python install' {\n"
        "            $Calls.Add('entries:' + @(Get-ChildItem -LiteralPath $env:TEMP).Count)\n",
    )
    run = run_harness(layout, harness, extra=requester_temp(layout))
    assert run.result == "ok"
    assert recorded(run, "temp") == dict.fromkeys(INSTALL_RUNS, f"{folder}|{folder}|True")
    assert "entries:0" in run.calls
    acl = f"acl:{folder}|S-1-5-32-544=FullControl;S-1-5-18=FullControl;S-1-5-32-545="
    protected = [i for i, call in enumerate(run.calls) if call.startswith(acl)]
    assert protected
    assert protected[0] < run.calls.index("run:uv python install")


@pytest.mark.parametrize(
    ("fail_at", "result"), [("", "ok"), ("pip", "failed: uv pip install falhou (codigo 2)")]
)
def test_the_temp_folder_of_the_install_does_not_outlive_it(
    layout: Layout, fail_at: str, result: str
) -> None:
    before = requester_temp(layout)
    harness = ENVIRONMENT_HARNESS.replace(
        "'uv python install' {\n",
        "'uv python install' {\n"
        "            [IO.File]::WriteAllText((Join-Path $env:TEMP 'unpacked.txt'), 'x')\n",
    )
    run = run_harness(layout, harness, fail_at=fail_at, extra=before)
    assert run.result == result
    assert f"after:{before['TEMP']}|{before['TMP']}" in run.calls
    assert not (layout.program / "temp").exists()
    # O arquivo temporário não foi parar na pasta de quem pediu.
    assert not [path for path in (layout.root / "requester").rglob("*") if path.is_file()]


def test_an_active_environment_of_the_requester_does_not_reach_uv(layout: Layout) -> None:
    active = {
        name: str(layout.root / "requester" / "env")
        for name in ("CONDA_PREFIX", "CONDA_DEFAULT_ENV", "VIRTUAL_ENV")
    }
    run = run_harness(layout, ENVIRONMENT_HARNESS, extra=active)
    assert run.result == "ok"
    assert recorded(run, "active") == dict.fromkeys(INSTALL_RUNS, "||")
