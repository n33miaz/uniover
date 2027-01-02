# ruff: noqa: E501 - scripts de PowerShell em texto
"""Install folder: which folder is accepted, how it is chosen and how an existing install is found."""

import os
from pathlib import Path

from .support_install_folders import FOLDER_CASES
from .support_install_script import CHECK, pytestmark, result, run, short

__all__ = ["pytestmark", "short"]


def test_a_short_local_folder_is_accepted_and_created(short: Path) -> None:
    target = short / "UniOver"
    done, out = run(short, CHECK, path=str(target))
    assert done.returncode == 0, done.stderr
    assert result(out) == "OK"
    assert target.is_dir()
    assert not (target / ".escrita").exists()


def test_the_installer_accepts_only_the_listed_folders(short: Path) -> None:
    paths = [
        case.path(profile=short / "p", local=short / "l", other=short / "d")
        for case in FOLDER_CASES
    ]
    body = """
$answers = foreach ($path in $env:UNIOVER_TEST_PATH.Split('|')) {
    try { [void](Resolve-InstallFolder $path); 'True' } catch { 'False' }
}
Out-Result ($answers -join '|')
"""
    done, out = run(short, body, anchor=short / "l" / "UniOver", path="|".join(paths))
    assert done.returncode == 0, done.stderr
    answers = dict(zip([c.name for c in FOLDER_CASES], result(out).split("|"), strict=True))
    assert answers == {case.name: str(case.installs) for case in FOLDER_CASES}


def test_a_network_folder_is_refused_with_a_plain_sentence(short: Path) -> None:
    done, out = run(short, CHECK, path=r"\\servidor\pasta\UniOver")
    assert done.returncode == 0, done.stderr
    assert "disco do proprio computador" in result(out)


def test_a_folder_inside_program_files_is_refused(short: Path) -> None:
    done, out = run(short, CHECK, path=os.path.join(os.environ["ProgramFiles"], "UniOver"))
    assert done.returncode == 0, done.stderr
    assert "protege" in result(out)


def test_a_path_longer_than_eighty_characters_is_refused(short: Path) -> None:
    long_path = short / ("x" * 70) / "UniOver"
    assert len(str(long_path)) > 80
    done, out = run(short, CHECK, path=str(long_path))
    assert done.returncode == 0, done.stderr
    assert "longo demais" in result(out)
    assert not long_path.exists()


def test_a_folder_that_cannot_be_written_is_refused(short: Path) -> None:
    blocker = short / "UniOver"
    blocker.write_text("sou um arquivo, nao uma pasta", encoding="utf-8")
    done, out = run(short, CHECK, path=str(blocker))
    assert done.returncode == 0, done.stderr
    assert "gravar" in result(out)


def test_the_chosen_folder_always_gets_its_own_uniover_subfolder(short: Path) -> None:
    body = """
$one = Resolve-InstallFolder $env:UNIOVER_TEST_PATH
$two = Resolve-InstallFolder ($env:UNIOVER_TEST_PATH + '\\UniOver')
$three = Resolve-InstallFolder ('"' + $env:UNIOVER_TEST_PATH + '"')
Out-Result ($one + '|' + $two + '|' + $three)
"""
    chosen = short / "Programas"
    done, out = run(short, body, path=str(chosen))
    assert done.returncode == 0, done.stderr
    expected = str(chosen / "UniOver")
    assert result(out) == f"{expected}|{expected}|{expected}"


def test_choosing_the_fixed_folder_itself_is_the_default_and_needs_no_checks(short: Path) -> None:
    anchor = short / "UniOver"
    body = "Out-Result (Resolve-InstallFolder $anchor)"
    done, out = run(short, body, anchor=anchor)
    assert done.returncode == 0, done.stderr
    assert result(out) == str(anchor)


def test_a_first_install_with_a_folder_writes_the_utf8_pointer_and_moves_everything_there(
    short: Path,
) -> None:
    anchor = short / "fixa" / "UniOver"
    anchor.parent.mkdir()
    chosen = short / "Pasta Ação"
    body = "Initialize-InstallFolder; Out-Result ($base + '|' + $script:dialogs)"
    done, out = run(short, body, anchor=anchor, install_dir=str(chosen))
    assert done.returncode == 0, done.stderr
    final = chosen / "UniOver"
    assert result(out) == f"{final}|0"  # com a pasta dada, a janela nem abre
    raw = (anchor / "location.txt").read_bytes()
    assert raw == str(final).encode("utf-8")  # UTF-8 sem BOM, o caminho com acento intacto
    assert final.is_dir()


