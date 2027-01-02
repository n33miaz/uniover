"""Casos de borda de `ClockOffset` usados direto, sem passar pelos handlers do PC.

Cobre o que os `test_pc_freshness_*.py` não alcançam: carimbos inválidos, limites exatos das margens
e da janela, agrupamento em baldes, refazer a estimativa pelo menor valor da sequência e os
avisos sem callback.
"""

from datetime import UTC, datetime, timedelta, timezone

import pytest

from uniover_agent.core.pc import ClockOffset
from uniover_agent.core.pc.clock_offset import (
    BURST_SECONDS,
    HIGH_MARGIN_SECONDS,
    LOW_MARGIN_SECONDS,
    POINTER_DROP_WARNING,
    WINDOW_SECONDS,
)

# Instante base do relógio da API (qualquer valor; só a diferença importa).
_API_BASE = 1_800_000_000.0


class Rig:
    """Relógios falsos: o monotônico é `t`; o da API é `t + _API_BASE`; o do PC, `+ pc_ahead`."""

    def __init__(self, **kwargs: object) -> None:
        self.t = 1000.0
        self.pc_ahead = 0.0
        self.skews: list[float] = []
        self.refusals: list[float] = []
        self.unstable: list[int] = []
        self.clock = ClockOffset(
            now=lambda: datetime.fromtimestamp(self.t + _API_BASE + self.pc_ahead, UTC),
            monotonic=lambda: self.t,
            on_skew=self.skews.append,
            on_refused=self.refusals.append,
            on_unstable=self.unstable.append,
            **kwargs,  # type: ignore[arg-type]
        )

    def stamp(self, latency: float) -> str:
        """O `ts` de um batimento enviado `latency` segundos atrás pela API."""
        return datetime.fromtimestamp(self.t + _API_BASE - latency, UTC).isoformat()

    def beat(self, latency: float = 0.2, *, advance: float = 0.0) -> None:
        self.t += advance
        self.clock.observe(self.stamp(latency))

    def confirm(self, latency: float = 0.2) -> None:
        """Dois batimentos que concordam: a estimativa passa a existir."""
        self.beat(latency)
        self.beat(latency, advance=1.0)


# --- carimbos inválidos --------------------------------------------------------------------


@pytest.mark.parametrize(
    "sent_at",
    [None, "", "não é data", "2026-13-45T99:00:00+00:00", "2026-12-06T10:00:00"],
)
def test_an_unusable_timestamp_neither_feeds_the_estimate_nor_gives_an_age(
    sent_at: str | None,
) -> None:
    rig = Rig()
    rig.confirm()
    before = rig.clock.offset
    rig.clock.observe(sent_at)
    assert rig.clock.offset == before
    assert rig.clock.age(sent_at) is None


def test_a_naive_timestamp_is_ignored_even_when_the_window_is_empty() -> None:
    rig = Rig()
    rig.clock.observe("2026-12-06T10:00:00")  # sem fuso horário
    rig.clock.observe("2026-12-06T10:00:01")
    assert rig.clock.offset is None
    assert rig.clock.wall_difference is None


def test_a_timestamp_with_a_non_utc_offset_is_read_as_the_same_instant() -> None:
    rig = Rig()
    utc = datetime.fromtimestamp(_API_BASE + rig.t - 0.2, UTC)
    # Fuso explícito (+05:30): não depende da máquina que roda o teste.
    local = utc.astimezone(timezone(timedelta(hours=5, minutes=30))).isoformat()
    rig.clock.observe(utc.isoformat())
    rig.t += 1.0
    rig.clock.observe(datetime.fromtimestamp(_API_BASE + rig.t - 0.2, UTC).isoformat())
    assert rig.clock.age(local) == pytest.approx(1.0)


# --- idade ---------------------------------------------------------------------------------


def test_the_age_is_never_negative_for_a_stamp_in_the_future() -> None:
    rig = Rig()
    rig.confirm()
    future = datetime.fromtimestamp(rig.t + _API_BASE + 3600, UTC).isoformat()
    assert rig.clock.age(future) == 0.0


def test_the_age_is_zero_for_a_command_as_fast_as_the_best_beat() -> None:
    rig = Rig()
    rig.confirm(latency=0.2)
    assert rig.clock.age(rig.stamp(0.2)) == pytest.approx(0.0, abs=1e-6)


