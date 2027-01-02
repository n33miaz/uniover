"""The installer makes one elevated request that also installs the services.

Same harness as `test_windows_permissions.py`: every command that would reach the system is a
stand-in that only records the call.
"""

import base64
import html
import json
import re
from typing import Any

import pytest

from .support_windows_permissions import (
    ACCOUNT,
    AGENT,
    ALL_TEXTS,
    DESKTOP,
    DESKTOP_CASES,
    DESKTOP_VALUES,
    IDS,
    INSTALLER,
    PACKAGE_DIGEST,
    PRELOGON,
    PRELOGON_VALUES,
    PRESENCE,
    PRESENCE_VALUES,
    SERVICES,
    TEXTS,
    _body,
    _check,
    needs_windows,
    run_installer,
)

PRESENCE_OK = "O app mostra este PC ligado mesmo antes de alguem entrar no Windows."
PRESENCE_DONE = "Servico de presenca instalado."
DESKTOP_TEXT = "tela de bloqueio"
DESKTOP_OK = "O controle funciona tambem na tela de bloqueio."
DESKTOP_DONE = "Servico da tela de bloqueio instalado."
SYSTEM_OK = "Energia, rede e firewall ajustados para o agente."


@pytest.fixture(scope="module")
def results(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Any]:
    return run_installer(tmp_path_factory.mktemp("permissions"))


def _asked_once(result: dict[str, Any], *, desktop: bool, grants: bool = True) -> None:
    """One request, after the pairing and before the TV search, and its page lists what it runs."""
    assert result["prompts"] == 1
    pair = "pair --if-needed --no-browser --installing"
    order = [step for step in result["steps"] if step in {pair, "request", "tv-find"}]
    assert order == [pair, "request", "tv-find"]
    assert result["steps"][-1] == "end"
    page = html.unescape(result["shown"][0])
    assert [i for i in IDS if TEXTS[i] in page] == (IDS if grants else [])
    assert (DESKTOP_TEXT in page) is desktop


@needs_windows
def test_one_request_carries_the_system_settings_and_the_desktop_service(
    results: dict[str, Any],
) -> None:
    result = results["both"]
    _asked_once(result, desktop=True)
    _check(result, IDS)
    sent = {"Action": "install", **DESKTOP_VALUES, "InputsDigest": PACKAGE_DIGEST}
    assert result["desktop"] == sent
    assert result["said"] == [SYSTEM_OK]
    assert f"  - {DESKTOP_OK}" in result["summary"]
    assert result["log"] == [DESKTOP_DONE]
    assert result["waited"] == 90_000


@needs_windows
def test_the_whole_list_is_shown_early_and_no_second_request_is_announced(
    results: dict[str, Any],
) -> None:
    for name in DESKTOP_CASES:
        pages = html.unescape(" ".join(results[name]["pages"]))
        assert "Outro pedido" not in pages
        assert "pode vir depois" not in pages
    early = html.unescape(results["all-parts"]["pages"][1])
    assert all(text in early for text in ALL_TEXTS.values())


@needs_windows
def test_a_part_turned_off_leaves_the_request(results: dict[str, Any]) -> None:
    system = results["desktop-off"]
    _asked_once(system, desktop=False)
    _check(system, IDS)
    assert system["desktop"] is None
    assert "plan" not in system["steps"]
    assert not any(DESKTOP_TEXT in line for line in system["summary"])

    desktop = results["desktop-only"]
    _asked_once(desktop, desktop=True, grants=False)
    assert desktop["calls"] == []
    assert desktop["desktop"]["Action"] == "install"
    assert desktop["log"] == [DESKTOP_DONE]

    none = results["both-off"]
    assert none["prompts"] == 0
    assert none["desktop"] is None
    assert not any("sua permiss" in page or "Aceite" in page for page in none["pages"])


@needs_windows
def test_a_declined_request_changes_nothing_and_is_not_repeated(results: dict[str, Any]) -> None:
    for name, grants in (("declined", True), ("desktop-only-declined", False)):
        result = results[name]
        _asked_once(result, desktop=True, grants=grants)
        assert result["desktop"] is None
        assert result["rules"] == []
        assert len(result["log"]) == 1
        assert "recusado" in result["log"][0]
        summary = "\n".join(result["summary"])
        assert "o controle na tela de bloqueio ficou como estava" in summary
        assert ("o PC pode suspender" in summary) is grants
        assert DESKTOP_OK not in summary


@needs_windows
@pytest.mark.parametrize("name", ["desktop-fails", "desktop-throws"])
def test_a_desktop_failure_keeps_the_system_settings(results: dict[str, Any], name: str) -> None:
    result = results[name]
    _asked_once(result, desktop=True)
    _check(result, IDS)
    assert len(result["rules"]) == 2
    assert result["said"] == [SYSTEM_OK]
    (line,) = result["log"]
    assert "tela de bloqueio com falha" in line
    assert "desktop-install.log" in line
    assert any("nao foi instalado agora" in line for line in result["summary"])


