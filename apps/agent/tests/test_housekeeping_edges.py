"""Casos de borda da arrumação da pasta de instalação (`adapters/housekeeping.py`)."""

import os
import shutil
import time
from pathlib import Path

import pytest

from uniover_agent.adapters import current_pointer as pointer
from uniover_agent.adapters import housekeeping

from . import conftest
from .test_current_pointer import NEW, OLD, OLDER, link_folder, make_slot

NOW = 1_800_000_000.0
DAY = housekeeping.STALE_SECONDS


def stamp(path: Path, age: float) -> None:
    """Dá ao caminho a idade exata `age` (segundos) em relação a NOW."""
    moment = NOW - age
    os.utime(path, (moment, moment))


# ---- idade ----


def test_age_of_a_missing_path_is_zero_so_it_never_counts_as_stale(tmp_path: Path) -> None:
    assert housekeeping._age(tmp_path / "nao-existe", NOW) == 0.0


def test_age_of_a_file_modified_in_the_future_is_negative(tmp_path: Path) -> None:
    item = tmp_path / "x"
    item.write_text("x", encoding="utf-8")
    stamp(item, -100)
    assert housekeeping._age(item, NOW) == pytest.approx(-100)


# ---- raiz inexistente, vazia e estruturas fora do padrão ----


def test_tidy_creates_a_root_that_does_not_exist_yet(tmp_path: Path) -> None:
    root = tmp_path / "ainda" / "nao" / "existe"
    done = housekeeping.tidy(root, now=NOW)
    assert sorted(done) == sorted(f"pasta {name} criada" for name in housekeeping.STANDARD_FOLDERS)
    assert all((root / name).is_dir() for name in housekeeping.STANDARD_FOLDERS)


def test_tidy_skips_a_standard_folder_name_taken_by_a_file(tmp_path: Path) -> None:
    (tmp_path / "logs").write_text("sou um arquivo", encoding="utf-8")
    done = housekeeping.tidy(tmp_path, now=NOW)
    assert "pasta logs criada" not in done
    assert (tmp_path / "logs").read_text(encoding="utf-8") == "sou um arquivo"
    assert "pasta runtime criada" in done


def test_tidy_with_runtime_as_a_file_does_not_crash_nor_touch_it(tmp_path: Path) -> None:
    (tmp_path / "runtime").write_text("arquivo", encoding="utf-8")
    stamp(tmp_path / "runtime", 10 * DAY)
    done = housekeeping.tidy(tmp_path, now=NOW)
    assert "pasta runtime criada" not in done
    assert (tmp_path / "runtime").read_text(encoding="utf-8") == "arquivo"


# ---- valores limite de idade ----


def test_tidy_now_zero_is_honoured_and_nothing_looks_old(tmp_path: Path) -> None:
    housekeeping.tidy(tmp_path, now=NOW)
    leftover = tmp_path / "app.new"
    leftover.mkdir()
    stamp(leftover, 30 * 3600)
    # `now=0.0` é falso, mas não é None: a idade passa a ser negativa e nada é resto.
    assert housekeeping.tidy(tmp_path, now=0.0) == []
    assert leftover.exists()


@pytest.mark.parametrize(
    ("age", "removed"),
    [(DAY - 1, False), (DAY, False), (DAY + 1, True)],
)
def test_stale_root_leftovers_use_a_strict_one_day_limit(
    tmp_path: Path, age: float, removed: bool
) -> None:
    housekeeping.tidy(tmp_path, now=NOW)
    leftover = tmp_path / "app.new"
    leftover.mkdir()
    stamp(leftover, age)
    housekeeping.tidy(tmp_path, now=NOW)
    assert leftover.exists() is (not removed)


@pytest.mark.parametrize(
    ("age", "removed"),
    [(DAY, False), (DAY + 1, True)],
)
def test_stale_tmp_files_in_runtime_use_a_strict_one_day_limit(
    tmp_path: Path, age: float, removed: bool
) -> None:
    housekeeping.tidy(tmp_path, now=NOW)
    temp = tmp_path / "runtime" / "estado.json.tmp"
    temp.write_text("x", encoding="utf-8")
    stamp(temp, age)
    done = housekeeping.tidy(tmp_path, now=NOW)
    assert temp.exists() is (not removed)
    assert ("arquivo temporário velho" in done) is removed


