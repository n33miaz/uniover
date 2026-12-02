"""Relógio do laço de eventos: quanto tempo o laço andou, sem contar as paradas dele."""

import time
from unittest.mock import MagicMock

import pytest

from uniover_agent.core.loop_progress import (
    INTERVAL_SECONDS,
    HISTORY,
    SLACK_SECONDS,
    LeastElapsed,
    LoopProgress,
)


class FakeClock:
    """Relógio controlado para testes."""

    def __init__(self, start: float = 1000.0) -> None:
        self._now = start

    def __call__(self) -> float:
        return self._now

    def advance(self, seconds: float) -> None:
        self._now += seconds


class TestLoopProgress:
    """Testes do relógio de progresso do laço."""

    def test_initial_observation(self) -> None:
        clock = FakeClock()
        progress = LoopProgress(monotonic=clock)
        progress.observe()
        # Primeira observação: o tempo andado é igual ao tempo monotônico
        assert progress.at(clock()) == clock()
        # elapsed_since retorna 0 no mesmo instante
        assert progress.elapsed_since(clock()) == 0.0

    def test_advances_normally(self) -> None:
        clock = FakeClock()
        progress = LoopProgress(monotonic=clock, interval=0.1, slack=0.15)
        progress.observe()  # t=1000.0

        clock.advance(0.1)
        progress.observe()  # t=1000.1
        # Intervalo normal (<= slack): o progresso acompanha o tempo real
        assert progress.at(clock()) == pytest.approx(1000.1, abs=0.01)

    def test_slack_absorbs_small_gaps(self) -> None:
        clock = FakeClock()
        progress = LoopProgress(monotonic=clock, interval=0.1, slack=0.15)
        progress.observe()  # t=1000.0

        clock.advance(0.12)  # Gap menor que slack
        progress.observe()  # t=1000.12
        # O progresso inclui o gap (menor que slack)
        assert progress.at(clock()) == pytest.approx(1000.12, abs=0.01)

    def test_strict_excludes_gap_over_slack(self) -> None:
        clock = FakeClock()
        progress = LoopProgress(monotonic=clock, interval=0.1, slack=0.15)
        progress.observe()  # t=1000.0

        clock.advance(0.2)  # Gap maior que slack
        progress.observe()  # t=1000.2
        # Com strict=True, o gap maior que slack não conta
        assert progress.at(clock(), strict=True) == pytest.approx(1000.0, abs=0.01)

    def test_large_gap_counts_only_slack(self) -> None:
        clock = FakeClock()
        progress = LoopProgress(monotonic=clock, interval=0.1, slack=0.15)
        progress.observe()  # t=1000.0

        clock.advance(1.0)  # Gap grande (laço parado)
        progress.observe()  # t=1001.0
        # Só o slack conta como progresso
        expected = 1000.0 + SLACK_SECONDS
        assert progress.at(clock()) == pytest.approx(expected, abs=0.01)

    def test_strict_excludes_large_gap_entirely(self) -> None:
        clock = FakeClock()
        progress = LoopProgress(monotonic=clock, interval=0.1, slack=0.15)
        progress.observe()  # t=1000.0

        clock.advance(1.0)  # Gap grande
        progress.observe()  # t=1001.0
        # Com strict, o gap grande não conta nada
        assert progress.at(clock(), strict=True) == pytest.approx(1000.0, abs=0.01)

    def test_elapsed_since_small_gap(self) -> None:
        clock = FakeClock()
        progress = LoopProgress(monotonic=clock, interval=0.1, slack=0.15)
        progress.observe()  # t=1000.0

        clock.advance(0.1)  # Gap <= slack
        progress.observe()  # t=1000.1
        elapsed = progress.elapsed_since(1000.0)
        assert elapsed == pytest.approx(0.1, abs=0.01)

    def test_elapsed_since_large_gap(self) -> None:
        clock = FakeClock()
        progress = LoopProgress(monotonic=clock, interval=0.1, slack=0.15)
        progress.observe()  # t=1000.0

        clock.advance(0.5)  # Gap > slack
        progress.observe()  # t=1000.5
        # elapsed_since desconta a parada (só conta slack)
        elapsed = progress.elapsed_since(1000.0)
        assert elapsed == pytest.approx(SLACK_SECONDS, abs=0.01)

    def test_elapsed_since_strict_excludes_large_gap(self) -> None:
        clock = FakeClock()
        progress = LoopProgress(monotonic=clock, interval=0.1, slack=0.15)
        progress.observe()  # t=1000.0

        clock.advance(0.5)  # Gap > slack
        progress.observe()  # t=1000.5
        # Com strict, o gap não conta nada
        elapsed = progress.elapsed_since(1000.0, strict=True)
        assert elapsed == pytest.approx(0.0, abs=0.01)

    def test_before_first_sample(self) -> None:
        clock = FakeClock(1000.0)
        progress = LoopProgress(monotonic=clock)
        # Sem amostras, at() retorna o próprio momento
        assert progress.at(999.0) == 999.0
        assert progress.at(1001.0) == 1001.0

    def test_history_limit(self) -> None:
        clock = FakeClock()
        progress = LoopProgress(monotonic=clock, interval=0.1, slack=0.15)

        # Gera mais amostras que o limite
        for _ in range(HISTORY + 10):
            progress.observe()
            clock.advance(0.1)

        # Deve manter apenas HISTORY amostras
        assert len(progress._samples) == HISTORY

    def test_moment_between_samples(self) -> None:
        clock = FakeClock(1000.0)
        progress = LoopProgress(monotonic=clock, interval=0.1, slack=0.15)
        progress.observe()  # t=1000.0
        clock.advance(0.1)
        progress.observe()  # t=1000.1

        # Momento entre as duas amostras
        at_mid = progress.at(1000.05)
        # Deve interpolar linearmente
        assert at_mid == pytest.approx(1000.05, abs=0.01)

    def test_moment_after_last_sample(self) -> None:
        clock = FakeClock(1000.0)
        progress = LoopProgress(monotonic=clock, interval=0.1, slack=0.15)
        progress.observe()  # t=1000.0

        # Momento no futuro (depois da última amostra)
        at_future = progress.at(1000.5)
        # Sem parada conhecida, acompanha o tempo real
        assert at_future == pytest.approx(1000.5, abs=0.01)

    def test_elapsed_since_before_first_sample(self) -> None:
        clock = FakeClock(1000.0)
        progress = LoopProgress(monotonic=clock)
        # Sem amostras, at() retorna o próprio momento, então elapsed_since = now - moment
        assert progress.elapsed_since(999.0) == pytest.approx(1.0, abs=0.01)

    def test_custom_interval_and_slack(self) -> None:
        clock = FakeClock()
        progress = LoopProgress(monotonic=clock, interval=0.5, slack=0.5)
        progress.observe()  # t=1000.0

        clock.advance(0.4)  # Gap menor que slack
        progress.observe()  # t=1000.4
        assert progress.at(clock()) == pytest.approx(1000.4, abs=0.01)

    def test_zero_interval_edge_case(self) -> None:
        clock = FakeClock()
        progress = LoopProgress(monotonic=clock, interval=0.0, slack=0.15)
        progress.observe()  # t=1000.0

        clock.advance(0.2)  # Gap > slack
        progress.observe()  # t=1000.2
        # Intervalo zero: gap > slack conta só o slack
        expected = 1000.0 + SLACK_SECONDS
        assert progress.at(clock()) == pytest.approx(expected, abs=0.01)