@needs_windows
@pytest.mark.parametrize(
    ("name", "ran", "words"),
    [
        ("desktop-changed", False, ("mudaram durante o pedido", "nada dele foi instalado")),
        ("desktop-late", True, ("foi instalado, mas ainda nao confirmou", "reinicie o PC")),
    ],
)
def test_changed_files_and_a_late_helper_have_their_own_sentence(
    results: dict[str, Any], name: str, ran: bool, words: tuple[str, ...]
) -> None:
    result = results[name]
    _asked_once(result, desktop=True)
    _check(result, IDS)
    assert result["said"] == [SYSTEM_OK]
    assert (result["desktop"] is not None) is ran
    (line,) = {line for line in result["summary"] if words[0] in line}
    assert all(part in line for part in words)
    assert DESKTOP_OK not in line


@needs_windows
def test_a_system_failure_keeps_the_desktop_service(results: dict[str, Any]) -> None:
    result = results["system-fails"]
    _asked_once(result, desktop=True)
    assert result["desktop"]["Action"] == "install"
    assert f"  - {DESKTOP_OK}" in result["summary"]
    assert "Alguns ajustes" in result["said"][0]
    assert result["log"][0] == DESKTOP_DONE
    assert "sistema com falha (codigo 1:" in result["log"][1]
    both = results["both-fail"]
    assert sum("com falha" in line for line in both["log"]) == 2
    assert DESKTOP_OK not in "\n".join(both["summary"])


@needs_windows
def test_a_desktop_script_refused_before_the_request_stays_out_of_it(
    results: dict[str, Any],
) -> None:
    result = results["check-refused"]
    _asked_once(result, desktop=False)
    _check(result, IDS)
    assert result["desktop"] is None
    assert "refused by the check" in result["log"][0]
    assert any("nao foi instalado agora" in line for line in result["summary"])
    assert results["check-refused-alone"]["prompts"] == 0


@needs_windows
@pytest.mark.parametrize("name", ["unfinished", "killed"])
def test_an_unknown_end_is_never_told_as_done(results: dict[str, Any], name: str) -> None:
    result = results[name]
    _asked_once(result, desktop=True)
    summary = "\n".join(result["summary"])
    assert DESKTOP_OK not in summary
    assert SYSTEM_OK not in summary
    assert result["log"]


def test_the_desktop_script_takes_every_value_the_request_hands_over() -> None:
    head = (AGENT / "tools" / "install-desktop.ps1").read_text(encoding="ascii").split("\n)\n")[0]
    assert all(f"[string]${name} = ''" in head for name in DESKTOP_VALUES)


@needs_windows
def test_the_request_fits_in_a_command_line_and_keeps_the_values_as_data(
    results: dict[str, Any],
) -> None:
    result = results["both"]
    (elevated,) = result["elevated"]
    assert not any(value in elevated for value in DESKTOP_VALUES.values())
    assert not any(DESKTOP_VALUES["UnlockKeys"] in line for line in result["log"])
    # Windows refuses a command line over 32767 characters.
    assert result["length"] < 30000


@needs_windows
def test_one_request_also_carries_the_presence_service_and_names_it(
    results: dict[str, Any],
) -> None:
    result = results["all-parts"]
    _asked_once(result, desktop=True)
    _check(result, IDS)
    page = html.unescape(result["shown"][0])
    assert all(ALL_TEXTS[i] in page for i in (*IDS, *SERVICES, PRELOGON))
    assert not any(ALL_TEXTS[i] in page for i in ACCOUNT)
    sent = dict(result["presence"])
    assert sent.pop("token") == "sealed"
    # A name to read from, never a file for the elevated step to open.
    assert re.fullmatch(r"\\\\\.\\pipe\\uniover-presence-[0-9a-f]{32}", sent.pop("Handoff"))
    assert sorted(sent.pop("rights")) == sorted([sent.pop("me"), "S-1-5-18", "S-1-5-32-544"])
    assert sent == {"Action": "install", **PRESENCE_VALUES, "InputsDigest": PACKAGE_DIGEST}
    assert result["desktop"]["Action"] == "install"
    assert result["log"] == [PRESENCE_DONE, DESKTOP_DONE]
    assert {f"  - {PRESENCE_OK}", f"  - {DESKTOP_OK}"} <= set(result["summary"])
    assert result["waited"] == 90_000
    assert result["length"] < 30000
    insecure = results["presence-insecure"]["presence"]
    assert insecure["AllowInsecure"] == "True"