def test_a_file_dated_in_the_future_is_not_a_leftover(tmp_path: Path) -> None:
    housekeeping.tidy(tmp_path, now=NOW)
    leftover = tmp_path / "uniover-update-x"
    leftover.write_text("x", encoding="utf-8")
    stamp(leftover, -10 * DAY)
    assert housekeeping.tidy(tmp_path, now=NOW) == []
    assert leftover.exists()


# ---- nomes de borda ----


def test_the_update_prefix_alone_counts_and_a_file_leftover_is_unlinked(tmp_path: Path) -> None:
    housekeeping.tidy(tmp_path, now=NOW)
    bare = tmp_path / "uniover-update-"
    bare.write_text("x", encoding="utf-8")
    stamp(bare, 2 * DAY)
    done = housekeeping.tidy(tmp_path, now=NOW)
    assert not bare.exists()
    assert done == ["resto de uma atualização que não terminou"]


@pytest.mark.parametrize(
    "name",
    ["app.new.venv2", "app.news", "App.New", "xuniover-update-1", "uniover-updat", "app.new.bak"],
)
def test_names_that_only_resemble_the_leftovers_are_kept(tmp_path: Path, name: str) -> None:
    housekeeping.tidy(tmp_path, now=NOW)
    item = tmp_path / name
    item.mkdir()
    stamp(item, 30 * DAY)
    housekeeping.tidy(tmp_path, now=NOW)
    assert item.exists()


@pytest.mark.parametrize("name", ["tmp", ".tmp", "estado.tmp.json", "a.TMP", "a.tmp2"])
def test_only_the_exact_tmp_suffix_in_runtime_is_a_leftover(tmp_path: Path, name: str) -> None:
    housekeeping.tidy(tmp_path, now=NOW)
    item = tmp_path / "runtime" / name
    item.write_text("x", encoding="utf-8")
    stamp(item, 30 * DAY)
    housekeeping.tidy(tmp_path, now=NOW)
    # No Windows o sufixo não diferencia maiúsculas no sistema de arquivos, mas `suffix` sim.
    assert item.exists()


def test_a_tmp_folder_in_runtime_is_removed_with_its_content_when_old(tmp_path: Path) -> None:
    housekeeping.tidy(tmp_path, now=NOW)
    folder = tmp_path / "runtime" / "baixando.tmp"
    folder.mkdir()
    (folder / "parte.bin").write_bytes(b"")
    stamp(folder, 2 * DAY)
    done = housekeeping.tidy(tmp_path, now=NOW)
    assert not folder.exists()
    assert done == ["arquivo temporário velho"]


def test_a_stale_tmp_outside_runtime_is_not_a_leftover(tmp_path: Path) -> None:
    housekeeping.tidy(tmp_path, now=NOW)
    item = tmp_path / "logs" / "agent.log.tmp"
    item.write_text("x", encoding="utf-8")
    stamp(item, 30 * DAY)
    housekeeping.tidy(tmp_path, now=NOW)
    assert item.exists()


# ---- versões recusadas ----


@pytest.mark.parametrize(("count", "removed"), [(0, 0), (1, 0), (2, 0), (3, 1)])
def test_rejected_versions_limit_is_exactly_the_keep_count(
    tmp_path: Path, count: int, removed: int
) -> None:
    housekeeping.tidy(tmp_path, now=NOW)
    runtime = tmp_path / "runtime"
    for index in range(count):
        folder = runtime / f"app.rejected-{index}"
        folder.mkdir()
        stamp(folder, 100 - index)
    done = housekeeping.tidy(tmp_path, now=NOW)
    assert len(done) == removed
    assert len(list(runtime.iterdir())) == count - removed