def test_the_default_folder_is_not_protected_again(short: Path) -> None:
    anchor = short / "UniOver"
    anchor.mkdir()
    body = """
function Protect-InstallFolder { throw 'chamada' }
Initialize-InstallFolder; Out-Result $base
"""
    done, out = run(short, body, anchor=anchor, existing=anchor)
    assert done.returncode == 0, done.stderr
    assert result(out) == str(anchor)


def test_choosing_the_same_path_as_the_fixed_folder_writes_no_pointer(short: Path) -> None:
    anchor = short / "UniOver"
    body = "Initialize-InstallFolder; Out-Result $base"
    done, out = run(short, body, anchor=anchor, install_dir=str(anchor))
    assert done.returncode == 0, done.stderr
    assert result(out) == str(anchor)
    assert not (anchor / "location.txt").exists()


def test_a_reinstall_keeps_the_existing_folder_and_writes_no_pointer(short: Path) -> None:
    anchor = short / "UniOver"
    existing = short / "Antiga" / "UniOver"
    existing.mkdir(parents=True)
    body = "Set-Layout $existingBase; Initialize-InstallFolder; Out-Result ($base + '|' + $script:dialogs)"
    done, out = run(short, body, anchor=anchor, install_dir=str(short / "Nova"), existing=existing)
    assert done.returncode == 0, done.stderr
    assert result(out) == f"{existing}|0"
    assert not (anchor / "location.txt").exists()
    assert not (short / "Nova").exists()
    log = (existing / "logs" / "instalacao.log").read_text(encoding="utf-8")
    assert "foi mantida" in log


def test_without_a_folder_the_automatic_install_uses_the_default_without_asking(
    short: Path,
) -> None:
    anchor = short / "UniOver"
    body = "Initialize-InstallFolder; Out-Result ($base + '|' + $script:dialogs)"
    done, out = run(short, body, anchor=anchor, automatic=True)
    assert done.returncode == 0, done.stderr
    assert result(out) == f"{anchor}|0"
    assert not (anchor / "location.txt").exists()


def test_the_manual_install_never_asks_and_uses_the_default_without_a_folder(short: Path) -> None:
    anchor = short / "UniOver"
    body = "Initialize-InstallFolder; Out-Result ($base + '|' + $script:dialogs)"
    done, out = run(short, body, anchor=anchor, automatic=False)
    assert done.returncode == 0, done.stderr
    assert result(out) == f"{anchor}|0"


def test_a_refused_folder_stops_the_install_before_any_pointer_is_written(short: Path) -> None:
    anchor = short / "UniOver"
    body = """
try { Initialize-InstallFolder; Out-Result 'seguiu' } catch { Out-Result $_.Exception.Message }
"""
    done, out = run(short, body, anchor=anchor, install_dir=os.environ["ProgramFiles"])
    assert done.returncode == 0, done.stderr
    assert "protege" in result(out)
    assert not (anchor / "location.txt").exists()


def test_an_existing_install_is_found_by_the_pointer_or_by_the_old_layouts(short: Path) -> None:
    anchor = short / "UniOver"
    anchor.mkdir()
    chosen = short / "Escolhida"
    chosen.mkdir()
    body = "Out-Result ([string](Get-ExistingBase))"

    # Primeira instalação: nada na pasta fixa.
    done, out = run(short, body, anchor=anchor)
    assert done.returncode == 0, done.stderr
    assert result(out) == ""

    # Ponteiro para uma pasta que existe.
    (anchor / "location.txt").write_text(str(chosen), encoding="utf-8")
    done, out = run(short, body, anchor=anchor)
    assert result(out) == str(chosen)

    # Ponteiro que aponta para o nada vale como ausente.
    (anchor / "location.txt").write_text(str(short / "sumiu"), encoding="utf-8")
    done, out = run(short, body, anchor=anchor)
    assert result(out) == ""

    # Instalação já feita na pasta fixa (com ou sem o layout antigo `agent-src`).
    (anchor / "app").mkdir()
    done, out = run(short, body, anchor=anchor)
    assert result(out) == str(anchor)
    (anchor / "app").rmdir()
    (anchor / "agent-src").mkdir()
    done, out = run(short, body, anchor=anchor)
    assert result(out) == str(anchor)