def test_the_longest_request_with_both_services_fits_in_a_command_line() -> None:
    script = INSTALLER.read_text(encoding="ascii")
    start = script.index("$elevated = @'\n") + len("$elevated = @'\n")
    text = script[start : script.index("\n'@", start)].replace("\n", "\r\n")
    path, sid = "C:\\" + "a" * 257, "S-1-5-21-" + "-".join(["4294967295"] * 4)
    names = (
        "install-desktop.ps1",
        "install-prelogon.ps1",
        "install-presence.ps1",
        "unlock-trust.ps1",
    )
    common = {"Hashes": dict.fromkeys(names, "f" * 64), "InputsDigest": "f" * 64}
    common |= {"Action": "install", "Source": path, "Uv": path, "Script": path}
    keys = ",".join(["K" * 44] * 2)
    desktop = {**common, "RequesterSid": sid, "UnlockDevice": "p" * 64, "UnlockKeys": keys}
    pipe = "\\\\.\\pipe\\uniover-presence-" + "f" * 32
    desktop |= {"PrelogonHandoff": pipe, "PrelogonApi": "h" * 100, "PrelogonAgent": "p" * 40}
    presence = {**common, "ApiUrl": "h" * 100, "AgentId": "p" * 64, "Handoff": path}
    for mark, value in {
        "__DESKTOP__": base64.b64encode(json.dumps(desktop).encode()).decode(),
        "__PRESENCE__": base64.b64encode(json.dumps(presence).encode()).decode(),
        "__GRANTS__": ",".join(IDS),
        "__DIRECT_RULE__": "UniOver-Direct-UDP-In-" + sid,
        "__AGENT_PYTHON__": path,
    }.items():
        assert text.count(mark) == 1
        text = text.replace(mark, value)
    # Windows refuses a command line over 32767 characters; the rest of the line takes under 300.
    assert len(base64.b64encode(text.encode("utf-16-le"))) < 32767 - 300


@needs_windows
def test_the_items_of_the_account_are_a_group_of_their_own(results: dict[str, Any]) -> None:
    for name in ("shipped", "all-parts", "all-off", "missing"):
        early = html.unescape(results[name]["pages"][1])
        asked, _, account = early.partition("sem pedir permiss\u00e3o")
        assert all(ALL_TEXTS[i] in account for i in ACCOUNT)
        assert not any(ALL_TEXTS[i] in asked for i in ACCOUNT)
        assert not any(ALL_TEXTS[i] in account for i in (*IDS, *SERVICES))


@needs_windows
@pytest.mark.parametrize("name", ["presence-off", "presence-off-in-the-list"])
def test_the_presence_service_turned_off_leaves_the_request(
    results: dict[str, Any], name: str
) -> None:
    result = results[name]
    _asked_once(result, desktop=True)
    _check(result, IDS)
    assert result["presence"] is None
    assert "presence plan" not in result["steps"]
    assert not any(ALL_TEXTS[PRESENCE] in html.unescape(page) for page in result["pages"])
    assert not any("presenca" in line for line in result["summary"])


@needs_windows
def test_the_presence_service_alone_has_the_same_time_limit(results: dict[str, Any]) -> None:
    result = results["presence-only"]
    _asked_once(result, desktop=False, grants=False)
    assert result["presence"]["Action"] == "install"
    assert result["log"] == [PRESENCE_DONE]
    assert result["waited"] == 90_000


@needs_windows
@pytest.mark.parametrize(
    ("name", "words"),
    [
        ("presence-declined", "Sem a permissao de administrador, o servico de presenca"),
        ("presence-fails", "O servico de presenca nao foi instalado agora"),
        ("presence-throws", "O servico de presenca nao foi instalado agora"),
        ("presence-changed", "Os arquivos do servico de presenca mudaram"),
        ("presence-refused", "O servico de presenca nao foi instalado agora"),
        ("presence-unfinished", "O servico de presenca ainda nao terminou"),
        ("presence-killed", "O servico de presenca nao foi instalado agora"),
    ],
)
def test_without_the_presence_service_the_installation_still_ends(
    results: dict[str, Any], name: str, words: str
) -> None:
    result = results[name]
    _asked_once(result, desktop=True)
    assert result["log"]
    (line,) = [line for line in result["summary"] if "presenca" in line]
    assert words in line
    assert f"  - {PRESENCE_OK}" not in result["summary"]


@needs_windows
def test_a_failure_of_one_service_keeps_the_other_parts(results: dict[str, Any]) -> None:
    for name in ("presence-fails", "presence-throws", "presence-refused"):
        assert results[name]["said"] == [SYSTEM_OK]
        assert f"  - {DESKTOP_OK}" in results[name]["summary"]
    result = results["desktop-fails-with-presence"]
    assert result["said"] == [SYSTEM_OK]
    assert f"  - {PRESENCE_OK}" in result["summary"]
    assert f"  - {DESKTOP_OK}" not in result["summary"]


