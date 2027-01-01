# ruff: noqa: E501 - scripts de PowerShell em texto
"""Installer package: the zip comment, the texts the person reads and the install steps."""

import re
import zipfile
from pathlib import Path

from .support_install_script import INSTALLER, pytestmark, result, run, short

__all__ = ["pytestmark", "short"]

SHA = "c" * 40


def _zip(path: Path, comment: bytes | None) -> None:
    with zipfile.ZipFile(path, "w") as bundle:
        if comment is not None:
            bundle.comment = comment
        bundle.writestr("uniover/a.txt", "x" * 100)


READ_COMMENT = """
$bytes = [byte[]]@()
if (Test-Path -LiteralPath $env:UNIOVER_TEST_PATH) {
    $bytes = [System.IO.File]::ReadAllBytes($env:UNIOVER_TEST_PATH)
}
$value = Get-ZipComment $bytes
if ($null -eq $value) { Out-Result 'NULO' } else { Out-Result ('[' + $value + ']') }
"""


def test_the_zip_comment_is_read_from_the_end_of_the_file(short: Path) -> None:
    package = short / "pacote.zip"
    _zip(package, SHA.encode("ascii"))
    done, out = run(short, READ_COMMENT, path=str(package))
    assert done.returncode == 0, done.stderr
    assert result(out) == f"[{SHA}]"


def test_a_zip_without_a_comment_gives_an_empty_one(short: Path) -> None:
    package = short / "pacote.zip"
    _zip(package, None)
    done, out = run(short, READ_COMMENT, path=str(package))
    assert done.returncode == 0, done.stderr
    assert result(out) == "[]"


def test_a_truncated_or_non_zip_file_has_no_comment_at_all(short: Path) -> None:
    package = short / "pacote.zip"
    _zip(package, SHA.encode("ascii"))
    cut = short / "cortado.zip"
    cut.write_bytes(package.read_bytes()[:-30])
    done, out = run(short, READ_COMMENT, path=str(cut))
    assert done.returncode == 0, done.stderr
    assert result(out) == "NULO"
    other = short / "texto.zip"
    other.write_text("isto nao e um zip", encoding="utf-8")
    done, out = run(short, READ_COMMENT, path=str(other))
    assert result(out) == "NULO"
    done, out = run(short, READ_COMMENT, path=str(short / "nao-existe.zip"))
    assert result(out) == "NULO"


# --- O que a pessoa lê ---------------------------------------------------------------------------------------------

JARGON = re.compile(
    r"\b(uv|winget|python|venv|agente|qr|sha|commit)\b|tarefa agendada", re.IGNORECASE
)
LITERAL = re.compile(r"'((?:[^']|'')*)'|\"([^\"]*)\"")


def _visible_strings() -> list[str]:
    """Os textos de tela e de erro do instalador (a parte comum e o modo automático), não os do terminal manual."""
    text = INSTALLER.read_text(encoding="utf-8").replace("\r\n", "\n")
    text = text[: text.index("# --- Modo manual")]
    found: list[str] = []
    lines = text.splitlines()
    inside_summary = False
    for line in lines:
        stripped = line.strip()
        if stripped.startswith("#"):
            continue
        if "$summary = @(" in stripped:
            inside_summary = True
        elif inside_summary and stripped == ")":
            inside_summary = False
        speaks = (
            stripped.startswith(("Write-Page", "Write-Host", "throw ")) or "{ throw" in stripped
        )
        speaks = speaks or "Write-Page (" in stripped
        if speaks or inside_summary:
            found.extend(first or second for first, second in LITERAL.findall(line))
    return found


def test_the_texts_the_person_reads_have_no_jargon() -> None:
    strings = _visible_strings()
    assert len(strings) > 15, "o filtro deixou de achar os textos do instalador"
    offenders = [text for text in strings if JARGON.search(text)]
    assert offenders == []


def test_the_zip_comment_is_checked_before_anything_is_extracted() -> None:
    text = INSTALLER.read_text(encoding="utf-8")
    fetch = text[text.index("function Get-AgentSource") :]
    assert fetch.index("Get-ZipComment $zip") < fetch.index("ExtractToFile")


def test_the_install_uses_locked_dependencies_and_checks_the_version_before_going_on() -> None:
    text = INSTALLER.read_text(encoding="utf-8")
    assert "sync --frozen --project $source" in text
    # Bytecode compilado no preparo: a primeira partida não compila as dependências.
    assert "$env:UV_COMPILE_BYTECODE = '1'" in text
    assert "uniover_agent.selfcheck" in text
    automatic = text[
        text.index("function Invoke-AutomaticInstall") : text.index("# --- Modo manual")
    ]
    assert automatic.index("Invoke-Prepare $uv") < automatic.index("Invoke-SelfCheck $uv")
    assert automatic.index("Initialize-InstallFolder") < automatic.index("Open-Page")