def test_the_age_grows_with_the_monotonic_clock_only() -> None:
    rig = Rig()
    rig.confirm(latency=0.2)
    stamp = rig.stamp(0.2)
    rig.t += 7.5
    rig.pc_ahead = 3600.0  # o relógio do PC não entra na conta
    assert rig.clock.age(stamp) == pytest.approx(7.5)


# --- confirmação por dois batimentos -------------------------------------------------------


def test_two_beats_exactly_at_the_margin_still_agree() -> None:
    rig = Rig()
    rig.beat(0.2)
    rig.beat(0.2 + HIGH_MARGIN_SECONDS, advance=1.0)
    assert rig.clock.offset is not None


def test_two_beats_just_over_the_margin_do_not_agree() -> None:
    rig = Rig()
    rig.beat(0.2)
    rig.beat(0.2 + HIGH_MARGIN_SECONDS + 0.01, advance=1.0)
    assert rig.clock.offset is None


def test_a_candidate_older_than_the_window_is_replaced_not_paired() -> None:
    rig = Rig()
    rig.beat(0.2)
    # Mesmo concordando, o segundo chega depois da janela: vira o novo candidato.
    rig.beat(0.2, advance=WINDOW_SECONDS + 1.0)
    assert rig.clock.offset is None
    rig.beat(0.2, advance=1.0)
    assert rig.clock.offset is not None


def test_a_candidate_at_exactly_the_window_edge_still_pairs() -> None:
    rig = Rig()
    rig.beat(0.2)
    rig.beat(0.2, advance=WINDOW_SECONDS)
    # O balde do primeiro já saiu da janela ao ler, mas o par foi aceito na confirmação.
    assert rig.clock.offset is not None


def test_the_rejected_pair_count_resets_when_the_candidate_expires() -> None:
    rig = Rig()
    for index in range(9):  # oito pares rejeitados: um a menos que o limite
        rig.beat(0.2 if index % 2 else 3.0, advance=1.0)
    rig.beat(3.0, advance=WINDOW_SECONDS + 10.0)  # candidato vencido: zera a contagem
    for index in range(9):  # começa discordando do candidato (3,0 vs 0,2)
        rig.beat(3.0 if index % 2 else 0.2, advance=1.0)
    assert rig.unstable == []


def test_an_unstable_link_without_a_callback_does_not_crash() -> None:
    clock = ClockOffset(monotonic=lambda: 0.0, now=lambda: datetime.fromtimestamp(0, UTC))
    for index in range(30):
        clock.observe(datetime.fromtimestamp(-(index % 2) * 3.0, UTC).isoformat())
    assert clock.offset is None


# --- baldes e janela -----------------------------------------------------------------------


def test_beats_in_the_same_bucket_keep_only_the_lowest_sample() -> None:
    rig = Rig()
    rig.beat(0.4)
    rig.beat(0.2, advance=1.0)
    rig.beat(0.45, advance=1.0)  # um pouco acima do mínimo, dentro da margem
    # A menor latência do balde é a que vale, não a última nem a média.
    # Sonda de 10 s: idade = 10 - menor latência (0,2) = 9,8; sem o piso em zero.
    assert rig.clock.age(rig.stamp(10.0)) == pytest.approx(9.8)
    assert len(rig.clock._buckets) == 1


def test_the_lowest_sample_wins_across_buckets() -> None:
    rig = Rig()
    rig.confirm(latency=0.2)
    rig.beat(0.4, advance=20.0)  # outro balde, um pouco acima do mínimo
    assert rig.clock.age(rig.stamp(10.0)) == pytest.approx(9.8)


def test_a_beat_ten_seconds_after_the_bucket_start_opens_a_new_bucket() -> None:
    rig = Rig()
    rig.confirm()
    rig.beat(0.2, advance=9.0)  # t0+10 s: o balde é de [início, início+10)
    assert len(rig.clock._buckets) == 2


def test_samples_leave_the_window_exactly_after_its_length() -> None:
    rig = Rig()
    rig.beat(0.2)
    rig.beat(0.2, advance=1.0)
    start = rig.t - 1.0
    rig.t = start + WINDOW_SECONDS  # no limite: o balde de `start` ainda conta
    assert rig.clock.offset is not None
    rig.t = start + WINDOW_SECONDS + 0.001  # logo depois: some
    assert rig.clock.offset is None


