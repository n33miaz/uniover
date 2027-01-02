"""The Windows grants of the installer come from `tools/windows-permissions.json`.

The whole `Invoke-AutomaticInstall` and the elevated script run for real in Windows PowerShell 5.1,
but every command that would reach the system (firewall, power, network adapter, registry, download,
agent commands, elevation) is a stand-in that only records the call.
"""

import html
import re
from typing import Any

import pytest

from .support_windows_permissions import (
    ACCOUNT,
    AGENT,
    ALL_TEXTS,
    BROKEN,
    CALLS,
    DESKTOP,
    IDS,
    INSTALLER,
    MANIFEST,
    PRELOGON,
    PRESENCE,
    SERVICES,
    SHIPPED,
    TEXTS,
    _body,
    _check,
    needs_windows,
    run_installer,
)


@pytest.fixture(scope="module")
def results(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Any]:
    return run_installer(tmp_path_factory.mktemp("permissions"))


def test_the_manifest_and_every_closed_list_have_the_same_grants() -> None:
    script = INSTALLER.read_text(encoding="ascii")
    quoted = r"'([^']*)'"
    default = re.search(r"\[string\[\]\]\$Grants = @\((.*?)\)", script)
    known = re.search(r"(?m)^\$known = @\((.*?)\)", script)
    texts = re.search(r"(?ms)^\$windowsGrants = \[ordered\]@\{\n(.*?)^\}", script)
    assert default
    assert known
    assert texts
    assert re.findall(quoted, default[1]) == IDS
    assert re.findall(quoted, known[1]) == IDS
    fallback = dict(re.findall(quoted + " = " + quoted, texts[1]))
    assert {key: html.unescape(value) for key, value in fallback.items()} == ALL_TEXTS
    assert _names(script, "serviceGrants") == [*SERVICES, PRELOGON]
    assert _names(script, "accountGrants") == ACCOUNT
    elevated = script[script.index("$elevated = @'") : script.index("\nexit $failed")]
    assert re.findall(r"\$grants -ccontains " + quoted, elevated) == IDS


def _names(script: str, variable: str) -> list[str]:
    found = re.search(rf"(?m)^\${variable} = @\((.*?)\)", script)
    assert found
    return re.findall(r"'([^']*)'", found[1])


def test_every_elevated_action_has_a_line_in_the_manifest_and_the_reverse() -> None:
    script = INSTALLER.read_text(encoding="ascii")
    block = script[script.index("\n$failed = 0\n") : script.index("\nexit $failed")]
    # What stands at the first level of the elevated text: a setting by its name, or a pinned step.
    actions = re.findall(r"(?m)^if \((.*?)\) \{(?:$| switch )", block)
    steps = {"$presence": PRESENCE, "$desktop": DESKTOP}
    listed = [
        steps.get(action) or re.sub(r".*-ccontains '([^']*)'$", r"\1", action)
        for action in actions
        if "$grants.Count" not in action
    ]
    assert listed == [*IDS, *SERVICES]
    # The sign-in access has no step of its own: `install-desktop.ps1` installs it.
    assert [i for i, g in ALL_TEXTS.items() if i not in {PRELOGON, *ACCOUNT}] == listed
    for step in steps:
        assert block.count(f"Invoke-PinnedStep {step}") == 1
    assert block.count("Invoke-PinnedStep") == len(steps)


def test_every_item_of_the_account_is_created_by_the_installer() -> None:
    flow = _body(INSTALLER.read_text(encoding="ascii"), "Invoke-AutomaticInstall")
    made = {
        "phone-files": "Grant-PhoneFiles $uv $grants",
        "start-at-sign-in": "Register-AgentTask",
        "start-menu-entry": "Write-StartMenuShortcut",
        "tray-notices": "Start-AgentTask",  # the supervisor it starts opens the icon
    }
    assert list(made) == ACCOUNT
    assert all(f"\n    {step}\n" in flow for step in made.values())


def test_the_files_are_told_with_both_powers_and_every_folder() -> None:
    text = ALL_TEXTS["phone-files"]
    for word in ("ver", "trazer", "enviar", "organizar", "renomear", "copiar", "mover", "Lixeira"):
        assert word in text
    for folder in ("uniover", "\u00c1rea de trabalho", "Documentos", "Downloads", "Imagens"):
        assert folder in text
    assert "M\u00fasicas e V\u00eddeos" in text
    assert "sem perguntar de novo" in text


@needs_windows
def test_the_files_are_given_after_the_accepted_request_and_never_after_a_refused_one(
    results: dict[str, Any],
) -> None:
    given = "pc-files grant"
    for name in ("shipped", "all-off"):
        steps = results[name]["steps"]
        assert steps.count(given) == 1
        pair = next(step for step in steps if step.startswith("pair "))
        assert steps.index(pair) < steps.index(given)
        if "request" in steps:
            assert steps.index("request") < steps.index(given)
    for name in ("declined", "desktop-only-declined"):
        assert given not in results[name]["steps"]


