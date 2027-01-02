"""Pairing problems of the TV session and how `not_paired` clears."""

import pytest

from uniover_agent.core import TV_NOT_PAIRED, TV_UNREACHABLE, TvSessionError
from uniover_agent.ports import TvCertificateRefused, TvNotPaired, TvUnreachable

from .support_tv_session import Rig, refused_until_not_paired


async def test_pairing_problem_fails_at_once_with_its_own_code() -> None:
    rig = Rig()
    rig.remote.connect_errors = [TvNotPaired("par ausente")]
    with pytest.raises(TvSessionError) as caught:
        await rig.manager.wake()
    assert caught.value.code == TV_NOT_PAIRED
    assert "tv-pair" in caught.value.message
    assert rig.clock.sleeps == []
    assert rig.remote.connects == 1
    assert rig.repairs == 0


async def test_refused_certificate_only_means_not_paired_after_three_spaced_refusals() -> None:
    rig = Rig()
    rig.remote.connect_errors = [TvCertificateRefused("recusado") for _ in range(6)]
    for _ in range(2):
        with pytest.raises(TvSessionError) as caught:
            await rig.manager.wake()
        assert caught.value.code == TV_UNREACHABLE  # recusa passageira não pede pareamento
        assert rig.manager.snapshot().connection == "disconnected"
        rig.clock.advance(30)
    with pytest.raises(TvSessionError) as caught:
        await rig.manager.wake()
    assert caught.value.code == TV_NOT_PAIRED
    assert rig.manager.snapshot().connection == "not_paired"


async def test_not_paired_clears_only_when_a_session_opens() -> None:
    rig = Rig()
    await refused_until_not_paired(rig)
    # A TV passou a aceitar o certificado (pareada por fora): a abertura seguinte prova isso.
    rig.remote.connect_errors.clear()
    await rig.manager.wake()
    assert rig.manager.snapshot().connection == "hot"


async def test_not_paired_survives_repair_hibernation_and_standby() -> None:
    rig = Rig()
    await refused_until_not_paired(rig)
    # Nada disto prova que a TV voltou a aceitar o UniOver: o estado fica como está.
    rig.manager.mark_repairing()
    assert rig.manager.snapshot().connection == "not_paired"
    rig.manager.clear_repairing()
    assert rig.manager.snapshot().connection == "not_paired"
    await rig.manager.while_closed(_nothing)
    assert rig.manager.snapshot().connection == "not_paired"
    rig.remote.connect_errors = [TvUnreachable("standby")]
    rig.clock.advance(30)
    with pytest.raises(TvSessionError) as caught:
        await rig.manager.wake()
    assert caught.value.code == TV_UNREACHABLE
    assert rig.manager.snapshot().connection == "not_paired"


async def _nothing() -> bool:
    return True


async def test_pairing_done_clears_not_paired_and_opens_the_session() -> None:
    rig = Rig()
    await refused_until_not_paired(rig)
    rig.remote.connect_errors.clear()
    await rig.manager.pairing_done()
    assert rig.manager.snapshot().connection == "hot"
    assert rig.remote.keys == []  # abrir a sessão nunca envia tecla


async def test_pairing_done_with_a_tv_that_still_refuses_stays_not_paired() -> None:
    rig = Rig()
    await refused_until_not_paired(rig)
    emitted = len(rig.states)
    # A recusa logo depois de a TV aceitar o par vale na hora: sem "desconectada" nem "pareada".
    rig.remote.connect_errors = [TvCertificateRefused("recusado")]
    with pytest.raises(TvSessionError) as caught:
        await rig.manager.pairing_done()
    assert caught.value.code == TV_NOT_PAIRED
    assert rig.manager.snapshot().connection == "not_paired"
    assert {state.connection for state in rig.states[emitted:]} <= {"not_paired"}


async def test_pairing_done_with_the_tv_off_clears_not_paired_without_undoing_the_pairing() -> None:
    rig = Rig()
    await refused_until_not_paired(rig)
    rig.remote.connect_errors = [TvUnreachable("standby") for _ in range(4)]
    with pytest.raises(TvSessionError) as caught:
        await rig.manager.pairing_done()
    assert caught.value.code == TV_UNREACHABLE
    # O par foi aceito; a TV só não respondeu agora.
    assert rig.manager.snapshot().connection == "disconnected"


async def test_pairing_done_reopens_unattended_without_cleanup_or_volume_triggers() -> None:
    rig = Rig()
    await refused_until_not_paired(rig)
    opened: list[float] = []
    rig.manager.on_session_opened(opened.append)
    rig.remote.connect_errors.clear()
    await rig.manager.pairing_done()
    assert rig.manager.snapshot().connection == "hot"
    assert opened == []  # a limpeza e a leitura de volume nascem deste aviso
    # Uma abertura de verdade, por outro lado, o dispara.
    await rig.manager.hibernate_if_idle()
    rig.clock.advance(400)
    await rig.manager.hibernate_if_idle()
    await rig.manager.wake()
    assert len(opened) == 1


async def test_missing_pairing_files_report_not_paired_at_once() -> None:
    rig = Rig()
    rig.remote.connect_errors = [TvNotPaired("par ausente")]
    with pytest.raises(TvSessionError):
        await rig.manager.wake()
    assert rig.manager.snapshot().connection == "not_paired"


async def test_certificate_refusals_close_together_count_only_once() -> None:
    rig = Rig()
    rig.remote.connect_errors = [TvCertificateRefused("recusado") for _ in range(8)]
    for _ in range(2):
        with pytest.raises(TvSessionError) as caught:
            await rig.manager.wake()
        assert caught.value.code == TV_UNREACHABLE
        rig.clock.advance(10)


async def test_a_successful_open_clears_the_certificate_refusal_count() -> None:
    rig = Rig()
    rig.remote.connect_errors = [TvCertificateRefused("recusado") for _ in range(4)]
    with pytest.raises(TvSessionError):
        await rig.manager.wake()
    rig.clock.advance(30)
    await rig.manager.wake()  # a TV aceitou: a contagem recomeça
    await rig.manager.hibernate_if_idle()
    rig.clock.advance(300)
    await rig.manager.hibernate_if_idle()
    rig.remote.connect_errors = [TvCertificateRefused("recusado") for _ in range(4)]
    with pytest.raises(TvSessionError) as caught:
        await rig.manager.wake()
    assert caught.value.code == TV_UNREACHABLE
