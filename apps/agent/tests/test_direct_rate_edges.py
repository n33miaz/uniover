"""Casos de borda dos limites de taxa do canal direto (`Rate` e `Bucket`)."""

from uniover_agent.core.pc.direct_rate import Bucket, Rate

# ---------- Rate (janela fixa) ----------


def test_rate_window_does_not_roll_just_before_one_second() -> None:
    window = Rate(2)
    assert window.allow(0.0, 2)
    assert not window.can(0.999)


def test_rate_window_rolls_exactly_at_one_second() -> None:
    window = Rate(2)
    assert window.allow(0.0, 2)
    assert window.allow(1.0, 2), "no instante 1.0 a janela já virou"


def test_rate_new_window_starts_at_the_moment_it_rolled() -> None:
    window = Rate(1)
    assert window.allow(0.0)
    assert window.allow(1.5)  # nova janela começa em 1.5, não em 1.0
    assert not window.can(2.4), "ainda dentro da janela iniciada em 1.5"
    assert window.can(2.5)


def test_rate_can_does_not_charge() -> None:
    window = Rate(1)
    for _ in range(5):
        assert window.can(0.0)
    assert window.allow(0.0)
    assert not window.allow(0.0)


def test_rate_zero_cost_is_allowed_even_when_the_window_is_full() -> None:
    window = Rate(3)
    assert window.allow(0.0, 3)
    assert window.allow(0.0, 0)
    assert not window.allow(0.0, 1)


def test_rate_zero_limit_refuses_everything_but_free_messages() -> None:
    window = Rate(0)
    assert not window.allow(0.0)
    assert not window.allow(5.0)
    assert window.allow(5.0, 0)


def test_rate_cost_above_the_limit_is_never_allowed() -> None:
    window = Rate(5)
    assert not window.allow(0.0, 6)
    assert not window.allow(10.0, 6), "nem numa janela vazia"
    assert window.allow(10.0, 5)


def test_rate_charge_without_can_can_exceed_the_limit() -> None:
    window = Rate(2)
    window.charge(0.0, 5)  # cobrança direta não consulta o teto
    assert not window.can(0.5, 1)
    assert window.can(1.0, 2), "a virada da janela zera o que passou do teto"


def test_rate_clock_going_backwards_keeps_the_current_window() -> None:
    window = Rate(1)
    assert window.allow(10.0)
    assert not window.allow(9.0), "relógio voltou: segue a mesma janela"
    assert not window.allow(10.5)
    assert window.allow(11.0)


def test_rate_starts_a_window_at_time_zero_without_rolling_early() -> None:
    window = Rate(1)
    assert window.allow(0.0)
    assert not window.allow(0.5)


def test_rate_large_jump_in_time_rolls_only_once() -> None:
    window = Rate(2)
    assert window.allow(0.0, 2)
    assert window.allow(1e9, 2)
    assert not window.allow(1e9, 1)


# ---------- Bucket (balde contínuo) ----------


def test_bucket_starts_full_whatever_the_first_timestamp() -> None:
    bucket = Bucket(rate=10, burst=5)
    assert bucket.allow(1234.5, 5)
    assert not bucket.allow(1234.5, 1)


def test_bucket_cost_above_burst_is_never_allowed() -> None:
    bucket = Bucket(rate=100, burst=10)
    assert not bucket.allow(0.0, 11)
    assert not bucket.allow(1000.0, 11), "nem depois de muito tempo"
    assert bucket.allow(1000.0, 10)


def test_bucket_zero_cost_is_allowed_when_empty() -> None:
    bucket = Bucket(rate=1, burst=3)
    assert bucket.allow(0.0, 3)
    assert bucket.allow(0.0, 0)
    assert not bucket.allow(0.0, 1)


def test_bucket_can_does_not_spend_tokens() -> None:
    bucket = Bucket(rate=1, burst=2)
    for _ in range(5):
        assert bucket.can(0.0, 2)
    assert bucket.allow(0.0, 2)
    assert not bucket.can(0.0, 1)


def test_bucket_charge_without_can_clamps_at_zero() -> None:
    bucket = Bucket(rate=10, burst=5)
    bucket.charge(0.0, 50)  # mais do que há: o saldo para em zero, não fica negativo
    assert not bucket.can(0.0, 1)
    assert bucket.can(0.1, 1), "0,1 s a 10/s devolve exatamente 1"
    assert not bucket.can(0.1, 2)


def test_bucket_refills_fractionally() -> None:
    bucket = Bucket(rate=100, burst=10)
    assert bucket.allow(0.0, 10)
    assert not bucket.allow(0.005, 1), "meio token ainda não paga 1"
    assert bucket.allow(0.01, 1), "0,5 + 0,5 = 1"


def test_bucket_zero_rate_never_refills() -> None:
    bucket = Bucket(rate=0, burst=2)
    assert bucket.allow(0.0, 2)
    assert not bucket.allow(1e6, 1)


def test_bucket_zero_burst_allows_only_free_messages() -> None:
    bucket = Bucket(rate=100, burst=0)
    assert not bucket.allow(0.0, 1)
    assert not bucket.allow(100.0, 1), "o teto é 0, então nada se acumula"
    assert bucket.allow(100.0, 0)


def test_bucket_clock_going_backwards_neither_refills_nor_rewinds() -> None:
    bucket = Bucket(rate=10, burst=10)
    assert bucket.allow(5.0, 10)
    assert not bucket.allow(1.0, 1), "relógio voltou: nada devolvido"
    # A referência continua em 5.0: só o que passa dali conta.
    assert not bucket.allow(5.05, 1)
    assert bucket.allow(5.2, 1)


def test_bucket_same_timestamp_does_not_refill() -> None:
    bucket = Bucket(rate=100, burst=4)
    assert bucket.allow(3.0, 4)
    assert not bucket.allow(3.0, 1)
    assert not bucket.allow(3.0, 1)


def test_bucket_partial_drain_refills_only_up_to_burst() -> None:
    bucket = Bucket(rate=10, burst=10)
    assert bucket.allow(0.0, 4)
    assert bucket.allow(100.0, 10)
    assert not bucket.allow(100.0, 1), "o excesso acumulado não passa do teto"


def test_bucket_exact_boundary_cost_equals_tokens() -> None:
    bucket = Bucket(rate=1, burst=3)
    assert bucket.allow(0.0, 2)
    assert bucket.allow(0.0, 1), "saldo exatamente igual ao peso cabe"
    assert not bucket.allow(0.0, 1)
