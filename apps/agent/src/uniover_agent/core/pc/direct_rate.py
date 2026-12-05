"""Limites de taxa do canal direto: janela fixa por segundo e balde contínuo."""


class Rate:
    """Teto por segundo (janela fixa): passou, a mensagem é descartada. `cost` é o peso dela.

    Só o que passa é cobrado: a mensagem recusada não gasta a janela (senão uma recusa tiraria a
    vaga da seguinte, que caberia).
    """

    def __init__(self, limit: int) -> None:
        self._limit = limit
        self._start = 0.0
        self._count = 0

    def _roll(self, now: float) -> None:
        if now - self._start >= 1.0:
            self._start = now
            self._count = 0

    def can(self, now: float, cost: int = 1) -> bool:
        self._roll(now)
        return self._count + cost <= self._limit

    def charge(self, now: float, cost: int = 1) -> None:
        self._roll(now)
        self._count += cost

    def allow(self, now: float, cost: int = 1) -> bool:
        if not self.can(now, cost):
            return False
        self.charge(now, cost)
        return True


class Bucket:
    """Balde contínuo: enche `rate` por segundo até `burst`, e cada mensagem tira o peso dela.

    Serve às teclas apertadas: o pedido mais pesado que o contrato aceita (apagar 200 e apertar a
    tecla do fim) cabe sempre num balde cheio, então nenhum pedido válido é recusado só por ser
    grande; o que passa da média é que espera. A mensagem recusada não gasta nada.
    """

    def __init__(self, rate: int, burst: int) -> None:
        self._rate = rate
        self._burst = burst
        self._tokens = float(burst)
        self._at: float | None = None

    def _fill(self, now: float) -> None:
        if self._at is not None and now > self._at:
            self._tokens = min(float(self._burst), self._tokens + (now - self._at) * self._rate)
        self._at = now if self._at is None else max(self._at, now)

    def can(self, now: float, cost: int = 1) -> bool:
        self._fill(now)
        return self._tokens >= cost

    def charge(self, now: float, cost: int = 1) -> None:
        self._fill(now)
        self._tokens = max(0.0, self._tokens - cost)

    def allow(self, now: float, cost: int = 1) -> bool:
        if not self.can(now, cost):
            return False
        self.charge(now, cost)
        return True
