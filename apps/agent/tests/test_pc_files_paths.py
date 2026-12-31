"""Names and roots of the PC file store: pure rules, no disk."""

import pytest

from uniover_agent.core.pc.files.paths import (
    FileRefusedError,
    Places,
    check_path,
    numbered_name,
    root_refused,
)

ROOT = r"C:\Users\me\Documents"
PLACES = Places(
    profiles=r"C:\Users",
    profile=r"C:\Users\me",
    forbidden=(
        r"C:\Windows",
        r"C:\Program Files",
        r"C:\ProgramData",
        r"C:\Users\me\AppData\Local",
        r"D:\Apps\Agent",
    ),
)


@pytest.mark.parametrize(
    "path",
    [
        [],
        ["notes.txt"],
        ["Projetos", "Orçamento 2026 (final).xlsx"],
        [".gitignore"],
        ["a..b"],
        [" leading"],
        ["console.txt"],
        ["COM10"],
        ["nulo"],
        ["\U0001f600.png"],
        ["x" * 200],
    ],
)
def test_an_ordinary_path_is_accepted(path: list[str]) -> None:
    check_path(ROOT, path)


@pytest.mark.parametrize(
    "name",
    [
        "",
        ".",
        "..",
        "../x",
        "..\\x",
        "a/b",
        "a\\b",
        "C:",
        "C:\\x",
        "a.txt:stream",
        "a.txt::$DATA",
        "a*",
        "a?",
        'a"b',
        "a<b",
        "a>b",
        "a|b",
        "a\x00b",
        "a\nb",
        "a\x1fb",
        "a\x7fb",
        "a\x85b",
        "a.",
        "a ",
        "...",
        " ",
        "\ud800",
        "cafe\u0301",
    ],
)
def test_a_name_windows_reads_differently_is_refused(name: str) -> None:
    for path in ([name], ["folder", name], [name, "file.txt"]):
        with pytest.raises(FileRefusedError) as refused:
            check_path(ROOT, path)
        assert refused.value.reason == "name"


@pytest.mark.parametrize("extension", ["", ".txt", ".tar.gz", " .txt"])
@pytest.mark.parametrize(
    "device",
    ["CON", "prn", "Aux", "NUL", "COM1", "com9", "LPT1", "lpt9", "COM\u00b9", "CONIN$", "conout$"],
)
def test_a_device_name_is_refused_with_or_without_an_extension(device: str, extension: str) -> None:
    with pytest.raises(FileRefusedError, match="name"):
        check_path(ROOT, [device + extension])


@pytest.mark.parametrize(
    "name",
    [
        "com0.txt",
        "LPT0.log",
        "COM\u00b2.txt",
        "com\u00b3.tar.gz",
        "LPT\u00b2.txt",
        "lpt\u00b3",
        "CON  .txt",
        "aux..txt",
    ],
)
def test_a_reserved_name_is_refused_in_any_segment(name: str) -> None:
    for path in ([name], [name, "file.txt"], ["folder", name]):
        with pytest.raises(FileRefusedError) as refused:
            check_path(ROOT, path)
        assert refused.value.reason == "name"


@pytest.mark.parametrize(
    "name",
    [
        "COM",
        "LPT.txt",
        "COM10.txt",
        "lpt10.tar.gz",
        "COM\u2074.txt",
        "CONIN.txt",
        "conout$x.txt",
        "NUL_.txt",
        "CON-1.txt",
        "_aux.txt",
        "file.nul",
        "backup.CON.txt",
    ],
)
def test_a_name_close_to_a_reserved_one_is_accepted(name: str) -> None:
    for path in ([name], [name, "file.txt"], ["folder", name]):
        check_path(ROOT, path)


@pytest.mark.parametrize("name", [".uniover-partes", ".UniOver-Partes"])
def test_the_folder_of_unfinished_files_is_not_addressable(name: str) -> None:
    with pytest.raises(FileRefusedError, match="place"):
        check_path(ROOT, [name, "x.part"])


def test_a_name_has_at_most_255_utf16_units() -> None:
    check_path("C:\\r", ["x" * 255], max_path=1000)
    check_path("C:\\r", ["\U0001f600" * 127], max_path=1000)
    for name in ("x" * 256, "\U0001f600" * 128):
        with pytest.raises(FileRefusedError, match="name"):
            check_path("C:\\r", [name], max_path=1000)


def test_the_whole_path_has_at_most_240_utf16_units() -> None:
    root = "C:\\r"
    check_path(root, ["x" * 100, "y" * 134])  # 4 + 1 + 100 + 1 + 134 = 240
    for path in (["x" * 100, "y" * 135], ["x" * 100, "\U0001f600" * 68]):
        with pytest.raises(FileRefusedError, match="too_long"):
            check_path(root, path)


def test_a_refusal_never_carries_the_name() -> None:
    with pytest.raises(FileRefusedError) as refused:
        check_path(ROOT, ["secret?.txt"])
    assert "secret" not in str(refused.value)


@pytest.mark.parametrize(
    "root", [ROOT, r"C:\Users\me\Downloads\uniover", r"D:\Files", r"c:\users\ME\music", r"D:\Apps2"]
)
def test_a_folder_of_the_user_can_be_a_root(root: str) -> None:
    assert not root_refused(root, PLACES)


@pytest.mark.parametrize(
    "root",
    [
        "C:\\",
        "C:",
        "D:\\",
        "",
        "Documents",
        r"C:Documents",
        r"\Users\me\Documents",
        r"C:\Users\me\..\other",
        r"\\server\share\folder",
        r"\\?\UNC\server\share\folder",
        r"\\?\C:\Users\me\Documents",
        r"\\.\C:\Users\me\Documents",
        r"\\?\Volume{00000000-0000-0000-0000-000000000000}\x",
        r"C:\Windows",
        r"c:\WINDOWS\Temp",
        r"C:\Program Files\App",
        r"C:\ProgramData\x",
        r"C:\Users",
        r"C:\Users\me",
        r"C:\Users\me\AppData",
        r"C:\Users\me\appdata\Roaming\x",
        r"C:\Users\other\Documents",
        r"C:\Users\Public\Documents",
        r"D:\Apps\Agent\data",
        r"D:\Apps",
    ],
)
def test_a_protected_place_can_never_be_a_root(root: str) -> None:
    assert root_refused(root, PLACES)


@pytest.mark.parametrize(
    "places",
    [
        Places(profiles="", profile=r"C:\Users\me", forbidden=()),
        Places(profiles=r"C:\Users", profile="", forbidden=()),
        Places(profiles=r"C:\Users", profile=r"C:\Users\me", forbidden=("",)),
    ],
)
def test_no_root_is_accepted_when_a_protected_place_is_unknown(places: Places) -> None:
    assert root_refused(ROOT, places)


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("nome.txt", "nome (2).txt"),
        ("nome", "nome (2)"),
        (".gitignore", ".gitignore (2)"),
        ("a.tar.gz", "a.tar (2).gz"),
    ],
)
def test_a_repeated_name_gets_its_number_before_the_extension(name: str, expected: str) -> None:
    assert numbered_name(name, 1) == name
    assert numbered_name(name, 2) == expected