def test_a_custom_window_is_respected() -> None:
    rig = Rig(window_seconds=30.0)
    rig.confirm()
    rig.t += 31.0
    assert rig.clock.offset is None
    assert rig.clock.age(rig.stamp(0.2)) is None


def test_a_low_beat_exactly_at_the_limit_is_not_an_outlier() -> None:
    rig = Rig()
    rig.confirm(latency=6.0)
    # O estimado é 6 s de latência; um batimento 5 s "mais rápido" está no limite e é aceito.
    rig.beat(6.0 - LOW_MARGIN_SECONDS, advance=1.0)
    # Mínimo passou a 1,0 s: a sonda de 10 s tem idade 9,0 (com 6,0 seria 4,0).
    assert rig.clock.age(rig.stamp(10.0)) == pytest.approx(9.0)


def test_a_low_beat_just_over_the_limit_is_an_outlier() -> None:
    rig = Rig()
    rig.confirm(latency=6.0)
    rig.beat(6.0 - LOW_MARGIN_SECONDS - 0.01, advance=1.0)
    # Sozinho não entra na janela: o mínimo segue 6,0 e a sonda de 10 s tem idade 4,0.
    assert rig.clock.age(rig.stamp(10.0)) == pytest.approx(4.0)


def test_the_offset_is_none_when_nothing_was_ever_observed() -> None:
    rig = Rig()
    assert rig.clock.offset is None
    assert rig.clock.wall_difference is None
    assert rig.clock.age(rig.stamp(0.0)) is None


# --- refazer a estimativa ------------------------------------------------------------------


def test_the_rebase_keeps_the_lowest_sample_of_the_streak() -> None:
    rig = Rig()
    rig.confirm(latency=0.2)
    # Três altos seguidos, separados o bastante para não serem uma rajada.
    rig.beat(9.0, advance=5.0)
    rig.beat(7.0, advance=5.0)
    rig.beat(8.0, advance=5.0)
    # Mínimo da sequência é 7,0: a sonda de 10 s tem idade 3,0.
    assert rig.clock.age(rig.stamp(10.0)) == pytest.approx(3.0)
    assert len(rig.clock._buckets) == 1


def test_two_beats_inside_the_burst_gap_count_as_one_high_beat() -> None:
    rig = Rig()
    rig.confirm(latency=0.2)
    rig.beat(5.0, advance=5.0)
    rig.beat(5.0, advance=BURST_SECONDS / 4)
    rig.beat(5.0, advance=BURST_SECONDS / 4)  # ainda a menos de 1 s do primeiro alto
    old = rig.clock.offset
    rig.beat(5.0, advance=5.0)  # só o segundo "alto" de verdade
    assert rig.clock.offset == old


def test_high_beats_exactly_one_burst_gap_apart_count_separately() -> None:
    rig = Rig()
    rig.confirm(latency=0.2)
    old = rig.clock.offset
    rig.beat(5.0, advance=5.0)
    rig.beat(5.0, advance=BURST_SECONDS)
    assert rig.clock.offset == old  # dois, ainda falta um
    rig.beat(5.0, advance=BURST_SECONDS)
    assert rig.clock.offset != old  # o terceiro refaz


def test_a_normal_beat_in_the_middle_breaks_the_high_streak() -> None:
    rig = Rig()
    rig.confirm(latency=0.2)
    old = rig.clock.offset
    rig.beat(5.0, advance=5.0)
    rig.beat(5.0, advance=5.0)
    rig.beat(0.2, advance=5.0)  # volta ao normal: zera a sequência
    rig.beat(5.0, advance=5.0)
    assert rig.clock.offset == old


def test_alternating_high_and_low_outliers_never_rebase() -> None:
    rig = Rig()
    rig.confirm(latency=6.0)
    old = rig.clock.offset
    for _ in range(6):
        rig.beat(20.0, advance=5.0)  # alto
        rig.beat(0.0, advance=5.0)  # baixo (6 s abaixo do estimado)
    assert rig.clock.offset == old


def test_three_low_beats_rebase_to_the_lowest_of_the_streak() -> None:
    rig = Rig()
    rig.confirm(latency=8.0)
    rig.beat(0.0, advance=5.0)
    rig.beat(-2.0, advance=5.0)
    rig.beat(-1.0, advance=5.0)
    # Mínimo da sequência é -2,0: a sonda de 10 s tem idade 12,0.
    assert rig.clock.age(rig.stamp(10.0)) == pytest.approx(12.0)


