"""Serviço de presença: configuração, cifra, leitura do Windows, elevação, serviço e API."""

import json
import logging
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path, PureWindowsPath
from typing import Any

import httpx
import pytest

from uniover_agent.adapters import presence_files
from uniover_agent.adapters.presence_elevation import build_parameters, powershell_path
from uniover_agent.adapters.presence_files import (
    CONFIG_FILE,
    SERVICE_NAME,
    TOKEN_FILE,
    PresenceConfigError,
    TempHandoffStore,
    load_config,
    parse_config,
    read_token,
)
from uniover_agent.adapters.presence_http import HttpPresenceTokenApi
from uniover_agent.adapters.presence_windows import classify_open, lock_state, session_object_name
from uniover_agent.adapters.single_instance import slug_mutex_name
from uniover_agent.adapters.transport_ws import build_presence_url
from uniover_agent.adapters.windows_service import control_action, state_name
from uniover_agent.composition import presence as presence_module
from uniover_agent.core.presence_service import PresenceTimings
from uniover_agent.ports.presence import PresenceApiError

AGENT_ID = "sala-pc"
TOKEN = "uo_prs_" + "b" * 43
DEVICE = "device-token-de-teste"
SCRIPT = Path(__file__).resolve().parents[1] / "tools" / "install-presence.ps1"


# ---------------------------------------------------------------------------------------------
# Configuração
# ---------------------------------------------------------------------------------------------


def test_config_with_defaults() -> None:
    config = parse_config({"api_url": "https://api.exemplo.com/", "agent_id": AGENT_ID})
    assert config.api_url == "https://api.exemplo.com"
    assert config.agent_id == AGENT_ID
    assert config.allow_insecure is False
    assert config.timings == PresenceTimings()


def test_config_accepts_timings_within_bounds() -> None:
    config = parse_config(
        {"api_url": "https://a.b", "agent_id": AGENT_ID, "report_seconds": 60, "poll_seconds": 2.5}
    )
    assert config.timings.report_seconds == 60.0
    assert config.timings.poll_seconds == 2.5


@pytest.mark.parametrize(
    "raw",
    [
        {"agent_id": AGENT_ID},
        {"api_url": "http://a.b", "agent_id": AGENT_ID},
        {"api_url": "https://", "agent_id": AGENT_ID},
        {"api_url": "ftp://a.b", "agent_id": AGENT_ID, "allow_insecure": True},
        {"api_url": "https://a.b", "agent_id": "Sala PC"},
        {"api_url": "https://a.b", "agent_id": "a" * 65},
        {"api_url": "https://a.b", "agent_id": AGENT_ID, "allow_insecure": "sim"},
        {"api_url": "https://a.b", "agent_id": AGENT_ID, "report_seconds": 1},
        {"api_url": "https://a.b", "agent_id": AGENT_ID, "poll_seconds": True},
        {"api_url": "https://a.b", "agent_id": AGENT_ID, "rejected_seconds": "900"},
    ],
)
def test_config_refuses_anything_out_of_shape(raw: dict[str, Any]) -> None:
    with pytest.raises(PresenceConfigError):
        parse_config(raw)


def test_http_only_with_explicit_insecure_flag() -> None:
    config = parse_config(
        {"api_url": "http://127.0.0.1:5000", "agent_id": AGENT_ID, "allow_insecure": True}
    )
    assert config.allow_insecure is True


@pytest.mark.parametrize(
    "api_url", ["http://api.exemplo.com", "http://192.168.0.10:5000", "http://localhost.evil.test"]
)
def test_insecure_http_is_refused_for_a_host_outside_this_pc(api_url: str) -> None:
    with pytest.raises(PresenceConfigError, match="local"):
        parse_config({"api_url": api_url, "agent_id": AGENT_ID, "allow_insecure": True})


@pytest.mark.parametrize("api_url", ["http://localhost:5000", "http://[::1]:5000"])
def test_insecure_http_reaches_loopback_hosts(api_url: str) -> None:
    assert parse_config({"api_url": api_url, "agent_id": AGENT_ID, "allow_insecure": True})


