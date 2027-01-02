"""O que o ícone da bandeja mostra: verde ou vermelho pela conexão, setas girando ao atualizar."""

import itertools
from datetime import UTC, datetime, timedelta

import grapheme  # type: ignore[import-untyped]
import pytest

from uniover_agent.core.tray_model import (
    BALLOON_FRESH_FOR,
    HEARTBEAT_STALE,
    LOCK_LABELS,
    MENU,
    NET_PROBLEM_AFTER,
    RECONNECT_GRACE,
    SPIN_CYCLE_MS,
    SPIN_FRAMES,
    SPIN_TICK_MS,
    FilesItem,
    TrayInputs,
    decide_state,
    fade_in_files,
    fade_out_files,
    menu_for,
    needs_attention,
    should_notify_update_failure,
    spin_files,
    spin_schedule,
    status_summary,
    view_of,
)

NOW = datetime(2026, 10, 31, 15, 0, tzinfo=UTC)
VIEWING = "a" * 32


def inputs(**changes: object) -> TrayInputs:
    base: dict[str, object] = {"now": NOW, "connected": True, "since": NOW - timedelta(hours=1)}
    base.update(changes)
    return TrayInputs(**base)  # type: ignore[arg-type]


def test_connected_agent_is_green_without_the_seal() -> None:
    view = view_of(inputs(power="on", tv_name="Sala"))

    assert (view.state, view.attention) == ("connected", False)
    assert view.icon_file == "connected.ico"
    assert view.title == "uniover: conectado - Sala ligada"


def test_the_line_under_the_state_says_the_tv_or_what_is_going_on() -> None:
    def detail(**changes: object) -> str:
        return view_of(inputs(**changes)).detail

    assert detail(power="on", tv_name="TV da sala") == "TV da sala ligada"
    assert detail(power="off", tv_name="TV da sala") == "TV da sala desligada"
    assert detail(connected=False, since=NOW) == "Costuma voltar sozinho"
    assert detail(update_outcome="updating", update_checked_at=NOW) == "Atualização em andamento"


def test_viewing_the_screen_has_its_own_state_icon_and_tooltip() -> None:
    current = inputs(screen_session=VIEWING, power="on", tv_name="Sala")
    view = view_of(current)

    assert (view.state, view.attention, view.screen_session) == ("viewing", False, VIEWING)
    assert view.icon_file == "connected.ico"
    assert (view.status_text, view.detail) == ("Tela sendo vista", "Um aparelho está vendo")
    assert view.title == "uniover: um aparelho está vendo a tela"
    assert len(view.title) <= 63  # o host corta a legenda em 63 caracteres
    assert status_summary(view, current, None).splitlines() == [
        "Agente: conectado",
        "TV: Sala ligada",
        "Tela: um aparelho está vendo",
    ]


def test_the_viewing_tooltip_fits_the_windows_host_with_a_long_unicode_name() -> None:
    letter = "\U0001d54f"
    view = view_of(inputs(screen_session=VIEWING, screen_device_name="A" + letter * 59))

    assert view.title == "uniover: tela vista por A" + letter * 19


def test_the_viewing_tooltip_truncates_at_grapheme_boundaries_with_emoji() -> None:
    # Emoji with skin tone modifier: 👋 + 🏻 = 2 code points, 1 grapheme
    wave = "\U0001f44b\U0001f3fb"
    # Flag: 🇧 + 🇷 = 2 code points, 1 grapheme
    flag = "\U0001f1e7\U0001f1f7"
    # ZWJ sequence: 👨 + ZWJ + 👩 + ZWJ + 👧 + ZWJ + 👦 = multiple code points, 1 grapheme
    family = "\U0001f468\u200d\U0001f469\u200d\U0001f467\u200d\U0001f466"
    # Combining character: e + ́ = 2 code points, 1 grapheme
    e_acute = "e\u0301"

    # Use enough e_acute to exceed the 63 UTF-16 limit (prefix 23 + wave 4 + flag 4 +
    # family 11 = 42, leaving 21 for e_acute = 10 graphemes. Use 15 to force truncation
    # at 10.)
    name = wave + flag + family + e_acute * 15
    view = view_of(inputs(screen_session=VIEWING, screen_device_name=name))

    # Should not split any grapheme cluster; truncates at 10 e_acute (62 UTF-16 total)
    expected = "uniover: tela vista por " + wave + flag + family + e_acute * 10
    assert view.title == expected
    # Verify UTF-16 length is within limit
    utf16_len = len(view.title.encode("utf-16-le")) // 2
    assert utf16_len <= 63
    # Verify no grapheme was split
    list(grapheme.graphemes(view.title))
    # The family should be one grapheme, not split
    family_grapheme = "\U0001f468\u200d\U0001f469\u200d\U0001f467\u200d\U0001f466"
    assert family_grapheme in view.title


