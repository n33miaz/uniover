"""O que as recusas por idade e o relógio avisam no log e ao diagnóstico."""

import pytest

from .support_pc_freshness import Lab


async def test_dropping_pointer_moves_for_age_over_and_over_is_reported_once(
    caplog: pytest.LogCaptureFixture,
) -> None:
    lab = Lab()
    lab.heartbeat(0.2)
    with caplog.at_level("WARNING"):
        for _ in range(20):
            await lab.run("pc.pointer.v1", {"dx": 1, "dy": 1}, 8.0)
        assert caplog.text == ""  # vinte seguidos ainda não é "sem parar"
        for _ in range(30):
            await lab.run("pc.pointer.v1", {"dx": 1, "dy": 1}, 8.0)
        assert caplog.text.count("descartado por idade") == 1
        assert len(lab.refusals) == 1
        # Um movimento aceito encerra a sequência; a próxima, se vier, avisa de novo.
        assert (await lab.run("pc.pointer.v1", {"dx": 1, "dy": 1}, 0.3))[0] == "ok"
        for _ in range(21):
            await lab.run("pc.pointer.v1", {"dx": 1, "dy": 1}, 8.0)
    assert caplog.text.count("descartado por idade") == 2
    assert len(lab.refusals) == 2


async def test_a_large_difference_is_reported_once_not_per_command(
    caplog: pytest.LogCaptureFixture,
) -> None:
    lab = Lab(pc_ahead=60.0)
    with caplog.at_level("WARNING"):
        lab.heartbeat(0.2)
        for _ in range(3):
            await lab.run("pc.key.v1", {"key": "A"}, 0.3)
    assert lab.skews == [pytest.approx(60.2)]
    assert caplog.text.count("relógio deste PC difere") == 1


async def test_a_small_difference_is_not_reported() -> None:
    lab = Lab(pc_ahead=2.0)
    lab.heartbeat(0.2)
    assert lab.skews == []


async def test_each_refused_command_reaches_the_diagnostics_callback_with_its_age() -> None:
    lab = Lab()
    lab.heartbeat(0.2)
    await lab.run("pc.key.v1", {"key": "A"}, 8.2)
    await lab.run("pc.text.v1", {"text": "x"}, 9.2)
    assert lab.refusals == [pytest.approx(8.0), pytest.approx(9.0)]


async def test_refusing_a_stale_text_never_logs_what_was_typed(
    caplog: pytest.LogCaptureFixture,
) -> None:
    lab = Lab()
    lab.heartbeat(0.2)
    with caplog.at_level("DEBUG"):
        await lab.run("pc.text.v1", {"text": "senha-secreta-123"}, 30)
    assert "senha-secreta-123" not in caplog.text


async def test_a_link_whose_beats_never_agree_is_reported_once(
    caplog: pytest.LogCaptureFixture,
) -> None:
    lab = Lab(seeded=False)
    with caplog.at_level("DEBUG"):
        for beat in range(30):
            lab.elapsed += 25.0
            lab.heartbeat(0.2 if beat % 2 else 3.0)  # cada par discorda do anterior
    assert lab.clock.offset is None
    assert lab.unstable == [10]
    assert caplog.text.count("enlace instável") == 1
    # Dois que concordam, enfim, formam a estimativa e zeram a contagem.
    lab.beats(2)
    assert lab.clock.offset is not None