def test_load_config_reads_the_file_and_reports_absence(tmp_path: Path) -> None:
    with pytest.raises(PresenceConfigError, match="não está configurado"):
        load_config(tmp_path)
    (tmp_path / CONFIG_FILE).write_text("[1, 2]", encoding="utf-8")
    with pytest.raises(PresenceConfigError, match="fora do formato"):
        load_config(tmp_path)
    (tmp_path / CONFIG_FILE).write_text("{quebrado", encoding="utf-8")
    with pytest.raises(PresenceConfigError, match=r"ValueError|JSONDecodeError"):
        load_config(tmp_path)
    (tmp_path / CONFIG_FILE).write_text(
        json.dumps({"api_url": "https://a.b", "agent_id": AGENT_ID}), encoding="utf-8"
    )
    assert load_config(tmp_path).agent_id == AGENT_ID


def test_default_data_dir_is_under_programdata(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PROGRAMDATA", r"D:\Dados")
    assert presence_files.default_data_dir() == Path(r"D:\Dados") / "UniOver" / "presence"


# ---------------------------------------------------------------------------------------------
# Token cifrado
# ---------------------------------------------------------------------------------------------


def test_read_token_decrypts_and_checks_the_format(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(presence_files, "unseal", lambda blob: blob.decode()[::-1])
    assert read_token(tmp_path) is None  # sem arquivo
    (tmp_path / TOKEN_FILE).write_bytes(TOKEN[::-1].encode())
    assert read_token(tmp_path) == TOKEN
    (tmp_path / TOKEN_FILE).write_bytes(b"outra-coisa")
    assert read_token(tmp_path) is None
    (tmp_path / TOKEN_FILE).write_bytes(b"")
    assert read_token(tmp_path) is None
    (tmp_path / TOKEN_FILE).write_bytes(b"x" * 5000)
    assert read_token(tmp_path) is None


def test_read_token_treats_a_foreign_blob_as_absent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(blob: bytes) -> str:
        raise OSError("blob de outro PC")

    monkeypatch.setattr(presence_files, "unseal", refuse)
    (tmp_path / TOKEN_FILE).write_bytes(b"\x01\x02")
    assert read_token(tmp_path) is None


@pytest.mark.skipif(sys.platform != "win32", reason="DPAPI só existe no Windows")
def test_dpapi_round_trip_with_machine_scope() -> None:
    blob = presence_files.seal(TOKEN)
    assert TOKEN.encode() not in blob
    assert presence_files.unseal(blob) == TOKEN


def test_handoff_store_creates_a_fresh_folder_and_removes_only_its_file(tmp_path: Path) -> None:
    store = TempHandoffStore()
    first = store.write(b"blob")
    second = store.write(b"blob")
    try:
        assert first.parent != second.parent
        assert first.read_bytes() == b"blob"
    finally:
        store.discard(first)
    assert not first.parent.exists()
    (second.parent / "estranho.txt").write_text("x", encoding="utf-8")
    store.discard(second)
    assert not second.exists()
    assert second.parent.exists()  # algo que não foi criado aqui: a pasta fica
    (second.parent / "estranho.txt").unlink()
    second.parent.rmdir()


def test_a_failed_handoff_write_leaves_no_folder_or_partial_blob(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))

    def partial(self: Path, data: bytes) -> int:
        with self.open("wb") as handle:
            handle.write(data[:3])
        raise OSError("disco cheio")

    monkeypatch.setattr(Path, "write_bytes", partial)
    with pytest.raises(OSError, match="disco cheio"):
        TempHandoffStore().write(b"sealed-blob")
    assert list(tmp_path.iterdir()) == []


_ACE_SID = re.compile(r"\(A;[^;]*;[^;]*;;;([^)]+)\)")


def _sddl(path: Path) -> tuple[str, str]:
    """A SDDL do caminho e o SID do usuário atual, pelo Windows PowerShell."""
    script = (
        "$ErrorActionPreference = 'Stop';"
        "(Get-Acl -LiteralPath $env:UNIOVER_TEST_PATH).Sddl;"
        "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value"
    )
    env = {k: v for k, v in os.environ.items() if k.upper() != "PSMODULEPATH"}
    completed = subprocess.run(  # noqa: S603 - o PowerShell do sistema, com um comando fixo
        [str(powershell_path()), "-NoProfile", "-NonInteractive", "-Command", script],
        capture_output=True,
        text=True,
        env={**env, "UNIOVER_TEST_PATH": str(path)},
        check=True,
        timeout=60,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    sddl, user = completed.stdout.split()
    return sddl, user


@pytest.mark.skipif(sys.platform != "win32", reason="ACL do Windows")
def test_the_handoff_folder_grants_only_the_user_administrators_and_system(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Sem herdar do %TEMP% (que em alguns PCs dá controle total a um SID de capacidade) e sem
    # OWNER RIGHTS: o passo elevado só aceita SIDs da lista de permitidos.
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    store = TempHandoffStore()
    path = store.write(b"blob")
    try:
        folder, user = _sddl(path.parent)
        blob, _ = _sddl(path)
    finally:
        store.discard(path)
    assert "D:P(" in folder
    expected = _expected_ace_sids(user)
    assert set(_ACE_SID.findall(folder)) == expected
    assert set(_ACE_SID.findall(blob)) == expected


_BUILTIN_ADMIN_SID = re.compile(r"S-1-5-21(?:-\d+){3}-500")


def _expected_ace_sids(user_sid: str) -> set[str]:
    """Os SIDs esperados nos ACEs; o Windows abrevia o Administrador embutido (-500) como LA."""
    user = "LA" if _BUILTIN_ADMIN_SID.fullmatch(user_sid) else user_sid
    return {user, "BA", "SY"}


def test_expected_ace_sids_keep_an_ordinary_user_sid_literal() -> None:
    sid = "S-1-5-21-3844424287-2097225502-1594716964-1001"
    assert _expected_ace_sids(sid) == {sid, "BA", "SY"}


def test_expected_ace_sids_abbreviate_the_builtin_administrator_as_la() -> None:
    sid = "S-1-5-21-3844424287-2097225502-1594716964-500"
    folder = "D:PAI(A;OICI;FA;;;LA)(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)"
    # Sem a correção a expectativa seria {sid, "BA", "SY"} e divergiria do que o Windows imprime.
    assert set(_ACE_SID.findall(folder)) != {sid, "BA", "SY"}
    assert set(_ACE_SID.findall(folder)) == _expected_ace_sids(sid)


def test_expected_ace_sids_do_not_open_the_la_shortcut_to_other_sids() -> None:
    for sid in (
        "S-1-5-21-3844424287-2097225502-1594716964-5000",
        "S-1-5-21-3844424287-2097225502-1594716964-1500",
        "S-1-5-32-500",
    ):
        assert _expected_ace_sids(sid) == {sid, "BA", "SY"}


def test_discarding_the_handoff_waits_out_a_short_lock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    monkeypatch.setattr(time, "sleep", lambda _seconds: None)
    store = TempHandoffStore()
    path = store.write(b"blob")
    unlink = Path.unlink
    locks = [PermissionError(13, "em uso pelo antivírus")] * 2

    def flaky(self: Path, missing_ok: bool = False) -> None:
        if locks:
            raise locks.pop()
        unlink(self, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", flaky)
    store.discard(path)
    assert list(tmp_path.iterdir()) == []


def test_a_handoff_that_stays_locked_is_logged_not_raised(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    monkeypatch.setattr(time, "sleep", lambda _seconds: None)
    store = TempHandoffStore()
    path = store.write(b"blob")

    def locked(self: Path, missing_ok: bool = False) -> None:
        raise PermissionError(13, "em uso pelo antivírus")

    with monkeypatch.context() as patch:
        patch.setattr(Path, "unlink", locked)
        with caplog.at_level(logging.WARNING):
            store.discard(path)
    assert "PermissionError" in caplog.text
    assert path.exists()  # o arquivo ficou: a pasta também
    store.discard(path)
    assert not path.parent.exists()


# ---------------------------------------------------------------------------------------------
# Leitura do Windows
# ---------------------------------------------------------------------------------------------


def test_session_object_name_targets_the_agent_mutex_in_that_session() -> None:
    local = slug_mutex_name(AGENT_ID)
    assert local.startswith("Local\\")
    expected = "Session\\3\\" + local.removeprefix("Local\\")
    assert session_object_name(3, AGENT_ID) == expected


@pytest.mark.parametrize(
    ("error", "control", "expected"),
    [
        (None, None, True),
        (2, None, False),
        (3, None, False),
        (5, 2, True),
        (5, 3, True),
        (5, 5, None),
        (6, None, None),
    ],
)
def test_classify_open(error: int | None, control: int | None, expected: bool | None) -> None:
    assert classify_open(error, control) is expected


@pytest.mark.parametrize(("flags", "expected"), [(0, True), (1, False), (-1, None), (7, None)])
def test_lock_state(flags: int, expected: bool | None) -> None:
    assert lock_state(flags) is expected


@pytest.mark.skipif(sys.platform != "win32", reason="WTS só existe no Windows")
def test_the_real_probe_reads_this_pc_without_failing() -> None:
    from uniover_agent.adapters.presence_windows import WindowsPcProbe  # noqa: PLC0415

    probe = WindowsPcProbe(AGENT_ID)
    assert probe.uptime_seconds() > 0
    for session in probe.user_sessions():
        assert session.session_id > 0
        assert probe.agent_running(session.session_id) in {True, False, None}


# ---------------------------------------------------------------------------------------------
# Elevação e serviço
# ---------------------------------------------------------------------------------------------


def test_elevation_runs_only_the_script_hidden_and_without_profile(tmp_path: Path) -> None:
    script = tmp_path / "pasta com espaço" / "install-presence.ps1"
    line = build_parameters(script, ["-Action", "install", "-Handoff", r"C:\Temp\x y\h.bin"])
    assert line.startswith("-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden")
    assert f'-File "{script}"' in line
    assert line.endswith(r'-Handoff "C:\Temp\x y\h.bin"')


def test_powershell_comes_from_system32(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SystemRoot", r"C:\Windows")
    expected = PureWindowsPath(r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe")
    # Comparado como caminho do Windows: no Linux da esteira `Path` não entende a barra invertida.
    assert PureWindowsPath(str(powershell_path())) == expected


@pytest.mark.parametrize(
    ("control", "action"), [(1, "stop"), (5, "stop"), (4, "interrogate"), (2, "ignore")]
)
def test_service_controls(control: int, action: str) -> None:
    assert control_action(control) == action


@pytest.mark.parametrize(
    ("state", "name"),
    [(1, "stopped"), (2, "starting"), (3, "stopping"), (4, "running"), (7, "unknown")],
)
def test_service_states(state: int, name: str) -> None:
    assert state_name(state) == name


# ---------------------------------------------------------------------------------------------
# API
# ---------------------------------------------------------------------------------------------


def test_presence_url_uses_the_websocket_scheme_and_route() -> None:
    assert (
        build_presence_url("https://api.exemplo.com/", AGENT_ID)
        == f"wss://api.exemplo.com/api/v1/devices/agents/{AGENT_ID}/presence"
    )
    assert (
        build_presence_url("http://127.0.0.1:5000/base", AGENT_ID)
        == f"ws://127.0.0.1:5000/base/api/v1/devices/agents/{AGENT_ID}/presence"
    )


def api_with(handler: Any) -> tuple[HttpPresenceTokenApi, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def record(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        response: httpx.Response = handler(request)
        return response

    return HttpPresenceTokenApi("http://api.teste", AGENT_ID, httpx.MockTransport(record)), seen


async def test_issue_sends_the_device_token_and_returns_the_presence_token() -> None:
    api, seen = api_with(lambda _: httpx.Response(200, json={"token": TOKEN}))
    assert await api.issue(DEVICE) == TOKEN
    [request] = seen
    assert request.method == "POST"
    assert request.url.path == f"/api/v1/devices/agents/{AGENT_ID}/presence-token"
    assert request.headers["Authorization"] == f"Bearer {DEVICE}"


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(200, json={"token": "uo_dev_" + "b" * 43}),
        httpx.Response(200, json={"token": None}),
        httpx.Response(200, text="nada"),
        httpx.Response(401),
        httpx.Response(403),
        httpx.Response(404),
        httpx.Response(500),
    ],
)
async def test_issue_refuses_unexpected_answers_without_echoing_them(
    response: httpx.Response,
) -> None:
    api, _ = api_with(lambda _: response)
    with pytest.raises(PresenceApiError) as caught:
        await api.issue(DEVICE)
    assert DEVICE not in str(caught.value)
    assert "uo_" not in str(caught.value)


async def test_issue_reports_a_network_failure_as_api_error() -> None:
    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("recusado", request=request)

    api, _ = api_with(down)
    with pytest.raises(PresenceApiError, match="ConnectError"):
        await api.issue(DEVICE)


async def test_revoke_uses_delete_and_expects_no_content() -> None:
    api, seen = api_with(lambda _: httpx.Response(204))
    await api.revoke(DEVICE)
    assert seen[0].method == "DELETE"
    api, _ = api_with(lambda _: httpx.Response(200))
    with pytest.raises(PresenceApiError):
        await api.revoke(DEVICE)


# ---------------------------------------------------------------------------------------------
# O script com elevação
# ---------------------------------------------------------------------------------------------


def script_text() -> str:
    return SCRIPT.read_text(encoding="utf-8")


def test_script_is_ascii_for_windows_powershell() -> None:
    assert script_text().isascii()


def test_script_and_service_agree_on_the_service_name() -> None:
    assert f"$ServiceName = '{SERVICE_NAME}'" in script_text()
    assert presence_module.SCRIPT_NAME == SCRIPT.name


def test_script_runs_the_service_as_localservice_with_delayed_start() -> None:
    text = script_text()
    assert "$ServiceAccount = 'NT AUTHORITY\\LocalService'" in text
    assert "'start=', 'delayed-auto'" in text
    assert "'sidtype', $ServiceName, 'unrestricted'" in text
    assert "$ServiceCommand = 'presence-service'" in text
    assert "-I -m uniover_agent.main ' + $ServiceCommand" in text


def test_script_never_deletes_recursively_with_remove_item() -> None:
    # A única remoção de árvore é `Remove-TreeNoFollow`, presa às pastas do próprio serviço.
    text = script_text()
    assert not re.search(r"Remove-Item[^\n]*-Recurse", text, re.IGNORECASE)
    assert "$allowed -notcontains $full" in text


def test_script_checks_the_dependencies_by_hash() -> None:
    text = script_text()
    assert "'--require-hashes'" in text
    assert "'--frozen'" in text
    assert "'--only-binary', ':all:'" in text


@pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell só no Windows")
def test_script_parses_in_windows_powershell(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # O caminho vai como dado (variável de ambiente), nunca dentro de um literal do PowerShell:
    # um checkout em `O'Neil` não quebra o comando.
    copy = tmp_path / "O'Neil" / SCRIPT.name
    copy.parent.mkdir()
    copy.write_bytes(SCRIPT.read_bytes())
    monkeypatch.setenv("UNIOVER_TEST_SCRIPT", str(copy))
    command = (
        "$e=$null; $t=$null; "
        "[void][System.Management.Automation.Language.Parser]::ParseFile("
        "$env:UNIOVER_TEST_SCRIPT, [ref]$t, [ref]$e); $e.Count"
    )
    result = subprocess.run(  # noqa: S603 - o PowerShell do sistema, sem entrada externa
        [str(powershell_path()), "-NoProfile", "-NonInteractive", "-Command", command],
        capture_output=True,
        text=True,
        check=True,
        timeout=60,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    assert result.stdout.strip() == "0"