def test_the_viewing_tooltip_drops_a_zwj_sequence_that_does_not_fit() -> None:
    family = "\U0001f468‍\U0001f469‍\U0001f467‍\U0001f466"
    view = view_of(inputs(screen_session=VIEWING, screen_device_name="x" * 36 + family))

    # A plain slice at the limit would leave "x" * 36 + man + ZWJ (half a family).
    assert view.title == "uniover: tela vista por " + "x" * 36


def test_the_viewing_tooltip_names_the_device() -> None:
    view = view_of(inputs(screen_session=VIEWING, screen_device_name="Celular da sala"))

    assert view.title == "uniover: tela vista por Celular da sala"


@pytest.mark.parametrize("name", [None, "", "   ", "\n\t\x07", "\u202e\u200b\x1b"])
def test_without_a_device_name_the_viewing_tooltip_stays_generic(name: str | None) -> None:
    view = view_of(inputs(screen_session=VIEWING, screen_device_name=name))

    assert view.title == "uniover: um aparelho está vendo a tela"


def test_a_long_device_name_is_cut_to_the_windows_host_limit() -> None:
    view = view_of(inputs(screen_session=VIEWING, screen_device_name="Tablet " + "x" * 200))

    assert view.title == ("uniover: tela vista por Tablet " + "x" * 200)[:63]
    assert len(view.title) == 63


def test_a_cut_that_lands_on_a_space_leaves_no_trailing_space() -> None:
    name = "y" * 38 + " depois"
    view = view_of(inputs(screen_session=VIEWING, screen_device_name=name))

    assert view.title == "uniover: tela vista por " + "y" * 38


def test_control_and_invisible_characters_leave_the_device_name() -> None:
    name = "  Celular\x07 da\u202e\n\r  sala\x1b\u200b  "
    view = view_of(inputs(screen_session=VIEWING, screen_device_name=name))

    assert view.title == "uniover: tela vista por Celular da sala"


def test_the_device_name_shows_only_while_the_screen_is_viewed() -> None:
    view = view_of(inputs(power="on", tv_name="Sala", screen_device_name="Celular da sala"))

    assert view.title == "uniover: conectado - Sala ligada"


def test_the_icon_goes_to_viewing_and_back_with_the_session() -> None:
    states = [
        view_of(inputs(screen_session=session)).state for session in (None, VIEWING, "b" * 32, None)
    ]

    assert states == ["connected", "viewing", "viewing", "connected"]
    assert view_of(inputs()).screen_session is None


@pytest.mark.parametrize(
    "changes",
    [
        {"connected": False, "since": None},
        {"connected": False, "net_problem": "no_internet"},
        {"heartbeat_age": HEARTBEAT_STALE + timedelta(seconds=1)},
        {"update_outcome": "updating", "update_checked_at": NOW},
    ],
)
def test_nothing_hides_that_the_screen_is_being_seen(changes: dict[str, object]) -> None:
    view = view_of(inputs(screen_session=VIEWING, **changes))

    assert (view.state, view.problem, view.hint) == ("viewing", None, "")
    assert view.icon_file == "connected.ico"


