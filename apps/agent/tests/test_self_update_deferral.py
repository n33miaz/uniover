"""Self update: deferral of versions returned by the supervisor."""

from pathlib import Path

import pytest

from tests.support_self_update import NEW, Installation
from uniover_agent.adapters import self_update as module


@pytest.fixture
def installed(tmp_path: Path) -> Installation:
    return Installation(tmp_path / "UniOver")


def test_a_version_returned_for_the_pcs_sake_is_deferred_for_24_hours(
    installed: Installation,
) -> None:
    # O supervisor devolveu a versão por demora/disco do PC (sem bloqueá-la): sem este adiamento o
    # self-update a reinstalaria a cada checagem, num laço de atualizar e voltar.
    runtime = installed.base / "runtime"
    runtime.mkdir()
    now = 1_800_000_000.0
    (runtime / ".deferred-versions").write_text(f"{NEW}|{int(now) - 3600}\n", encoding="ascii")
    result = installed.update(NEW, wall=lambda: now)
    # Resultado neutro (`deferred`, interno): não é falha e não aparece como tal ao dono.
    assert not result.updated and result.outcome == "deferred" and result.latest == NEW
    assert installed.downloads == []
    # Passadas 24 h ela volta a ser tentada.
    assert installed.update(NEW, wall=lambda: now + 24 * 3600 + 1).updated


def test_the_deferral_grows_with_each_return_24h_72h_a_week(installed: Installation) -> None:
    runtime = installed.base / "runtime"
    runtime.mkdir()
    base = 1_800_000_000.0
    day = 24 * 3600
    marks = runtime / ".deferred-versions"
    marks.write_text(f"{NEW}|{int(base)}\n", encoding="ascii")
    assert module.deferred_versions(installed.source, base + day - 1) == {NEW}
    assert module.deferred_versions(installed.source, base + day + 1) == set()
    # Segunda devolução: 72 h a partir dela.
    marks.write_text(f"{NEW}|{int(base)}\n{NEW}|{int(base)}\n", encoding="ascii")
    assert module.deferred_versions(installed.source, base + 3 * day - 1) == {NEW}
    assert module.deferred_versions(installed.source, base + 3 * day + 1) == set()
    # Terceira em diante: uma semana.
    marks.write_text(f"{NEW}|{int(base)}\n" * 3, encoding="ascii")
    assert module.deferred_versions(installed.source, base + 7 * day - 1) == {NEW}
    assert module.deferred_versions(installed.source, base + 7 * day + 1) == set()
    marks.write_text(f"{NEW}|{int(base)}\n" * 9, encoding="ascii")
    assert module.deferred_versions(installed.source, base + 7 * day + 1) == set()


def test_the_owners_explicit_request_bypasses_the_deferral(installed: Installation) -> None:
    runtime = installed.base / "runtime"
    runtime.mkdir()
    now = 1_800_000_000.0
    (runtime / ".deferred-versions").write_text(f"{NEW}|{int(now) - 60}\n", encoding="ascii")
    assert installed.update(NEW, wall=lambda: now, ignore_deferral=True).updated


def test_a_newer_commit_is_not_held_back_by_a_deferred_one(installed: Installation) -> None:
    runtime = installed.base / "runtime"
    runtime.mkdir()
    other = "c" * 40
    now = 1_800_000_000.0
    (runtime / ".deferred-versions").write_text(f"{other}|{int(now) - 60}\n", encoding="ascii")
    assert installed.update(NEW, wall=lambda: now).updated


def test_the_deferral_counts_from_the_last_return_not_the_first(installed: Installation) -> None:
    runtime = installed.base / "runtime"
    runtime.mkdir()
    base = 1_800_000_000.0
    day = 24 * 3600
    # Duas devoluções, a segunda 5 dias depois da primeira: 72 h contadas da SEGUNDA.
    (runtime / ".deferred-versions").write_text(
        f"{NEW}|{int(base)}\n{NEW}|{int(base + 5 * day)}\n", encoding="ascii"
    )
    assert module.deferred_versions(installed.source, base + 8 * day - 1) == {NEW}
    assert module.deferred_versions(installed.source, base + 8 * day + 1) == set()


def test_a_return_stamped_in_the_future_after_the_clock_went_back_is_still_deferred(
    installed: Installation,
) -> None:
    runtime = installed.base / "runtime"
    runtime.mkdir()
    now = 1_800_000_000.0
    day = 24 * 3600
    (runtime / ".deferred-versions").write_text(f"{NEW}|{int(now + 3600)}\n", encoding="ascii")
    assert module.deferred_versions(installed.source, now) == {NEW}
    # Um carimbo absurdo (anos à frente) é falso: não adia para sempre.
    (runtime / ".deferred-versions").write_text(f"{NEW}|{int(now + 400 * day)}\n", encoding="ascii")
    assert module.deferred_versions(installed.source, now) == set()


def test_a_bogus_far_future_stamp_does_not_cancel_the_genuine_returns(
    installed: Installation,
) -> None:
    # A pilha do CMOS acabou e o relógio voltou anos: um carimbo "do futuro" se mistura a devoluções
    # novas, gravadas com a data antiga. Só o falso sai; vale o maior dos que sobram.
    runtime = installed.base / "runtime"
    runtime.mkdir()
    now = 1_800_000_000.0
    day = 24 * 3600
    (runtime / ".deferred-versions").write_text(
        f"{NEW}|{int(now + 900 * day)}\n{NEW}|{int(now - 3600)}\n", encoding="ascii"
    )
    # Duas devoluções (72 h): a falsa não conta como válida, a recente sim.
    assert module.deferred_versions(installed.source, now) == {NEW}
    assert module.deferred_versions(installed.source, now + 4 * day) == set()