def test_a_file_named_like_a_rejected_version_is_not_counted_nor_removed(tmp_path: Path) -> None:
    housekeeping.tidy(tmp_path, now=NOW)
    runtime = tmp_path / "runtime"
    for index in range(3):
        folder = runtime / f"app.rejected-{index}"
        folder.mkdir()
        stamp(folder, 100 - index)
    arquivo = runtime / "app.rejected-arquivo"
    arquivo.write_text("x", encoding="utf-8")
    stamp(arquivo, 500)
    housekeeping.tidy(tmp_path, now=NOW)
    assert arquivo.exists()
    assert not (runtime / "app.rejected-0").exists()  # só a pasta mais velha sai


def test_rejected_and_incomplete_versions_are_counted_separately(tmp_path: Path) -> None:
    housekeeping.tidy(tmp_path, now=NOW)
    runtime = tmp_path / "runtime"
    for prefix in ("app.rejected-", "app.incomplete-"):
        for index in range(2):
            (runtime / f"{prefix}{index}").mkdir()
    assert housekeeping.tidy(tmp_path, now=NOW) == []


def test_the_removal_message_names_the_kind_without_the_trailing_dash(tmp_path: Path) -> None:
    housekeeping.tidy(tmp_path, now=NOW)
    runtime = tmp_path / "runtime"
    for index in range(3):
        folder = runtime / f"app.incomplete-{index}"
        folder.mkdir()
        stamp(folder, 100 - index)
    assert housekeeping.tidy(tmp_path, now=NOW) == ["versão recusada antiga (app.incomplete)"]


def test_rejected_versions_with_identical_times_still_keep_exactly_two(tmp_path: Path) -> None:
    housekeeping.tidy(tmp_path, now=NOW)
    runtime = tmp_path / "runtime"
    for index in range(5):
        folder = runtime / f"app.rejected-{index}"
        folder.mkdir()
        stamp(folder, 100)
    done = housekeeping.tidy(tmp_path, now=NOW)
    assert len(done) == 3
    assert len(list(runtime.iterdir())) == housekeeping.KEEP_REJECTED


def test_rejected_listing_that_fails_is_skipped_without_crashing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtime = tmp_path / "runtime"
    runtime.mkdir()

    def broken(self: Path) -> object:
        raise PermissionError("sem acesso")

    monkeypatch.setattr(Path, "iterdir", broken)
    done: list[str] = []
    housekeeping._prune_rejected(runtime, done)
    assert done == []


# ---- erros de E/S ----