def test_viewing_with_a_failed_update_draws_no_seal() -> None:
    view = view_of(inputs(screen_session=VIEWING, update_outcome="failed", update_checked_at=NOW))

    assert view.icon_file == "connected.ico"
    assert view.title == "uniover: um aparelho está vendo a tela"


def test_the_stop_item_exists_only_while_someone_is_viewing() -> None:
    def labels(session: str | None) -> list[str]:
        return [entry.label for entry in menu_for(session) if entry is not None]

    assert labels(VIEWING)[0] == "Parar de mostrar a tela"
    assert labels(None) == labels(VIEWING)[1:]
    assert "Parar de mostrar a tela" not in labels(None)


def test_the_lock_item_says_what_it_will_do_and_is_absent_without_a_step() -> None:
    assert LOCK_LABELS == {
        "on": "Ligar a trava da tela",
        "update": "Atualizar a trava da tela",
        "off": "Desligar a trava da tela",
    }
    for step, label in LOCK_LABELS.items():
        shown = [entry for entry in menu_for(None, step) if entry is not None]
        assert [entry.label for entry in shown if entry.action == "lock"] == [label]
    assert all(entry is None or entry.action != "lock" for entry in menu_for(VIEWING))


def test_the_files_item_keeps_the_date_in_sight_and_is_absent_without_the_record() -> None:
    def label(item: FilesItem | None) -> list[str]:
        return [e.label for e in menu_for(None, None, item) if e and e.action == "files"]

    assert label(None) == []
    assert label(FilesItem("off", "01/01/2027")) == [
        "Arquivos pelo celular: Desligar (desde 01/01/2027)"
    ]
    assert label(FilesItem("off")) == ["Arquivos pelo celular: Desligar"]
    assert label(FilesItem("on")) == ["Arquivos pelo celular: Ligar"]


def test_a_fresh_drop_is_reconnecting_and_an_old_one_is_an_error() -> None:
    fresh = inputs(connected=False, since=NOW - RECONNECT_GRACE + timedelta(seconds=5))
    old = inputs(connected=False, since=NOW - RECONNECT_GRACE - timedelta(seconds=5))

    assert decide_state(fresh) == "reconnecting"
    assert decide_state(old) == "error"
    # Sem saber desde quando, ainda é "reconectando": o agente pode ter acabado de abrir.
    assert decide_state(inputs(connected=False, since=None)) == "reconnecting"


def test_a_silent_agent_is_an_error_even_if_the_file_says_connected() -> None:
    silent = inputs(heartbeat_age=HEARTBEAT_STALE + timedelta(seconds=1))
    alive = inputs(heartbeat_age=timedelta(seconds=30))

    assert decide_state(silent) == "error"
    assert decide_state(alive) == "connected"
    # Sem arquivo de sinal de vida não há como saber: não vira erro por isso.
    assert decide_state(inputs(heartbeat_age=None)) == "connected"


def test_updating_wins_until_it_is_stale() -> None:
    running = inputs(update_outcome="updating", update_checked_at=NOW - timedelta(minutes=2))
    stuck = inputs(
        update_outcome="updating", update_checked_at=NOW - timedelta(hours=2), connected=False
    )

    assert decide_state(running) == "updating"
    assert decide_state(stuck) != "updating"


def test_updating_without_a_check_time_cannot_go_stale() -> None:
    current = inputs(
        update_outcome="updating",
        update_checked_at=None,
        connected=False,
        heartbeat_age=HEARTBEAT_STALE + timedelta(seconds=1),
    )
    view = view_of(current)

    assert (view.state, view.spinning) == ("updating", True)
    assert view.title == "uniover: atualizando"


@pytest.mark.parametrize(
    ("outcome", "attention"),
    [
        ("failed", True),
        ("blocked", True),
        ("rolled_back", True),
        ("updated", False),
        ("up_to_date", False),
        ("waiting", False),
        ("not_checked", False),
        ("updating", False),
    ],
)
def test_the_seal_follows_the_update_outcome(outcome: str, attention: bool) -> None:
    assert needs_attention(inputs(update_outcome=outcome)) is attention


