"""O acompanhamento do volume da Samsung sozinho: sem driver, sem canal e sem rede."""

from uniover_agent.adapters.tv_samsung_volume_follow import (
    SAMSUNG_VOLUME_FOLLOW_SECONDS,
    SAMSUNG_VOLUME_FOLLOW_UP_SECONDS,
    SAMSUNG_VOLUME_FOLLOW_WINDOW_SECONDS,
    SamsungVolumeFollow,
)

RETRY_SECONDS = 7.0
WINDOW_READS = int(SAMSUNG_VOLUME_FOLLOW_WINDOW_SECONDS / SAMSUNG_VOLUME_FOLLOW_SECONDS)


class Reader:
    """O leitor UPnP de mentira: responde `level` e desiste depois de `tries` falhas seguidas."""

    def __init__(self, level: int | None, *, tries: int = 3) -> None:
        self.level = level
        self.tries = tries
        self.moves = True
        self.asked = 0
        self.settled: list[bool] = []
        self.reason = "sem resposta"

    @property
    def exhausted(self) -> bool:
        return self.level is None and self.asked >= self.tries

    @property
    def retry_in(self) -> float | None:
        return None if self.exhausted else RETRY_SECONDS

    async def read(self) -> int | None:
        self.asked += 1
        return self.level

    def follows_keys(self, level: int, *, settled: bool) -> bool:
        self.settled.append(settled)
        return self.moves


class Follow:
    """O acompanhamento com o que ele avisou e quanto esperou."""

    def __init__(self, reader: Reader) -> None:
        self.connected = True
        self.close_after: int | None = None
        self.waits: list[float] = []
        self.levels: list[int] = []
        self.unknown: list[str] = []
        self.follow = SamsungVolumeFollow(
            reader, self.sleep, connected=lambda: self.connected, on_unknown=self.unknown.append
        )
        self.follow.on_level(self.levels.append)

    async def sleep(self, seconds: float) -> None:
        self.waits.append(seconds)
        if self.close_after is not None and len(self.waits) >= self.close_after:
            self.connected = False


async def test_a_known_volume_is_followed_only_during_the_use_window() -> None:
    reader = Reader(17)
    tv = Follow(reader)
    assert await tv.follow.read() == 17
    tv.follow.used()
    await tv.follow.run()
    # A leitura da sessão dispensa a primeira; a última espera só descobre que o uso acabou.
    assert tv.levels == [17] * (WINDOW_READS - 1)
    assert tv.waits == [SAMSUNG_VOLUME_FOLLOW_UP_SECONDS] + [SAMSUNG_VOLUME_FOLLOW_SECONDS] * (
        WINDOW_READS
    )
    assert reader.settled == [True] + [False] * (WINDOW_READS - 1)


async def test_a_tv_seen_off_ends_the_use_window() -> None:
    reader = Reader(17)
    tv = Follow(reader)
    await tv.follow.read()
    tv.follow.used()
    tv.follow.tv_off()
    await tv.follow.run()
    assert reader.asked == 1
    assert tv.levels == []


async def test_a_missing_volume_is_retried_until_the_reader_gives_up() -> None:
    reader = Reader(None)
    tv = Follow(reader)
    await tv.follow.run()
    assert tv.waits == [SAMSUNG_VOLUME_FOLLOW_UP_SECONDS, RETRY_SECONDS, RETRY_SECONDS]
    assert reader.asked == 3
    assert tv.levels == []


async def test_each_disappearance_of_the_volume_is_told_once() -> None:
    reader = Reader(None, tries=1)
    tv = Follow(reader)
    await tv.follow.read()
    await tv.follow.read()
    assert tv.unknown == ["sem resposta"]
    reader.level = 17
    await tv.follow.read()
    reader.level = None
    await tv.follow.read()
    assert tv.unknown == ["sem resposta"] * 2


async def test_a_closed_channel_stops_the_follow_up_before_the_next_read() -> None:
    reader = Reader(17)
    tv = Follow(reader)
    tv.close_after = 1
    await tv.follow.run()
    assert reader.asked == 0


async def test_a_new_session_reads_again_without_any_use() -> None:
    reader = Reader(17)
    tv = Follow(reader)
    await tv.follow.run()
    tv.follow.opened()
    await tv.follow.run()
    assert tv.levels == [17, 17]


async def test_a_number_that_ignores_the_keys_is_not_shown() -> None:
    reader = Reader(17)
    reader.moves = False
    tv = Follow(reader)
    assert await tv.follow.read() is None
    tv.follow.used()
    await tv.follow.run()
    assert tv.levels == []
    assert tv.unknown == []