class TestLeastElapsed:
    """Menor progresso entre vários laços."""

    def test_minimum_of_two(self) -> None:
        clock1 = FakeClock(1000.0)
        clock2 = FakeClock(1000.0)
        progress1 = LoopProgress(monotonic=clock1, interval=0.1, slack=0.15)
        progress2 = LoopProgress(monotonic=clock2, interval=0.1, slack=0.15)

        progress1.observe()
        progress2.observe()

        clock1.advance(0.5)  # Gap > slack -> só slack conta
        clock2.advance(0.1)  # Gap <= slack -> conta tudo
        progress1.observe()
        progress2.observe()

        least = LeastElapsed(progress1, progress2)
        # progress1: slack (0.15), progress2: 0.1 -> mínimo é 0.1
        elapsed = least(1000.0)
        assert elapsed == pytest.approx(0.1, abs=0.01)

    def test_strict_minimum(self) -> None:
        clock1 = FakeClock(1000.0)
        clock2 = FakeClock(1000.0)
        progress1 = LoopProgress(monotonic=clock1, interval=0.1, slack=0.15)
        progress2 = LoopProgress(monotonic=clock2, interval=0.1, slack=0.15)

        progress1.observe()
        progress2.observe()

        clock1.advance(1.0)  # Gap grande -> 0 no strict
        clock2.advance(0.1)  # Gap <= slack -> conta no strict
        progress1.observe()
        progress2.observe()

        least = LeastElapsed(progress1, progress2)
        # Com strict: progress1 andou 0, progress2 andou 0.1 -> mínimo é 0
        elapsed = least(1000.0, strict=True)
        assert elapsed == pytest.approx(0.0, abs=0.01)

    def test_three_progresses(self) -> None:
        clocks = [FakeClock(1000.0) for _ in range(3)]
        progresses = [LoopProgress(monotonic=c, interval=0.1, slack=0.15) for c in clocks]

        for p in progresses:
            p.observe()

        clocks[0].advance(0.5)  # -> slack
        clocks[1].advance(0.2)  # -> slack (0.2 > 0.15)
        clocks[2].advance(0.1)  # -> 0.1
        for p in progresses:
            p.observe()

        least = LeastElapsed(*progresses)
        # progress0: slack, progress1: slack, progress2: 0.1 -> mínimo é 0.1
        elapsed = least(1000.0)
        assert elapsed == pytest.approx(0.1, abs=0.01)

    def test_empty_least_elapsed_raises_on_call(self) -> None:
        least = LeastElapsed()
        with pytest.raises(ValueError):
            least(1000.0)


class TestConstants:
    """Verifica as constantes exportadas."""

    def test_interval_seconds(self) -> None:
        assert INTERVAL_SECONDS == 0.1

    def test_slack_seconds(self) -> None:
        assert SLACK_SECONDS == 0.15

    def test_history(self) -> None:
        assert HISTORY == 256