@needs_windows
def test_the_sign_in_access_goes_in_the_step_of_the_desktop_service(
    results: dict[str, Any],
) -> None:
    for name in ("both", "all-parts"):
        sent = dict(results[name]["prelogon"])
        assert sent.pop("PrelogonToken") == "other"
        handoff = sent.pop("PrelogonHandoff")
        assert re.fullmatch(r"\\\\\.\\pipe\\uniover-presence-[0-9a-f]{32}", handoff)
        assert sent == PRELOGON_VALUES
        assert ALL_TEXTS[PRELOGON] in html.unescape(results[name]["shown"][0])
        assert results[name]["prompts"] == 1
    assert "desligado" in ALL_TEXTS[PRELOGON]
    for name in DESKTOP_CASES:
        if "plan" in results[name]["steps"] and name not in {
            "check-refused",
            "check-refused-alone",
        }:
            assert not results[name]["prelogon_left"]
            assert not any("handoff.bin" in text for text in results[name]["elevated"])


@needs_windows
def test_without_the_sign_in_access_the_desktop_service_is_installed(
    results: dict[str, Any],
) -> None:
    for name in ("prelogon-off-in-the-list", "prelogon-refused"):
        result = results[name]
        _asked_once(result, desktop=True)
        assert result["prelogon"] == {}
        assert ALL_TEXTS[PRELOGON] not in html.unescape(result["shown"][0])
        assert f"  - {DESKTOP_OK}" in result["summary"]
    assert results["prelogon-off-in-the-list"]["log"] == [DESKTOP_DONE]
    asked = "plan with the sign-in access"
    assert asked not in results["prelogon-off-in-the-list"]["steps"]
    assert asked in results["prelogon-refused"]["steps"]
    assert "tela de entrada" in results["prelogon-refused"]["log"][0]
    off = html.unescape(" ".join(results["desktop-off"]["pages"]))
    assert ALL_TEXTS[PRELOGON] not in off
    (line,) = [line for line in results["prelogon-fails"]["summary"] if DESKTOP_TEXT in line]
    assert "segue desligado" in line


@needs_windows
def test_a_long_address_leaves_out_only_what_does_not_fit(results: dict[str, Any]) -> None:
    for name, services in (("long-address", [PRESENCE, DESKTOP]), ("longer-address", [DESKTOP])):
        result = results[name]
        _asked_once(result, desktop=True)
        _check(result, IDS)
        assert result["length"] < 32767
        assert result["said"] == [SYSTEM_OK]
        page = html.unescape(result["shown"][0])
        assert [i for i in (*SERVICES, PRELOGON) if ALL_TEXTS[i] in page] == services
        assert result["prelogon"] == {}
        assert f"  - {DESKTOP_OK}" in result["summary"]
        assert (f"  - {PRESENCE_OK}" in result["summary"]) is (PRESENCE in services)
        assert not result["prelogon_left"]
        assert not result["handoff"]
    assert results["long-address"]["presence"]["token"] == "sealed"
    assert results["longer-address"]["presence"] is None


def test_the_desktop_script_takes_the_values_of_the_sign_in_access() -> None:
    head = (AGENT / "tools" / "install-desktop.ps1").read_text(encoding="ascii").split("\n)\n")[0]
    assert all(f"[string]${name} = ''" in head for name in (*PRELOGON_VALUES, "PrelogonHandoff"))


@needs_windows
def test_the_token_handoff_never_outlives_the_request(results: dict[str, Any]) -> None:
    asked = [name for name in DESKTOP_CASES if "presence plan" in results[name]["steps"]]
    # Without a plan nobody learns the path: the agent itself discards it.
    asked.remove("presence-refused")
    asked.remove("presence-elsewhere")
    # A file elsewhere is only read, with the rights of the account: nothing removes it.
    assert results["presence-elsewhere"]["presence"]["token"] == "sealed"
    assert results["presence-elsewhere"]["handoff"]
    assert "nao saiu" in results["presence-elsewhere"]["log"][-1]
    assert len(asked) >= 9
    assert not any(results[name]["handoff"] for name in asked)
    for name in asked:
        for text in (*results[name]["elevated"], *results[name]["log"], *results[name]["pages"]):
            assert "handoff.bin" not in text


def test_the_presence_script_takes_every_value_the_request_hands_over() -> None:
    script = INSTALLER.read_text(encoding="ascii")
    passed = re.search(r"\$name in @\((.*?)\)", _body(script, "Get-PresencePlan"))
    assert passed
    names = re.findall(r"'([^']*)'", passed[1])
    assert {*names, "InputsDigest"} == {*PRESENCE_VALUES}
    head = (AGENT / "tools" / "install-presence.ps1").read_text("ascii").split("\n)\n")[0]
    assert all(f"[string]${name} = ''" in head for name in (*names, "Handoff", "InputsDigest"))