def test_a_connected_agent_with_a_failed_update_stays_green_and_says_so_in_the_tooltip() -> None:
    view = view_of(inputs(update_outcome="failed", update_checked_at=NOW))

    assert (view.state, view.attention) == ("connected", True)
    assert view.icon_file == "connected.ico"
    assert "atenção" in view.title
    assert len(view.title) <= 127


def test_every_combination_names_an_icon_file() -> None:
    names = {
        view_of(inputs(connected=c, since=s, update_outcome=o, update_checked_at=NOW)).icon_file
        for c in (True, False)
        for s in (NOW, NOW - timedelta(hours=1))
        for o in ("not_checked", "failed", "updating")
    }

    assert names == {"connected.ico", "error.ico", "updating-00.ico"}


def test_reconnecting_is_drawn_red_like_an_error() -> None:
    view = view_of(inputs(connected=False, since=NOW))

    assert (view.state, view.icon_file) == ("reconnecting", "error.ico")


def test_only_the_updating_state_spins() -> None:
    assert view_of(inputs(update_outcome="updating", update_checked_at=NOW)).spinning
    assert not view_of(inputs()).spinning
    assert not view_of(inputs(connected=False, since=NOW)).spinning


def test_the_spin_runs_a_full_turn_and_the_fade_closes_without_a_fixed_color() -> None:
    assert len(spin_files()) == SPIN_FRAMES == 18
    assert len(set(spin_files())) == SPIN_FRAMES
    # O fim do fechamento é o `icon` do estado que chegou, decidido pelo anfitrião.
    assert fade_out_files() == (
        "updating-fade-3.ico",
        "updating-fade-2.ico",
        "updating-fade-1.ico",
    )
    assert fade_in_files()[0] == "updating-fade-1.ico"


def test_the_menu_has_the_five_items_plus_update_now_in_order() -> None:
    entries = [entry for entry in menu_for(None) if entry is not None]

    assert [entry.label for entry in entries] == [
        "Abrir uniover",
        "Status",
        "Ver Registro",
        "Atualizar Agora",
        "Reiniciar",
        "Sair",
    ]
    assert [entry.action for entry in entries] == [
        "open",
        "status",
        "log",
        "update",
        "restart",
        "quit",
    ]
    assert [entry.label for entry in entries if entry.default] == ["Abrir uniover"]
    # "Sair" é sempre o último e vem depois de um separador.
    assert MENU[-1] is entries[-1]
    assert menu_for(None)[-2] is None


RUNNING = "A versão atual segue funcionando; nova tentativa automática."


def test_status_summary_is_short_and_has_no_personal_data() -> None:
    current = inputs(power="off", tv_name="Sala", update_outcome="failed", update_checked_at=NOW)
    summary = status_summary(view_of(current), current, "a" * 40)

    assert summary.splitlines() == [
        "Agente: conectado",
        "TV: Sala desligada",
        'Atualização: falhou; veja o registro em "Ver Registro". Motivo desconhecido. ' + RUNNING,
        "Versão: aaaaaaaaaaaa",
    ]


