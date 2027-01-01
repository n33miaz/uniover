"""Digitação por teclas do controle, e ordem entre canais.

Nada aqui fala com uma TV: o controle e o ADB são dublês, e o relógio é o falso (`FakeClock`), que
só anda quando o teste manda.
"""

import asyncio
from collections.abc import Callable

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTvAdb, FakeTvRemote
from uniover_agent.adapters.tv_remote_v2 import EDIT_KEY_CODES, KEY_CODES
from uniover_agent.core import (
    Command,
    ResultStatus,
    TextReconciler,
    TvSessionError,
    TvSessionManager,
    tv_text_handler,
)
from uniover_agent.core.tv.text_edit import FIELD_IDLE_SECONDS, TYPING_KEYS, typing_keys
from uniover_agent.ports import (
    TextFieldStatus,
    TvSendUncertain,
    TvUnreachable,
)

Events = list[tuple[str, str]]


class Rig:
    """Sessão com TV falsa e ADB falso, os dois gravando na mesma lista de eventos (a ordem)."""

    def __init__(self, *, keys: bool, adb: bool = False, key_pause: float = 0.0) -> None:
        self.events: Events = []
        self.clock = FakeClock()
        self.remote = FakeTvRemote(self.events)
        self.adb = FakeTvAdb(events=self.events)
        self.session = TvSessionManager(self.clock, self.remote)
        self.editor = TextReconciler(
            self.session,
            monotonic=self.clock.monotonic,
            keys=keys,
            key_pause_seconds=key_pause,
            sleep=self.clock.sleep,
        )
        if adb:
            self.editor.use_adb(self.adb)


# --- que caracteres têm tecla -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "keys"),
    [
        ("abc", ["TYPE_A", "TYPE_B", "TYPE_C"]),
        ("a1 b", ["TYPE_A", "NUM_1", "TYPE_SPACE", "TYPE_B"]),
        ("a.b,c-d/e", ["TYPE_A", "TYPE_PERIOD", "TYPE_B", "TYPE_COMMA", "TYPE_C"]),
    ],
)
def test_typing_keys_maps_each_character_to_one_key_in_order(text: str, keys: list[str]) -> None:
    mapped = typing_keys(text)
    assert mapped is not None
    assert len(mapped) == len(text)
    assert mapped[: len(keys)] == keys


@pytest.mark.parametrize(
    "text",
    [
        "",  # nada a digitar
        "Abc",  # maiúscula precisa de SHIFT
        "a_b",  # `_` precisa de SHIFT
        "a@b",  # símbolo que depende do mapa de teclas da TV
        "ação",  # acento
        "oi 😀",  # emoji
        "50%",  # símbolo
        "a\tb",  # controle
    ],
)
def test_one_character_without_a_safe_key_sends_the_whole_text_to_the_fallback(text: str) -> None:
    assert typing_keys(text) is None


def test_every_key_the_core_uses_exists_in_the_adapter_and_means_the_same_character() -> None:
    known = {**KEY_CODES, **EDIT_KEY_CODES}
    assert set(TYPING_KEYS.values()) <= set(known)
    # Duas letras nunca dividem a mesma tecla.
    assert len(set(TYPING_KEYS.values())) == len(TYPING_KEYS)
    for char, key in TYPING_KEYS.items():
        expected = {
            " ": "KEYCODE_SPACE",
            ".": "KEYCODE_PERIOD",
            ",": "KEYCODE_COMMA",
            "-": "KEYCODE_MINUS",
            "/": "KEYCODE_SLASH",
        }.get(char, f"KEYCODE_{char.upper()}")
        assert known[key] == expected, char


def test_digits_reuse_the_numeric_keys_of_the_contract() -> None:
    assert [TYPING_KEYS[str(digit)] for digit in range(10)] == [f"NUM_{d}" for d in range(10)]


# --- falha no meio ------------------------------------------------------------------------------