def test_a_removal_that_fails_is_not_reported_and_is_retried_next_time(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    housekeeping.tidy(tmp_path, now=NOW)
    leftover = tmp_path / "app.new"
    leftover.mkdir()
    stamp(leftover, 2 * DAY)
    with monkeypatch.context() as patch:

        def locked(path: object) -> None:
            raise PermissionError("em uso")

        patch.setattr(shutil, "rmtree", locked)
        assert housekeeping.tidy(tmp_path, now=NOW) == []
    assert leftover.exists()
    assert housekeeping.tidy(tmp_path, now=NOW) == ["resto de uma atualização que não terminou"]
    assert not leftover.exists()


def test_a_file_that_cannot_be_unlinked_is_not_reported(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    item = tmp_path / "uniover-update-1"
    item.write_text("x", encoding="utf-8")
    done: list[str] = []

    def locked(self: Path, *args: object, **kwargs: object) -> None:
        raise PermissionError("em uso")

    monkeypatch.setattr(Path, "unlink", locked)
    housekeeping._remove(item, done, "qualquer")
    assert done == []
    assert item.exists()


def test_a_standard_folder_that_cannot_be_created_does_not_stop_the_others(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    real_mkdir = Path.mkdir

    def picky(self: Path, *args: object, **kwargs: object) -> None:
        if self.name == "config":
            raise PermissionError("negado")
        real_mkdir(self, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(Path, "mkdir", picky)
    done = housekeeping.tidy(tmp_path, now=NOW)
    assert "pasta config criada" not in done
    assert sorted(done) == sorted(
        f"pasta {name} criada" for name in housekeeping.STANDARD_FOLDERS if name != "config"
    )


def test_a_root_that_cannot_be_listed_still_returns_the_folders_created(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(self: Path) -> object:
        raise PermissionError("sem acesso")

    monkeypatch.setattr(Path, "iterdir", broken)
    done = housekeeping.tidy(tmp_path, now=NOW)
    assert sorted(done) == sorted(f"pasta {name} criada" for name in housekeeping.STANDARD_FOLDERS)


# ---- versões preparadas: ponteiro e variável de ambiente ----


def test_the_shared_fixture_clears_a_running_dir_inherited_from_a_real_installation(
    tmp_path: Path,
) -> None:
    # O supervisor de uma instalação real deixa `UNIOVER_APP_DIR` no ambiente do processo. Se a
    # fixture compartilhada não o apaga, um `app.staging/<sha>` de outra instalação protege aqui o
    # slot de mesmo nome (a proteção olha só o nome), e os testes que esperam a remoção falham
    # mesmo com a implementação correta.
    patch = pytest.MonkeyPatch()
    other_install = Path("X:\\outra-instalacao") / pointer.STAGING_DIR / OLD
    patch.setenv("UNIOVER_APP_DIR", str(other_install))
    try:
        conftest.isolated_env.__wrapped__(patch, tmp_path)  # type: ignore[attr-defined]
        assert "UNIOVER_APP_DIR" not in os.environ
    finally:
        patch.undo()


@pytest.mark.parametrize("kind", ["blank", "app-root", "loose-name", "staging"])
def test_a_blank_or_unrelated_running_dir_protects_nothing(
    kind: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    value = {
        "blank": "",
        "app-root": str(tmp_path / "app"),
        "loose-name": "nome-solto",
        "staging": str(tmp_path / "app.staging"),
    }[kind]
    current = make_slot(tmp_path, NEW)
    pointer.switch_to(tmp_path, current)
    stale = make_slot(tmp_path, OLDER)
    monkeypatch.setenv("UNIOVER_APP_DIR", value)
    housekeeping._prune_versions(tmp_path)  # não pode estourar com nenhum valor
    assert not stale.app.exists()
    assert current.app.exists()


def test_the_running_dir_with_a_trailing_separator_still_protects_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    old = make_slot(tmp_path, OLD)
    running = make_slot(tmp_path, NEW)
    pointer.switch_to(tmp_path, old)
    monkeypatch.setenv("UNIOVER_APP_DIR", str(running.app) + os.sep)
    housekeeping.tidy(tmp_path, now=NOW)
    assert running.app.exists()
    assert running.venv.exists()


def test_the_running_dir_is_ignored_when_it_is_not_inside_the_staging_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    old = make_slot(tmp_path, OLD)
    other = make_slot(tmp_path, NEW)
    pointer.switch_to(tmp_path, old)
    monkeypatch.setenv("UNIOVER_APP_DIR", str(tmp_path / "fora" / NEW))
    housekeeping.tidy(tmp_path, now=NOW)
    assert not other.app.exists()
    assert old.app.exists()


@pytest.mark.parametrize("content", ["", "{", '{"v": 1, "sha": "abc', "null", "[]", "\x00\x00"])
def test_a_truncated_or_empty_prepared_file_never_breaks_the_tidy(
    tmp_path: Path, content: str
) -> None:
    current = make_slot(tmp_path, NEW)
    pointer.switch_to(tmp_path, current)
    waiting = make_slot(tmp_path, OLD)
    pointer.prepared_path(tmp_path).write_text(content, encoding="utf-8")
    housekeeping.tidy(tmp_path, now=NOW)
    assert current.app.exists()
    assert pointer.read_prepared(tmp_path) is None
    assert not waiting.app.exists()  # sem marca válida, a versão preparada não é protegida


def test_a_prepared_file_with_trailing_newline_and_bom_still_protects_the_waiting_version(
    tmp_path: Path,
) -> None:
    current = make_slot(tmp_path, NEW)
    pointer.switch_to(tmp_path, current)
    waiting = make_slot(tmp_path, OLD)
    pointer.write_prepared(tmp_path, OLD)
    path = pointer.prepared_path(tmp_path)
    path.write_bytes(b"\xef\xbb\xbf" + path.read_bytes() + b"\r\n\r\n")
    housekeeping.tidy(tmp_path, now=NOW)
    assert waiting.app.exists()
    assert waiting.venv.exists()


def test_a_prepared_version_without_its_environment_is_not_protected(tmp_path: Path) -> None:
    current = make_slot(tmp_path, NEW)
    pointer.switch_to(tmp_path, current)
    half = make_slot(tmp_path, OLD, venv=False)
    pointer.write_prepared(tmp_path, OLD)
    housekeeping.tidy(tmp_path, now=NOW)
    assert not half.app.exists()


def test_a_handover_mark_protects_the_version_being_passed(tmp_path: Path) -> None:
    current = make_slot(tmp_path, NEW)
    pointer.switch_to(tmp_path, current)
    passing = make_slot(tmp_path, OLD)
    stale = make_slot(tmp_path, OLDER)
    (tmp_path / "runtime" / pointer.HANDOVER_FILE).write_text(OLD + "\n", encoding="ascii")
    housekeeping.tidy(tmp_path, now=NOW)
    assert passing.app.exists()
    assert not stale.app.exists()


@pytest.mark.parametrize("name", ["abc", "A" * 40, "a" * 39, "a" * 41, "g" * 40])
def test_staged_folders_whose_name_is_not_a_full_lowercase_sha_are_kept(
    tmp_path: Path, name: str
) -> None:
    housekeeping.tidy(tmp_path, now=NOW)
    item = tmp_path / pointer.STAGING_DIR / name
    item.mkdir(parents=True)
    housekeeping.tidy(tmp_path, now=NOW)
    assert item.exists()


def test_tidy_on_an_empty_root_is_idempotent_and_leaves_no_staging_folder(tmp_path: Path) -> None:
    housekeeping.tidy(tmp_path, now=NOW)
    assert housekeeping.tidy(tmp_path, now=NOW) == []
    assert not (tmp_path / pointer.STAGING_DIR).exists()


# ---- links ----


@pytest.mark.parametrize("linked", ["runtime", "."])
def test_tidy_skips_a_linked_folder_with_one_warning(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, linked: str
) -> None:
    root, outside = tmp_path / "root", tmp_path / "outside"
    outside.mkdir()
    if linked == "runtime":
        root.mkdir()
    link_folder(root / linked, outside)
    (outside / "state.json.tmp").write_text("keep", encoding="utf-8")
    (outside / "app.new").mkdir()
    for number in range(housekeeping.KEEP_REJECTED + 2):
        (outside / f"app.rejected-{number}").mkdir()
    before = {item.name for item in outside.iterdir()}

    done = housekeeping.tidy(root, now=time.time() + 2 * DAY)

    assert before <= {item.name for item in outside.iterdir()}
    assert all(action.endswith("criada") for action in done)
    assert len([r for r in caplog.records if r.levelname == "WARNING"]) == 1


@pytest.mark.parametrize("name", ["app.new", "runtime/state.tmp"])
@pytest.mark.parametrize("dangling", [False, True])
def test_tidy_removes_only_the_link_of_a_linked_leftover(
    tmp_path: Path, name: str, dangling: bool
) -> None:
    root, outside = tmp_path / "root", tmp_path / "outside"
    (root / "runtime").mkdir(parents=True)
    outside.mkdir()
    (outside / "file.txt").write_text("keep", encoding="utf-8")
    link_folder(root / name, outside)
    if dangling:
        outside.rename(tmp_path / "moved")

    housekeeping.tidy(root, now=time.time() + 2 * DAY)

    assert not os.path.lexists(root / name)
    assert (tmp_path / ("moved" if dangling else "outside") / "file.txt").is_file()