class TestUpdateFailure:
    REASONS = (
        ("não consegui consultar as atualizações (ConnectError)", "internet", "Confira"),
        ("pouco espaço no disco (12 MB livres)", "espaço no disco", "Libere"),
        ("[WinError 5] Acesso negado: 'C:\\Users\\fulano\\x'", "antivírus", "Reinicie"),
        ("não consegui baixar o pacote (HTTPStatusError)", "servidor", "Não precisa fazer nada"),
        ("algo que ninguém previu em C:\\Users\\fulano", "desconhecido", "Ver Registro"),
    )

    def summary(self, reason: str | None, **changes: object) -> str:
        current = inputs(
            update_outcome="failed", update_checked_at=NOW, update_reason=reason, **changes
        )
        return status_summary(view_of(current), current, "a" * 40)

    @pytest.mark.parametrize(("reason", "what", "todo"), REASONS)
    def test_it_says_what_happened_what_to_do_and_that_the_pc_is_fine(
        self, reason: str, what: str, todo: str
    ) -> None:
        (line,) = [
            line for line in self.summary(reason).splitlines() if line.startswith("Atualização: ")
        ]

        assert what in line
        assert todo in line
        assert line.endswith(RUNNING)

    @pytest.mark.parametrize("reason", [reason for reason, _, _ in REASONS])
    def test_the_whole_status_fits_the_balloon_without_the_technical_reason(
        self, reason: str
    ) -> None:
        summary = self.summary(
            reason, power="off", tv_name="N" * 30, screen_session=VIEWING, screen_device_name="X"
        )

        # O Windows corta o texto do balão em 255 unidades UTF-16.
        assert len(summary.encode("utf-16-le")) // 2 <= 255
        assert not any(part in summary for part in ("fulano", "\\", "/", "http", "Error"))

    def test_the_item_it_points_to_exists_in_the_menu(self) -> None:
        assert "Ver Registro" in {entry.label for entry in MENU if entry}

    @pytest.mark.parametrize("problem", ["no_internet", "api_down", "no_network"])
    def test_with_the_advice_for_a_lost_connection_the_line_stays_short(self, problem: str) -> None:
        summary = self.summary(
            "pouco espaço no disco (12 MB livres)",
            connected=False,
            since=NOW - timedelta(minutes=5),
            net_problem=problem,
        )

        assert "Atualização: falhou; veja o registro" in summary.splitlines()
        assert len(summary.encode("utf-16-le")) // 2 <= 255


class TestNetProblem:
    def drop(self, problem: str | None, seconds: float = 300, **changes: object) -> TrayInputs:
        return inputs(
            connected=False,
            since=NOW - timedelta(seconds=seconds),
            net_problem=problem,
            **changes,
        )

    @pytest.mark.parametrize(
        ("problem", "title", "detail"),
        [
            ("no_internet", "uniover: sem internet em casa", "Sem internet em casa"),
            ("api_down", "uniover: servidor fora do ar", "Servidor fora do ar"),
            ("no_network", "uniover: PC sem rede", "PC sem rede"),
        ],
    )
    def test_each_reason_names_itself_and_keeps_the_icon(
        self, problem: str, title: str, detail: str
    ) -> None:
        view = view_of(self.drop(problem))

        assert view.problem == problem
        assert (view.title, view.status_text, view.detail) == (title, "Sem conexão", detail)
        # A cor do ícone continua a do estado: só o texto muda.
        assert view.icon_file == "error.ico"
        assert view.hint

    def test_the_advice_for_no_internet_is_the_usb_cable(self) -> None:
        hint = view_of(self.drop("no_internet")).hint

        assert "cabo USB" in hint
        assert "Wi-Fi de casa" in hint

    def test_a_short_drop_has_no_reason_yet(self) -> None:
        fresh = view_of(self.drop("no_internet", seconds=NET_PROBLEM_AFTER.total_seconds() - 1))
        later = view_of(self.drop("no_internet", seconds=NET_PROBLEM_AFTER.total_seconds() + 1))

        assert (fresh.problem, fresh.hint, fresh.title) == (None, "", "uniover: reconectando")
        assert (later.state, later.problem) == ("reconnecting", "no_internet")

    def test_connected_or_updating_ignores_an_old_reason(self) -> None:
        connected = inputs(net_problem="no_internet")
        updating = self.drop(
            "no_internet", update_outcome="updating", update_checked_at=NOW - timedelta(minutes=1)
        )

        assert view_of(connected).problem is None
        assert view_of(updating).problem is None

    def test_a_silent_agent_drops_the_reason_it_wrote(self) -> None:
        view = view_of(
            self.drop("no_internet", heartbeat_age=HEARTBEAT_STALE + timedelta(seconds=1))
        )

        assert (view.state, view.problem, view.hint) == ("error", None, "")
        assert view.title == "uniover: sem conexão"

    def test_without_a_reason_the_texts_stay_as_they_were(self) -> None:
        view = view_of(self.drop(None))

        assert (view.title, view.status_text, view.hint, view.detail) == (
            "uniover: sem conexão",
            "Sem conexão",
            "",
            "",
        )

    def test_the_title_fits_the_tray_even_with_the_seal(self) -> None:
        for problem in ("no_internet", "api_down", "no_network"):
            view = view_of(self.drop(problem, update_outcome="failed", update_checked_at=NOW))
            assert view.attention
            assert len(view.title) <= 63  # o host corta a legenda em 63 caracteres

    def test_status_carries_the_advice(self) -> None:
        current = self.drop("no_internet")
        lines = status_summary(view_of(current), current, None).splitlines()

        assert lines[0] == "Agente: sem internet em casa"
        assert "cabo USB" in lines[1]


