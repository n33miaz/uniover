"""Só o que foi pedido roda elevado: os arquivos do agente e o `uv` publicado."""

import sys
import zipfile

import pytest

from tests.support_presence_script import (
    HARNESS,
    OLD_BINARY,
    PUBLISHED_UV,
    Layout,
    assert_previous_is_back,
    layout_fixture,  # noqa: F401
    run_harness,
    write,
)
from uniover_agent.adapters.elevated_inputs import EXIT_CHANGED

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell só no Windows")

CODE = "source/src/uniover_agent"


@pytest.mark.parametrize(
    "name",
    [
        f"{CODE}/main.py",
        f"{CODE}/extra.py",
        "source/uv.lock",
        "source/pyproject.toml",
    ],
)
def test_a_file_that_changed_during_the_request_is_never_used(layout: Layout, name: str) -> None:
    run = run_harness(layout, HARNESS, change=lambda: write(layout.root / name, "outro"))
    assert run.result == "failed: os arquivos do agente mudaram durante o pedido"
    assert run.code == EXIT_CHANGED
    assert not [call for call in run.calls if call.startswith("run:")]
    assert_previous_is_back(layout)
    assert run.calls[-2:] == [f"set-binary:{OLD_BINARY}", "start-previous"]


def test_a_change_that_cannot_be_undone_is_not_told_as_nothing_changed(layout: Layout) -> None:
    harness = HARNESS.replace("$Calls.Add('start-previous')", "throw 'nao subiu'")
    assert harness != HARNESS
    run = run_harness(
        layout, harness, change=lambda: write(layout.root / "source/uv.lock", "outro")
    )
    assert run.result.startswith("failed: ")
    assert run.code == 0  # o script termina com 1, a falha comum


def test_bytecode_of_the_source_is_not_installed(layout: Layout) -> None:
    write(layout.root / CODE / "core" / "a.py", "a")
    cache = layout.root / CODE / "core" / "__pycache__" / "a.cpython-314.pyc"
    run = run_harness(layout, HARNESS, change=lambda: write(cache, "bytecode"))
    assert run.result == "ok"
    code = layout.program / "app" / "uniover_agent"
    files = {path.relative_to(code).as_posix() for path in code.rglob("*") if path.is_file()}
    assert files == {"main.py", "core/a.py"}


@pytest.mark.parametrize("digest", ["", "abc", "A" * 64])
def test_an_install_without_a_well_formed_digest_changes_nothing(
    layout: Layout, digest: str
) -> None:
    run = run_harness(layout, HARNESS, extra={"UNIOVER_TEST_DIGEST": digest})
    assert run.result == "failed: InputsDigest ausente ou fora do formato"
    assert run.calls == []
    assert_previous_is_back(layout)


def test_the_elevated_step_runs_a_copy_of_uv_from_an_admin_only_folder(layout: Layout) -> None:
    # Windows procura DLLs primeiro na pasta do programa: o `uv` elevado nunca roda da pasta de
    # onde veio (outro usuário poderia pôr uma DLL ao lado), só de uma cópia sob o programa.
    run = run_harness(layout, HARNESS)
    assert run.result == "ok"
    copy = layout.program / "uv" / "uv.exe"
    uv_runs = [call for call in run.calls if call.startswith("exe:uv ")]
    assert len(uv_runs) == 4
    assert all(call.endswith(f"={copy}|True") for call in uv_runs)
    acl = f"acl:{copy.parent}|S-1-5-32-544=FullControl;S-1-5-18=FullControl"
    assert run.calls.index(acl) < run.calls.index(uv_runs[0])
    assert not copy.parent.exists()


def publish(lay: Layout, content: str) -> None:
    with zipfile.ZipFile(lay.root / "published.zip", "w") as bundle:
        bundle.writestr("uv.exe", content)


def test_only_the_published_uv_runs_elevated(layout: Layout) -> None:
    # O resumo de quem pede foi feito com este mesmo arquivo: não é ele que diz se o `uv` serve.
    publish(layout, PUBLISHED_UV)
    run = run_harness(layout, HARNESS, uv="outro")
    assert run.result == "ok"
    ran = [call for call in run.calls if call.startswith("bytes:")]
    assert ran == [f"bytes:{PUBLISHED_UV}"] * 4
    (address,) = [call for call in run.calls if call.startswith("download:")]
    assert address.startswith("download:https://github.com/astral-sh/uv/releases/download/")


def test_a_download_that_is_not_the_published_uv_never_runs(layout: Layout) -> None:
    publish(layout, "terceiro")
    run = run_harness(layout, HARNESS, uv="outro")
    assert run.result.startswith("failed: o uv baixado nao e o publicado")
    assert not [call for call in run.calls if call.startswith("run:")]
    assert_previous_is_back(layout)


def test_the_published_uv_of_this_pc_is_not_downloaded_again(layout: Layout) -> None:
    run = run_harness(layout, HARNESS)
    assert run.result == "ok"
    assert not [call for call in run.calls if call.startswith("download:")]