def test_the_rebase_updates_the_pc_clock_difference_for_the_warning() -> None:
    rig = Rig()
    rig.confirm(latency=0.2)
    rig.pc_ahead = 30.0
    for _ in range(3):
        rig.beat(5.0, advance=5.0)
    assert rig.skews  # o refazer também confere o relógio do PC
    assert rig.clock.wall_difference == pytest.approx(35.0)


# --- aviso de relógio fora de hora ---------------------------------------------------------


def test_a_difference_exactly_at_the_limit_is_not_reported() -> None:
    rig = Rig()
    rig.pc_ahead = 4.8  # com 0,2 s de latência, a diferença é exatamente 5,0
    rig.confirm(latency=0.2)
    assert rig.skews == []


def test_a_pc_clock_behind_the_api_is_reported_as_a_negative_difference() -> None:
    rig = Rig()
    rig.pc_ahead = -60.0
    rig.confirm(latency=0.2)
    assert rig.skews == [pytest.approx(-59.8)]


def test_the_skew_callback_fires_again_after_the_clock_is_fixed_and_drifts_again(
    caplog: pytest.LogCaptureFixture,
) -> None:
    rig = Rig(window_seconds=30.0)
    rig.pc_ahead = 60.0
    with caplog.at_level("WARNING"):
        rig.confirm()
        assert len(rig.skews) == 1
        rig.t += 100.0  # a janela esvazia
        rig.pc_ahead = 0.0
        rig.confirm()  # relógio acertado: nada a avisar
        assert len(rig.skews) == 1
        rig.t += 100.0
        rig.pc_ahead = 90.0
        rig.confirm()
    assert len(rig.skews) == 2
    # O log sai uma vez só na vida do objeto; o callback é que repete.
    assert caplog.text.count("relógio deste PC difere") == 1


def test_a_custom_large_threshold_is_respected() -> None:
    rig = Rig(large_seconds=1.0)
    rig.pc_ahead = 2.0
    rig.confirm(latency=0.2)
    assert len(rig.skews) == 1


def test_a_large_difference_without_callbacks_only_logs(
    caplog: pytest.LogCaptureFixture,
) -> None:
    clock = ClockOffset(monotonic=lambda: 0.0, now=lambda: datetime.fromtimestamp(100.0, UTC))
    with caplog.at_level("WARNING"):
        clock.observe(datetime.fromtimestamp(0.0, UTC).isoformat())
        clock.observe(datetime.fromtimestamp(0.0, UTC).isoformat())
    assert caplog.text.count("relógio deste PC difere") == 1


# --- recusas e descartes do mouse ----------------------------------------------------------


def test_refused_without_a_callback_does_nothing() -> None:
    ClockOffset().refused(5.0)


def test_refused_passes_the_age_through() -> None:
    rig = Rig()
    rig.clock.refused(12.5)
    assert rig.refusals == [12.5]


def test_a_pointer_drop_warning_without_a_callback_still_logs(
    caplog: pytest.LogCaptureFixture,
) -> None:
    clock = ClockOffset()
    with caplog.at_level("WARNING"):
        for _ in range(POINTER_DROP_WARNING + 5):
            clock.pointer_result(dropped=True, age=9.0)
    assert caplog.text.count("descartado por idade") == 1


def test_the_pointer_warning_carries_the_age_of_the_drop_that_triggered_it() -> None:
    rig = Rig()
    for index in range(POINTER_DROP_WARNING + 1):
        rig.clock.pointer_result(dropped=True, age=float(index))
    assert rig.refusals == [float(POINTER_DROP_WARNING)]


def test_a_pointer_move_that_is_not_dropped_never_warns_or_refuses() -> None:
    rig = Rig()
    for _ in range(POINTER_DROP_WARNING * 3):
        rig.clock.pointer_result(dropped=False)
    assert rig.refusals == []


def test_the_pointer_drop_count_is_cleared_by_one_accepted_move() -> None:
    rig = Rig()
    for _ in range(POINTER_DROP_WARNING):
        rig.clock.pointer_result(dropped=True, age=9.0)
    rig.clock.pointer_result(dropped=False)
    for _ in range(POINTER_DROP_WARNING):
        rig.clock.pointer_result(dropped=True, age=9.0)
    assert rig.refusals == []  # nunca passou de vinte seguidos