class TestBalloon:
    def test_only_a_failure_opens_the_balloon(self) -> None:
        for outcome in ("updated", "up_to_date", "waiting", "updating", "not_checked", "blocked"):
            assert not should_notify_update_failure(outcome, NOW, None, NOW)
        assert should_notify_update_failure("failed", NOW, None, NOW)
        assert should_notify_update_failure("rolled_back", NOW, None, NOW)

    def test_the_same_result_never_notifies_twice(self) -> None:
        assert not should_notify_update_failure("failed", NOW, NOW.isoformat(), NOW)
        later = NOW + timedelta(hours=1)
        assert should_notify_update_failure("failed", later, NOW.isoformat(), later)

    def test_an_old_failure_does_not_notify_a_tray_that_just_opened(self) -> None:
        now = NOW + BALLOON_FRESH_FOR + timedelta(minutes=1)
        assert not should_notify_update_failure("failed", NOW, None, now)
        assert not should_notify_update_failure("failed", None, None, now)


def test_the_spin_schedule_eases_in_and_out_without_jumps() -> None:
    """A velocidade sobe e desce (senoidal): os saltos entre quadros começam e terminam pequenos,
    ficam maiores no meio, e a meia volta fecha onde começa (as duas setas são iguais)."""
    names = spin_schedule()
    index = [spin_files().index(name) for name in names]
    # O quadro 18 é o 0 da meia volta seguinte: os saltos contam módulo 18.
    steps = [(b - a) % SPIN_FRAMES for a, b in itertools.pairwise(index)]

    assert len(names) * SPIN_TICK_MS == SPIN_CYCLE_MS
    assert index[0] == 0
    assert max(steps) <= 2
    assert steps[0] <= 1 <= max(steps[len(steps) // 2 - 2 : len(steps) // 2 + 2])
    assert steps[-1] <= 1
    assert (SPIN_FRAMES - index[-1]) % SPIN_FRAMES <= 1
    # Acelera e desacelera: no primeiro e no último quarto a média de quadros por tique fica abaixo
    # de dois terços da média do meio (num giro de velocidade constante elas seriam iguais).
    quarter = len(steps) // 4
    middle = sum(steps[quarter:-quarter]) / len(steps[quarter:-quarter])
    assert 3 * sum(steps[:quarter]) / quarter < 2 * middle
    assert 3 * sum(steps[-quarter:]) / quarter < 2 * middle


def test_every_tooltip_fits_the_host_limit_of_63_utf16_units() -> None:
    for outcome in ("not_checked", "failed"):
        view = view_of(
            inputs(
                power="on",
                tv_name="Televisão da sala de estar",
                update_outcome=outcome,
                update_checked_at=NOW,
            )
        )

        assert len(view.title.encode("utf-16-le")) // 2 <= 63, view.title


def test_failed_update_marker_survives_a_long_tv_name() -> None:
    view = view_of(
        inputs(
            power="on",
            tv_name="Televisão da sala de reuniões do segundo andar",
            update_outcome="failed",
            update_checked_at=NOW,
        )
    )

    assert view.title.endswith("atenção: falha na atualização"), view.title
    assert len(view.title.encode("utf-16-le")) // 2 <= 63
