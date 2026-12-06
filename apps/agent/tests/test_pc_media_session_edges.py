"""Casos de borda da sessão de mídia do Windows: o que `test_pc_replies` ainda não cobre
(montagem do comando, saída vazia ou nula, base64 com sobras, texto limpo nos extremos)."""

import base64
import json
import subprocess
import sys
from typing import Any

import pytest

from uniover_agent.adapters import pc_media_session
from uniover_agent.adapters.pc_media_session import WindowsPcMediaSession, parse_now_playing
from uniover_agent.ports.pc import PcUnsupported
from uniover_agent.ports.pc_media import (
    MAX_MEDIA_TEXT,
    STATUS_NONE,
    STATUS_PAUSED,
    STATUS_PLAYING,
    STATUS_STOPPED,
    NowPlaying,
)


def encode(data: object) -> str:
    return base64.b64encode(json.dumps(data, ensure_ascii=False).encode("utf-8")).decode("ascii")


# ---- parse_now_playing ----------------------------------------------------------------------


def test_surrounding_whitespace_and_newline_in_the_output_are_tolerated() -> None:
    # O PowerShell termina a saída com quebra de linha.
    output = "  " + encode({"status": "Paused", "title": "t"}) + "\r\n"
    assert parse_now_playing(output) == NowPlaying(STATUS_PAUSED, title="t")


def test_none_status_ignores_any_text_that_came_with_it() -> None:
    result = parse_now_playing(encode({"status": "None", "title": "x", "artist": "y", "app": "z"}))
    assert result == NowPlaying(STATUS_NONE)


@pytest.mark.parametrize("raw", ["playing", "PAUSED", "none", "", "Desconhecido", " Playing"])
def test_status_is_case_sensitive_and_unknown_values_are_stopped(raw: str) -> None:
    assert parse_now_playing(encode({"status": raw})).status == STATUS_STOPPED


@pytest.mark.parametrize("raw", [None, 1, True, ["Playing"], {"a": 1}])
def test_a_non_string_status_is_a_failure(raw: object) -> None:
    with pytest.raises(OSError, match="sessão de mídia"):
        parse_now_playing(encode({"status": raw}))


def test_a_missing_status_key_is_a_failure() -> None:
    with pytest.raises(OSError, match="sessão de mídia"):
        parse_now_playing(encode({"title": "sem status"}))


@pytest.mark.parametrize("data", [None, "Playing", 3, True, []])
def test_json_that_is_not_an_object_is_a_failure(data: object) -> None:
    with pytest.raises(OSError, match="sessão de mídia"):
        parse_now_playing(encode(data))


def test_invalid_utf8_after_decoding_is_a_failure() -> None:
    output = base64.b64encode(b"\xff\xfe\x00{").decode("ascii")
    with pytest.raises(OSError, match="sessão de mídia"):
        parse_now_playing(output)


def test_valid_base64_of_invalid_json_is_a_failure() -> None:
    output = base64.b64encode(b"{status: Playing").decode("ascii")
    with pytest.raises(OSError, match="sessão de mídia"):
        parse_now_playing(output)


def test_failure_chains_the_original_cause() -> None:
    with pytest.raises(OSError) as info:
        parse_now_playing("%%%")
    assert info.value.__cause__ is not None


@pytest.mark.parametrize("output", ["abc", "ab=c", "YQ", "YQ=\n=", "e30 ="])
def test_base64_with_bad_padding_or_inner_garbage_is_a_failure(output: str) -> None:
    # `validate=True` recusa o que não é do alfabeto e o preenchimento quebrado.
    with pytest.raises(OSError, match="sessão de mídia"):
        parse_now_playing(output)


def test_only_whitespace_output_is_a_failure() -> None:
    with pytest.raises(OSError, match="sessão de mídia"):
        parse_now_playing(" \r\n\t")


def test_an_empty_object_is_a_failure_not_a_stopped_track() -> None:
    with pytest.raises(OSError, match="sessão de mídia"):
        parse_now_playing(encode({}))


def test_accents_and_non_latin_text_survive_the_round_trip() -> None:
    result = parse_now_playing(
        encode({"status": "Playing", "title": "Ação ☃ 日本語", "artist": "Çà", "app": "App"})
    )
    assert (result.title, result.artist) == ("Ação ☃ 日本語", "Çà")


def test_controls_and_line_breaks_are_dropped_from_the_text() -> None:
    result = parse_now_playing(
        encode({"status": "Playing", "title": "a\tb\nc\r\nd\x1b[0me", "artist": "\u200bx\u2028y"})
    )
    # Tabulação, quebras e ESC não são imprimíveis; o espaço comum é.
    assert result.title == "abcd[0me"
    # Separador de linha Unicode e o espaço de largura zero (categoria Cf) também saem.
    assert result.artist == "xy"