class DropsAfter(FakeTvRemote):
    """O canal cai depois de `limit` teclas (e continua caído na tentativa de reabrir)."""

    def __init__(self, limit: int) -> None:
        super().__init__()
        self.limit = limit

    async def send_key(
        self, key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        if len(self.keys) >= self.limit:
            raise TvUnreachable("caiu")
        await super().send_key(key, direction, before_send=before_send)


async def test_last_text_stops_at_the_last_key_that_went_when_the_channel_drops_mid_word() -> None:
    clock = FakeClock()
    remote = DropsAfter(2)
    session = TvSessionManager(clock, remote, backoff=())
    editor = TextReconciler(session, monotonic=clock.monotonic, keys=True)
    with pytest.raises(TvSessionError):
        await editor.set_text("abcd")
    # "a" e "b" foram; o campo tem "ab" e é isso que o agente guarda.
    assert editor.last_text == "ab"
    assert remote.keys == ["TYPE_A", "TYPE_B"]
    # A volta digita só o que faltava: nada duplicado.
    remote.limit = 99
    await editor.set_text("abcd")
    assert remote.keys == ["TYPE_A", "TYPE_B", "TYPE_C", "TYPE_D"]
    assert editor.last_text == "abcd"


class ForgetsTheKey(FakeTvRemote):
    """Adaptador de tabelas fora de sincronia: não conhece a tecla e cita o caractere no erro."""

    async def send_key(
        self, key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        if key.startswith("TYPE_"):
            raise ValueError(f"tecla desconhecida: {key}")
        await super().send_key(key, direction, before_send=before_send)


async def test_unknown_key_falls_back_to_adb() -> None:
    clock = FakeClock()
    adb = FakeTvAdb()
    editor = TextReconciler(
        TvSessionManager(clock, ForgetsTheKey()), monotonic=clock.monotonic, keys=True
    )
    editor.use_adb(adb)
    await editor.set_text("x")
    assert adb.typed == ["x"]
    assert editor.last_text == "x"


async def test_remote_failure_before_any_key_falls_back_to_adb_for_the_whole_text() -> None:
    clock = FakeClock()
    remote = DropsAfter(0)
    adb = FakeTvAdb()
    session = TvSessionManager(clock, remote, backoff=())
    editor = TextReconciler(session, monotonic=clock.monotonic, keys=True, sleep=clock.sleep)
    editor.use_adb(adb)
    await editor.set_text("abcd")
    assert remote.keys == []
    assert adb.typed == ["abcd"]
    assert editor.last_text == "abcd"


class FieldRemote(FakeTvRemote):
    """O campo da TV de verdade: `DEL` apaga, letra insere; perde as teclas de `lose` (pacote que
    ficou no socket quando ele caiu) e o socket cai na tecla `fail_on` enquanto ela estiver
    marcada. Com `editor`, ecoa o campo a cada tecla aplicada (como a TV faz)."""

    def __init__(self, *, lose: set[str], fail_on: str | None) -> None:
        super().__init__()
        self.field = ""
        self.lose = set(lose)
        self.fail_on = fail_on
        self.editor: TextReconciler | None = None

    async def send_key(
        self, key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        if key == self.fail_on:
            raise TvUnreachable("caiu")
        await super().send_key(key, direction, before_send=before_send)
        if key in self.lose:
            self.lose.discard(key)
            return
        if key == "DEL":
            self.field = self.field[:-1]
        elif key.startswith("TYPE_"):
            self.field += key.removeprefix("TYPE_").lower()
        if self.editor is not None:
            self.editor.observe_field(TextFieldStatus(self.field, 0, 0, "", counter=1))


class FieldAdb(FakeTvAdb):
    def __init__(self, remote: FieldRemote) -> None:
        super().__init__()
        self.remote = remote

    async def input_text(self, text: str, *, before_send: Callable[[], None] | None = None) -> None:
        if before_send is not None:
            before_send()
        await super().input_text(text)
        self.remote.field += text


def field_rig(remote: FieldRemote) -> tuple[TextReconciler, FieldAdb]:
    clock = FakeClock()
    adb = FieldAdb(remote)
    session = TvSessionManager(clock, remote, backoff=())
    editor = TextReconciler(session, monotonic=clock.monotonic, keys=True, sleep=clock.sleep)
    editor.use_adb(adb)
    return editor, adb


@pytest.mark.parametrize("change_app", [False, True])
async def test_edit_preserves_the_new_field_when_focus_changes_during_wake(
    change_app: bool,
) -> None:
    remote = FieldRemote(lose=set(), fail_on=None)
    clock = FakeClock()
    session = TvSessionManager(clock, remote, backoff=())
    editor = TextReconciler(session, monotonic=clock.monotonic, keys=True, sleep=clock.sleep)
    adb = FieldAdb(remote)
    editor.use_adb(adb)
    session.on_session_opening(editor.forget_session)
    remote.on_app(editor.observe_app)
    remote.on_text_field(editor.observe_field)
    remote.push_app("app.um")
    remote.field = "matrix"
    remote.push_text_field(TextFieldStatus(remote.field, 6, 6, "", counter=1))

    def switch_field() -> None:
        if change_app:
            remote.push_app("app.dois")
        remote.field = "dono"
        counter = 1 if change_app else 2
        remote.push_text_field(TextFieldStatus(remote.field, 4, 4, "", counter=counter))

    remote.on_connect = switch_field
    with pytest.raises(TvSessionError) as caught:
        await editor.set_text("mate")
    assert caught.value.code == "text_resync_abandoned"
    assert remote.field == editor.last_text == "dono"
    assert remote.keys == remote.texts == adb.typed == []

    await editor.set_text("dono!")
    assert remote.field == "dono!"
    assert adb.typed == ["!"]


class FocusMovesThenDropsRemote(FieldRemote):
    """No segundo `DEL` o foco vai para o campo do dono, o relato do campo novo chega e o socket
    cai antes de aplicar a tecla: a sessão reabre e a TV não repete o relato do campo."""

    def __init__(self) -> None:
        super().__init__(lose=set(), fail_on=None)
        self.dels = 0

    async def send_key(
        self, key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        if key == "DEL":
            self.dels += 1
            if self.dels == 2:
                self.field = "dono"
                self.push_text_field(TextFieldStatus(self.field, 4, 4, "", counter=2))
                self._connected = False
                raise TvUnreachable("caiu")
        await super().send_key(key, direction, before_send=before_send)


async def test_a_new_field_report_dropped_by_a_reconnect_still_stops_the_old_plan() -> None:
    remote = FocusMovesThenDropsRemote()
    clock = FakeClock()
    session = TvSessionManager(clock, remote, backoff=())
    editor = TextReconciler(session, monotonic=clock.monotonic, keys=True, sleep=clock.sleep)
    editor.use_adb(FieldAdb(remote))
    session.on_session_opening(editor.forget_session)
    remote.on_app(editor.observe_app)
    remote.on_text_field(editor.observe_field)
    await session.wake()
    remote.push_app("app.um")
    remote.field = "matrix"
    remote.push_text_field(TextFieldStatus(remote.field, 6, 6, "", counter=1))
    connects = remote.connects

    with pytest.raises(TvSessionError) as caught:
        await editor.set_text("mat")
    assert caught.value.code == "text_resync_abandoned"
    assert remote.connects == connects + 1  # a sessão reabriu no meio da edição
    assert remote.field == "dono"  # o plano do campo antigo não chegou ao campo novo
    assert remote.keys == ["DEL"]

    # Sem relato fresco do campo novo, o comando seguinte não apaga nada do dono: na dúvida, sobra.
    await editor.set_text("mat")
    assert remote.field == "donomat"
    assert remote.keys == ["DEL", "TYPE_M", "TYPE_A", "TYPE_T"]  # nenhum `DEL` no campo do dono


class SameFieldDropRemote(FieldRemote):
    """A cada abertura a TV repete o relato do mesmo campo; o socket cai uma vez no segundo `DEL`,
    antes de aplicá-lo, sem nenhuma troca de foco."""

    def __init__(self) -> None:
        super().__init__(lose=set(), fail_on=None)
        self.dels = 0
        self.on_connect = lambda: self.push_text_field(
            TextFieldStatus(self.field, len(self.field), len(self.field), "", counter=1)
        )

    async def send_key(
        self, key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        if key == "DEL":
            self.dels += 1
            if self.dels == 2:
                self._connected = False
                raise TvUnreachable("caiu")
        await super().send_key(key, direction, before_send=before_send)


async def test_a_reconnect_that_reports_the_same_field_lets_the_edit_finish() -> None:
    remote = SameFieldDropRemote()
    clock = FakeClock()
    session = TvSessionManager(clock, remote, backoff=())
    editor = TextReconciler(session, monotonic=clock.monotonic, keys=True, sleep=clock.sleep)
    editor.use_adb(FieldAdb(remote))
    session.on_session_opening(editor.forget_session)
    remote.on_app(editor.observe_app)
    remote.on_text_field(editor.observe_field)
    remote.push_app("app.um")
    remote.field = "matrix"
    remote.push_text_field(TextFieldStatus(remote.field, 6, 6, "", counter=1))

    # A abertura da própria edição e a reabertura no meio dela repetem o campo do plano.
    await editor.set_text("mat")
    assert remote.connects == 2
    assert remote.field == editor.last_text == "mat"
    assert remote.keys == ["DEL", "DEL", "DEL"]


async def test_a_lost_key_before_the_drop_is_never_completed_by_adb_as_if_it_went() -> None:
    # "b" ficou no socket que caiu e "c" é a primeira tecla a falhar: a TV tem só "a".
    remote = FieldRemote(lose={"TYPE_B"}, fail_on="TYPE_C")
    editor, adb = field_rig(remote)
    editor.observe_field(TextFieldStatus("", 0, 0, "", counter=1))
    with pytest.raises(TvSessionError):
        await editor.set_text("abcd")
    # Nada de "cd" pelo ADB (a TV ficaria com "acd" e o agente acharia "abcd").
    assert adb.typed == []
    assert remote.field == "a"
    assert editor.last_text == ""

    # Com o socket de volta, o próximo texto (o app manda sempre o campo inteiro) refaz o campo.
    remote.fail_on = None
    await editor.set_text("abcd")
    assert remote.field == "abcd"
    assert editor.last_text == "abcd"


@pytest.mark.parametrize("delete_applied", [False, True])
async def test_socket_drop_after_delete_recovers_on_the_next_edit(delete_applied: bool) -> None:
    remote = FieldRemote(lose=set() if delete_applied else {"DEL"}, fail_on=None)
    editor, adb = field_rig(remote)
    editor.observe_field(TextFieldStatus("", 0, 0, "", counter=1))
    await editor.set_text("abc")
    remote.fail_on = "TYPE_D"

    with pytest.raises(TvSessionError):
        await editor.set_text("abd")

    assert adb.typed == []
    assert editor.last_text == "abc"
    assert remote.field == ("ab" if delete_applied else "abc")

    editor.forget_field()
    if delete_applied:
        editor.observe_field(TextFieldStatus("ab", 0, 0, "", counter=1))
    remote.fail_on = None
    remote.keys.clear()
    await editor.set_text("abd")

    assert remote.field == editor.last_text == "abd"
    assert remote.keys.count("DEL") == (0 if delete_applied else 3)


async def test_a_drop_while_retyping_keeps_the_unconfirmed_resync_deletes_in_doubt() -> None:
    remote = FieldRemote(lose={"DEL"}, fail_on=None)
    editor, _ = field_rig(remote)
    editor.observe_field(TextFieldStatus("", 0, 0, "", counter=1))
    await editor.set_text("abc")
    remote.fail_on = "TYPE_D"
    with pytest.raises(TvSessionError):
        await editor.set_text("abd")
    assert remote.field == "abc"

    # O refazer apaga três, mas um `DEL` fica no socket e a primeira letra cai: a TV tem "a".
    remote.lose = {"DEL"}
    remote.fail_on = "TYPE_A"
    with pytest.raises(TvSessionError):
        await editor.set_text("abd")
    assert remote.field == "a"

    # Sem eco, o próximo texto refaz de novo em vez de acrescentar ao "a" que sobrou.
    remote.fail_on = None
    await editor.set_text("abd")
    assert remote.field == editor.last_text == "abd"


class StaleEchoRemote(FieldRemote):
    """Entrega, na tecla `trigger`, um eco atrasado com `stale` (como a TV faz com ecos velhos)."""

    def __init__(self) -> None:
        super().__init__(lose=set(), fail_on=None)
        self.stale: str | None = None
        self.trigger = "DEL"
        self.target: TextReconciler | None = None

    async def send_key(
        self, key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        await super().send_key(key, direction, before_send=before_send)
        if key == self.trigger and self.stale is not None and self.target is not None:
            self.target.observe_field(TextFieldStatus(self.stale, 0, 0, "", counter=1))
            self.stale = None


@pytest.mark.parametrize("trigger", ["DEL", "TYPE_H"])
async def test_an_old_echo_never_proves_the_keys_of_a_resync(trigger: str) -> None:
    remote = StaleEchoRemote()
    editor, adb = field_rig(remote)
    remote.target = editor
    editor.observe_field(TextFieldStatus("", 0, 0, "", counter=1))
    await editor.set_text("hel")
    remote.lose, remote.fail_on = {"DEL"}, "TYPE_X"
    with pytest.raises(TvSessionError):
        await editor.set_text("hex")
    assert remote.field == "hel"

    # No refazer chega um eco velho igual ao prefixo; o "e" fica no socket e o "l" cai.
    remote.stale, remote.trigger = "he", trigger
    remote.lose, remote.fail_on = {"TYPE_E"}, "TYPE_L"
    with pytest.raises(TvSessionError):
        await editor.set_text("hello")
    assert adb.typed == []  # o ADB não completa por cima do "h" sem prova

    remote.fail_on = None
    await editor.set_text("hello")
    assert remote.field == editor.last_text == "hello"


async def test_a_doubt_is_dropped_when_another_field_reports_after_a_reconnect() -> None:
    remote = FieldRemote(lose={"DEL"}, fail_on=None)
    editor, _ = field_rig(remote)
    editor.observe_field(TextFieldStatus("", 0, 0, "", counter=1))
    await editor.set_text("abc")
    remote.fail_on = "TYPE_D"
    with pytest.raises(TvSessionError):
        await editor.set_text("abd")

    # Reconectou e o foco está em outro campo do mesmo app, com texto que o agente não digitou.
    editor.forget_field()
    remote.field = "xyz"
    editor.observe_field(TextFieldStatus("xyz", 0, 0, "", counter=2))
    remote.fail_on = None
    remote.keys.clear()
    await editor.set_text("xyzw")

    assert "DEL" not in remote.keys
    assert remote.field == editor.last_text == "xyzw"


async def test_without_field_reports_a_doubt_ends_with_the_field_idle_pause() -> None:
    clock = FakeClock()
    remote = FieldRemote(lose={"DEL"}, fail_on=None)
    session = TvSessionManager(clock, remote, backoff=())
    editor = TextReconciler(session, monotonic=clock.monotonic, keys=True, sleep=clock.sleep)
    editor.use_adb(FieldAdb(remote))
    await editor.set_text("abc")
    remote.fail_on = "TYPE_D"
    with pytest.raises(TvSessionError):
        await editor.set_text("abd")

    # Muito depois, um texto sem relação: é outro campo, e nada se apaga nele.
    clock.advance(FIELD_IDLE_SECONDS + 1)
    remote.field = ""
    remote.fail_on = None
    remote.keys.clear()
    await editor.set_text("qq")

    assert "DEL" not in remote.keys
    assert remote.field == editor.last_text == "qq"


# Como o `send_text` falha: antes de enviar (nada saiu), já dentro do envio sem o trecho chegar,
# ou já dentro do envio com o trecho no campo (só a confirmação se perdeu).
BEFORE_SEND = "antes"
LOST_IN_SEND = "perdido"
DELIVERED_IN_SEND = "entregue"


class TextDropRemote(FieldRemote):
    """O `send_text` falha do jeito de `fail_text` (`None`: funciona e o texto entra no campo).

    O trecho entregue entra uma vez só, mesmo com a nova tentativa da sessão, que cai de novo. Com
    `drop_deletes`, todo `DEL` fica no socket que caiu. Com `editor`, a TV ecoa o campo."""

    def __init__(self) -> None:
        super().__init__(lose=set(), fail_on=None)
        self.fail_text: str | None = None
        self.drop_deletes = False

    async def send_key(
        self, key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        if self.drop_deletes and key == "DEL":
            self.lose.add(key)
        await super().send_key(key, direction, before_send=before_send)

    async def send_text(self, text: str, *, before_send: Callable[[], None] | None = None) -> None:
        await super().send_text(text, before_send=before_send)
        failure = self.fail_text
        if failure == BEFORE_SEND:
            raise TvUnreachable("a conexão não está aberta")
        if failure in {None, DELIVERED_IN_SEND}:
            self.field += text
            if self.editor is not None:
                self.editor.observe_field(TextFieldStatus(self.field, 0, 0, "", counter=1))
        if failure is not None:
            if failure == DELIVERED_IN_SEND:
                self.fail_text = LOST_IN_SEND  # a nova tentativa da sessão não entrega de novo
            raise TvSendUncertain("caiu no envio")


async def typed_abc(remote: TextDropRemote, *, field_reported: bool = True) -> TextReconciler:
    editor, _ = field_rig(remote)
    if field_reported:
        editor.observe_field(TextFieldStatus(remote.field, 0, 0, "", counter=1))
    await editor.set_text("abc")
    return editor


@pytest.mark.parametrize("failure", [BEFORE_SEND, LOST_IN_SEND, DELIVERED_IN_SEND])
@pytest.mark.parametrize("delete_applied", [False, True])
async def test_a_failed_remote_text_counts_in_how_much_the_next_edit_may_erase(
    delete_applied: bool, failure: str
) -> None:
    # "é" não tem tecla nem vai pelo ADB: depois do `DEL` do "c", segue pelo `send_text`, que cai.
    remote = TextDropRemote()
    editor = await typed_abc(remote)
    remote.drop_deletes = not delete_applied
    remote.fail_text = failure
    with pytest.raises(TvSessionError) as caught:
        await editor.set_text("abé")
    assert caught.value.may_have_sent is (failure != BEFORE_SEND)
    delivered = "é" if failure == DELIVERED_IN_SEND else ""
    assert remote.field == ("ab" if delete_applied else "abc") + delivered

    # Sem eco, o refazer apaga o maior campo possível e nem um a mais: com o envio incerto,
    # "abcé" (o `DEL` perdido e o "é" entregue); com a falha antes do envio, só "abc".
    remote.drop_deletes, remote.fail_text = False, None
    remote.keys.clear()
    await editor.set_text("abé")
    assert remote.keys.count("DEL") == len("abc" if failure == BEFORE_SEND else "abcé")
    assert remote.field == editor.last_text == "abé"


@pytest.mark.parametrize("failure", [BEFORE_SEND, LOST_IN_SEND])
async def test_without_field_reports_a_failed_remote_text_never_erases_text_from_before(
    failure: str,
) -> None:
    # O campo já tinha "X", que o agente não conhece (a TV não informa o campo).
    remote = TextDropRemote()
    remote.field = "X"
    editor = await typed_abc(remote, field_reported=False)
    assert remote.field == "Xabc"
    remote.drop_deletes, remote.fail_text = True, failure
    with pytest.raises(TvSessionError):
        await editor.set_text("abé")
    assert remote.field == "Xabc"

    remote.drop_deletes, remote.fail_text = False, None
    remote.keys.clear()
    await editor.set_text("abé")
    assert remote.keys.count("DEL") == len("ab")
    assert remote.field == "Xaabé"
    assert editor.last_text == "abé"


async def test_a_field_report_that_does_not_match_the_base_never_widens_the_erase() -> None:
    # 1) O campo tem "Xabc" e o agente acha que tem "abc"; o `DEL` se perde e o "é" falha antes
    # de sair: só dois DEL são seguros, porque o primeiro pode ter chegado.
    remote = TextDropRemote()
    remote.field = "X"
    editor = await typed_abc(remote, field_reported=False)
    remote.drop_deletes, remote.fail_text = True, BEFORE_SEND
    with pytest.raises(TvSessionError):
        await editor.set_text("abé")
    assert remote.field == "Xabc"

    # 2) A TV informa "Xabc": registra o contador, mas o valor não bate com a base e é recusado.
    editor.observe_field(TextFieldStatus("Xabc", 0, 0, "", counter=1))
    assert editor.last_text == "abc"

    # 3) O refazer apaga dois e sobra "Xa"; 4) redigitar "abé" cai já dentro do envio.
    remote.drop_deletes, remote.fail_text = False, DELIVERED_IN_SEND
    remote.keys.clear()
    with pytest.raises(TvSessionError) as caught:
        await editor.set_text("abé")
    assert caught.value.may_have_sent
    assert remote.keys.count("DEL") == len("ab")
    assert remote.field == "Xaabé"

    # A recuperação não apaga o lote sem confirmação: o "X" sobrevive.
    remote.fail_text = None
    remote.keys.clear()
    await editor.set_text("abé")
    assert "DEL" not in remote.keys
    assert remote.field == "Xaabéabé"
    assert editor.last_text == "abé"


async def test_the_echo_of_a_remote_text_that_failed_after_going_out_proves_it() -> None:
    remote = TextDropRemote()
    editor = await typed_abc(remote, field_reported=False)
    remote.editor = editor
    remote.fail_text = DELIVERED_IN_SEND
    with pytest.raises(TvSessionError):
        await editor.set_text("abé")
    assert remote.field == editor.last_text == "abé"

    remote.fail_text = None
    remote.keys.clear()
    await editor.set_text("abé")
    assert remote.keys == []
    assert remote.field == "abé"


async def test_a_failed_remote_text_while_retyping_counts_in_the_next_resync() -> None:
    remote = TextDropRemote()
    editor = await typed_abc(remote)
    remote.drop_deletes, remote.fail_text = True, LOST_IN_SEND
    with pytest.raises(TvSessionError):
        await editor.set_text("abé")
    assert remote.field == "abc"

    # O refazer manda quatro `DEL`, que ficam no socket, e o "abé" redigitado entra antes da queda.
    remote.fail_text = DELIVERED_IN_SEND
    remote.keys.clear()
    with pytest.raises(TvSessionError):
        await editor.set_text("abé")
    assert remote.keys.count("DEL") == len("abcé")
    assert remote.field == "abcabé"

    # O próximo refazer apaga também o trecho que pode ter entrado: os quatro de antes e "abé".
    remote.drop_deletes, remote.fail_text = False, None
    remote.keys.clear()
    await editor.set_text("abé")
    assert remote.keys.count("DEL") == len("abcé") + len("abé")
    assert remote.field == editor.last_text == "abé"


async def test_the_field_echo_proves_the_keys_and_adb_completes_the_text() -> None:
    remote = FieldRemote(lose=set(), fail_on="TYPE_C")
    editor, adb = field_rig(remote)
    editor.observe_field(TextFieldStatus("", 0, 0, "", counter=1))
    remote.editor = editor
    await editor.set_text("abcd")
    assert adb.typed == ["cd"]
    assert remote.field == "abcd"
    assert editor.last_text == "abcd"


async def test_an_echo_that_misses_a_key_does_not_prove_the_prefix() -> None:
    remote = FieldRemote(lose={"TYPE_B"}, fail_on="TYPE_C")
    editor, adb = field_rig(remote)
    editor.observe_field(TextFieldStatus("", 0, 0, "", counter=1))
    remote.editor = editor
    with pytest.raises(TvSessionError):
        await editor.set_text("abcd")
    assert adb.typed == []
    remote.fail_on = None
    await editor.set_text("abcd")
    assert remote.field == "abcd"


async def test_the_handler_keeps_the_newest_wins_rule_with_keys_on() -> None:
    rig = Rig(keys=True)
    handler = tv_text_handler(rig.session, reconciler=rig.editor, monotonic=rig.clock.monotonic)
    commands = [
        Command(str(index), "tv.text.v1", {"text": text})
        for index, text in enumerate(["a", "ab", "abc"])
    ]
    results = await asyncio.gather(*(handler(command) for command in commands))
    assert [r.status for r in results] == [ResultStatus.OK] * 3
    # O texto do meio é descartado; o campo termina com "abc" e cada tecla vai uma vez só.
    typed = [name for kind, name in rig.events if kind == "tecla"]
    assert sorted(typed) == sorted(["TYPE_A", "TYPE_B", "TYPE_C"])
    assert typed == ["TYPE_A", "TYPE_B", "TYPE_C"]
    assert rig.editor.last_text == "abc"