def test_the_presence_service_is_on_by_default_and_has_its_switch() -> None:
    script = INSTALLER.read_text(encoding="ascii")
    for switch in ("SecureDesktop", "Presence"):
        assert f"[ValidateSet('on', 'off')][string]${switch} = 'on'," in script
    assert "mesmo sem ningu\u00e9m conectado ao Windows" in ALL_TEXTS[PRESENCE]
    assert "n\u00e3o v\u00ea tela nem arquivos" in ALL_TEXTS[PRESENCE]


def test_every_grant_of_the_manifest_is_complete_and_on() -> None:
    assert len(set(IDS)) == len(IDS)
    for grant in SHIPPED["grants"]:
        assert set(grant) == {"id", "text", "administrator", "enabled"}
        assert re.fullmatch(r"[a-z]+(-[a-z]+)*", grant["id"])
        assert grant["text"] == grant["text"].strip() != ""
        assert type(grant["administrator"]) is bool
        assert grant["enabled"] is True


@needs_windows
def test_the_shipped_manifest_is_listed_and_applied_whole(results: dict[str, Any]) -> None:
    _check(results["shipped"], IDS)
    assert results["shipped"]["log"] == []
    assert results["shipped"]["said"] == ["Energia, rede e firewall ajustados para o agente."]
    path = MANIFEST.relative_to(AGENT.parents[1]).as_posix()
    address = f"https://raw.githubusercontent.com/n33miaz/uniover/develop/{path}"
    assert results["shipped"]["asked"] == [address]
    _check(results["default-on"], IDS)


@needs_windows
@pytest.mark.parametrize("grant", IDS)
def test_a_disabled_grant_is_neither_listed_nor_applied(
    results: dict[str, Any], grant: str
) -> None:
    result = results[f"off-{grant}"]
    _check(result, [i for i in IDS if i != grant])
    assert ("python" in result["calls"]) is (grant != "direct-channel-firewall")
    assert result["log"] == []


@needs_windows
def test_without_any_grant_windows_asks_nothing(results: dict[str, Any]) -> None:
    result = results["all-off"]
    assert result["prompts"] == 0
    assert result["calls"] == []
    assert not any("sua permiss" in page or "Aceite" in page for page in result["pages"])


@needs_windows
def test_an_unknown_grant_is_refused_and_logged(results: dict[str, Any]) -> None:
    for name in ("unknown", "wrong-case"):
        _check(results[name], IDS)
        assert len(results[name]["log"]) == 1
        assert "Permissao desconhecida recusada" in results[name]["log"][0]
    assert "calc" not in "".join(results["unknown"]["pages"] + results["unknown"]["elevated"])


@needs_windows
def test_the_elevated_step_refuses_an_unknown_grant_by_itself(results: dict[str, Any]) -> None:
    result = results["direct-unknown"]
    assert result["calls"] == CALLS["tv-discovery-firewall"]
    assert "codigo 16" in result["log"][0]


@needs_windows
def test_a_grant_out_of_the_manifest_is_not_applied_unseen(results: dict[str, Any]) -> None:
    _check(results["removed"], IDS[1:])


@needs_windows
@pytest.mark.parametrize("name", ["missing", "old-package", *(f"broken-{key}" for key in BROKEN)])
def test_without_a_good_manifest_everything_applies_and_the_log_says_so(
    results: dict[str, Any], name: str
) -> None:
    _check(results[name], IDS)
    assert len(results[name]["log"]) == 1
    assert "usando a lista padrao" in results[name]["log"][0]


@needs_windows
def test_the_package_of_the_installer_brings_the_manifest(results: dict[str, Any]) -> None:
    _check(results["package"], IDS[1:])
    assert results["package"]["asked"] == []
    assert results["package"]["log"] == []


@needs_windows
def test_running_twice_leaves_one_rule_of_each(results: dict[str, Any]) -> None:
    result = results["twice"]
    assert result["prompts"] == 2
    assert len(result["rules"]) == len(set(result["rules"])) == 2
    assert result["log"] == []


@needs_windows
def test_only_fixed_ids_reach_the_elevated_step(results: dict[str, Any]) -> None:
    (elevated,) = results["shipped"]["elevated"]
    assert f"'{','.join(IDS)}' -split ','" in elevated
    assert not any(text in elevated for text in TEXTS.values())
    page = results["markup"]["shown"][0]
    assert "&lt;script&gt;" in page
    assert "<script>" not in page