def test_text_made_only_of_controls_and_spaces_becomes_empty() -> None:
    result = parse_now_playing(
        encode({"status": "Playing", "title": " \x00\t\n ", "artist": "\x07", "app": "   "})
    )
    assert (result.title, result.artist, result.app) == ("", "", "")


def test_inner_spaces_are_kept_and_outer_ones_trimmed() -> None:
    result = parse_now_playing(encode({"status": "Playing", "title": "  a  b  "}))
    assert result.title == "a  b"


def test_text_at_exactly_the_limit_is_not_cut() -> None:
    result = parse_now_playing(encode({"status": "Playing", "title": "y" * MAX_MEDIA_TEXT}))
    assert result.title == "y" * MAX_MEDIA_TEXT


def test_text_one_over_the_limit_loses_only_the_last_character() -> None:
    result = parse_now_playing(encode({"status": "Playing", "title": "y" * (MAX_MEDIA_TEXT + 1)}))
    assert result.title == "y" * MAX_MEDIA_TEXT


def test_each_field_is_cut_on_its_own() -> None:
    long = "z" * 1000
    result = parse_now_playing(
        encode({"status": "Paused", "title": long, "artist": long, "app": long})
    )
    assert [len(result.title), len(result.artist), len(result.app)] == [MAX_MEDIA_TEXT] * 3


def test_missing_text_keys_default_to_empty_strings() -> None:
    assert parse_now_playing(encode({"status": "Playing"})) == NowPlaying(STATUS_PLAYING)


def test_the_cut_counts_characters_not_bytes() -> None:
    result = parse_now_playing(encode({"status": "Playing", "title": "é" * 300}))
    assert result.title == "é" * MAX_MEDIA_TEXT


# ---- WindowsPcMediaSession.read ---------------------------------------------------------------


@pytest.mark.parametrize("code", [-1, 1, 2, 255, 0xC0000005])
def test_any_nonzero_exit_code_is_reported_even_with_valid_output(code: int) -> None:
    run = lambda: (code, encode({"status": "Playing"}))  # noqa: E731
    with pytest.raises(OSError, match=f"código {code}"):
        WindowsPcMediaSession(run=run).read()


def test_a_failed_exit_code_does_not_leak_the_output_into_the_message() -> None:
    secret = encode({"status": "Playing", "title": "Faixa Secreta"})
    with pytest.raises(OSError) as info:
        WindowsPcMediaSession(run=lambda: (3, secret)).read()
    assert "Faixa Secreta" not in str(info.value)
    assert secret not in str(info.value)


def test_exit_zero_with_empty_output_is_a_failure() -> None:
    with pytest.raises(OSError, match="sessão de mídia"):
        WindowsPcMediaSession(run=lambda: (0, "")).read()


def test_the_runner_is_called_once_per_read() -> None:
    calls: list[int] = []

    def run() -> tuple[int, str]:
        calls.append(1)
        return 0, encode({"status": "None"})

    session = WindowsPcMediaSession(run=run)
    assert session.read() == NowPlaying(STATUS_NONE)
    assert session.read() == NowPlaying(STATUS_NONE)
    assert len(calls) == 2


def test_a_runner_error_propagates_untouched() -> None:
    def run() -> tuple[int, str]:
        raise subprocess.TimeoutExpired("powershell", 8)

    with pytest.raises(subprocess.TimeoutExpired):
        WindowsPcMediaSession(run=run).read()


def test_a_runner_that_refuses_propagates_unsupported() -> None:
    def run() -> tuple[int, str]:
        raise PcUnsupported("não aqui")

    with pytest.raises(PcUnsupported):
        WindowsPcMediaSession(run=run).read()


# ---- o executor de produção (`_run_script`), com `run_hidden` trocado ----------------


class Recorder:
    """Troca de `run_hidden`: guarda a chamada e devolve um resultado pronto."""

    def __init__(self, returncode: int = 0, stdout: Any = "saida") -> None:
        self.args: list[str] = []
        self.kwargs: dict[str, Any] = {}
        self._done = subprocess.CompletedProcess([], returncode, stdout, "")

    def __call__(self, args: list[str], **kwargs: Any) -> subprocess.CompletedProcess[Any]:
        self.args = args
        self.kwargs = kwargs
        return self._done


@pytest.fixture
def windows(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setenv("SystemRoot", r"C:\FakeWindows")


def test_the_command_is_a_fixed_hidden_non_interactive_encoded_script(
    monkeypatch: pytest.MonkeyPatch, windows: None
) -> None:
    recorder = Recorder(0, "abc")
    monkeypatch.setattr(pc_media_session, "run_hidden", recorder)
    assert pc_media_session._run_script() == (0, "abc")
    args = recorder.args
    assert args[0].endswith("powershell.exe")
    assert "WindowsPowerShell" in args[0]
    assert args[1:-1] == [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
    ]
    # O script vai em UTF-16 LE: é o que o `-EncodedCommand` espera.
    decoded = base64.b64decode(args[-1]).decode("utf-16-le")
    assert decoded == pc_media_session._SCRIPT
    assert "@WINRT" not in decoded
    assert "ContentType = WindowsRuntime" in decoded


def test_the_executor_captures_text_with_a_timeout(
    monkeypatch: pytest.MonkeyPatch, windows: None
) -> None:
    recorder = Recorder()
    monkeypatch.setattr(pc_media_session, "run_hidden", recorder)
    pc_media_session._run_script()
    assert recorder.kwargs == {"capture_output": True, "text": True, "timeout": 8}


def test_the_powershell_path_is_built_under_system_root(windows: None) -> None:
    path = pc_media_session._powershell()
    assert path.startswith(r"C:\FakeWindows")
    assert path.replace("/", "\\").endswith(r"System32\WindowsPowerShell\v1.0\powershell.exe")


def test_none_stdout_becomes_an_empty_string(
    monkeypatch: pytest.MonkeyPatch, windows: None
) -> None:
    monkeypatch.setattr(pc_media_session, "run_hidden", Recorder(0, None))
    assert pc_media_session._run_script() == (0, "")


def test_the_exit_code_of_the_process_is_passed_through(
    monkeypatch: pytest.MonkeyPatch, windows: None
) -> None:
    monkeypatch.setattr(pc_media_session, "run_hidden", Recorder(5, "x"))
    assert pc_media_session._run_script() == (5, "x")


def test_a_failed_process_makes_read_fail_with_its_code(
    monkeypatch: pytest.MonkeyPatch, windows: None
) -> None:
    monkeypatch.setattr(pc_media_session, "run_hidden", Recorder(9, ""))
    with pytest.raises(OSError, match="código 9"):
        WindowsPcMediaSession().read()


def test_the_default_runner_reads_a_full_track(
    monkeypatch: pytest.MonkeyPatch, windows: None
) -> None:
    out = encode({"status": "Playing", "title": "T", "artist": "A", "app": "P"}) + "\r\n"
    monkeypatch.setattr(pc_media_session, "run_hidden", Recorder(0, out))
    assert WindowsPcMediaSession().read() == NowPlaying(STATUS_PLAYING, "T", "A", "P")


def test_a_timeout_from_the_process_is_not_swallowed(
    monkeypatch: pytest.MonkeyPatch, windows: None
) -> None:
    def hang(args: list[str], **kwargs: Any) -> subprocess.CompletedProcess[Any]:
        raise subprocess.TimeoutExpired(args, kwargs["timeout"])

    monkeypatch.setattr(pc_media_session, "run_hidden", hang)
    with pytest.raises(subprocess.TimeoutExpired):
        WindowsPcMediaSession().read()


def test_a_missing_system_root_is_a_key_error(
    monkeypatch: pytest.MonkeyPatch, windows: None
) -> None:
    # Documenta o comportamento atual: sem `SystemRoot` o executor falha com `KeyError`, e não
    # com `OSError`/`PcUnsupported`, que são os erros que o agente sabe responder.
    monkeypatch.delenv("SystemRoot", raising=False)
    monkeypatch.setattr(pc_media_session, "run_hidden", Recorder())
    with pytest.raises(KeyError):
        pc_media_session._run_script()


@pytest.mark.parametrize("platform", ["linux", "darwin", "cygwin"])
def test_other_platforms_refuse_before_starting_anything(
    monkeypatch: pytest.MonkeyPatch, platform: str
) -> None:
    def never(*args: object, **kwargs: object) -> object:
        raise AssertionError("não deveria iniciar processo")

    monkeypatch.setattr(sys, "platform", platform)
    monkeypatch.setattr(pc_media_session, "run_hidden", never)
    with pytest.raises(PcUnsupported, match="só existe no Windows"):
        pc_media_session._run_script()


# ---- o script fixo ---------------------------------------------------------------


def test_the_script_is_read_only_and_stops_on_error() -> None:
    script = pc_media_session._SCRIPT
    assert "$ErrorActionPreference = 'Stop'" in script
    # Só lê: nenhum comando de controle de reprodução nem de gravação.
    for forbidden in (
        "TryPlayAsync",
        "TryPauseAsync",
        "TrySkip",
        "Set-Content",
        "Invoke-Expression",
    ):
        assert forbidden not in script


def test_the_script_has_no_placeholder_left_and_ends_with_base64_output() -> None:
    assert "@WINRT" not in pc_media_session._SCRIPT
    assert pc_media_session._SCRIPT.rstrip().endswith("GetBytes($json))")


def test_the_status_table_only_maps_what_the_contract_distinguishes() -> None:
    assert pc_media_session._STATUS == {"Playing": STATUS_PLAYING, "Paused": STATUS_PAUSED}
