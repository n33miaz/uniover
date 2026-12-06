"""Casos de borda da montagem do auto-diagnóstico (`care_setup`) que os outros testes não cobrem."""

import logging
import sys
from pathlib import Path
from typing import Any

import pytest

from uniover_agent import care_setup
from uniover_agent.adapters import current_pointer
from uniover_agent.adapters.run_state import PreviousRun
from uniover_agent.adapters.tv_discovery import (
    ANDROID_REMOTE_PORT,
    REFUSAL_WAIT_SECONDS,
    SAMSUNG_REST_PORT,
    PortState,
)
from uniover_agent.config import Settings
from uniover_agent.core.self_care import Check, CheckResult, Outcome


class _Recorder:
    """Guarda as ocorrências gravadas, no lugar do gravador real."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str, str, str | None]] = []

    def record(
        self, kind: str, severity: str, detail: str, *, component: str | None = None
    ) -> None:
        self.calls.append((kind, severity, detail, component))


class _Kit:
    def __init__(self) -> None:
        self.recorder = _Recorder()


class _RunState:
    def __init__(self, previous: PreviousRun | None) -> None:
        self._previous = previous
        self.versions: list[str] = []

    def begin(self, version: str) -> PreviousRun | None:
        self.versions.append(version)
        return self._previous


def _kit() -> Any:
    return _Kit()


def _settings(**overrides: Any) -> Settings:
    return Settings(**overrides)


def _outcome() -> Outcome:
    return Outcome("tv", CheckResult(ok=False, detail="sem resposta"))


@pytest.fixture
def stubbed_checks(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> dict[str, Any]:
    """Troca cada fábrica de verificação por uma que só anota os argumentos recebidos."""
    seen: dict[str, Any] = {"order": []}

    async def _never() -> CheckResult:
        return CheckResult(ok=True, detail="")

    def factory(label: str) -> Any:
        def build(*args: Any, **kwargs: Any) -> Check:
            seen[label] = (args, kwargs)
            seen["order"].append(label)
            return Check(label, _never)

        return build

    for label, attr in (
        ("installation", "installation_check"),
        ("startup", "startup_task_check"),
        ("supervisor", "supervisor_check"),
        ("connection", "connection_check"),
        ("api", "api_check"),
        ("tv", "tv_check"),
        ("tasks", "background_tasks_check"),
    ):
        monkeypatch.setattr(care_setup, attr, factory(label))
    monkeypatch.setattr(care_setup, "installation_base", lambda: tmp_path)
    monkeypatch.setattr(care_setup, "anchor_dir", lambda: tmp_path / "anchor")
    monkeypatch.setattr(care_setup, "_is_real_installation", lambda _anchor: False)
    monkeypatch.setattr(current_pointer, "current_app", lambda _root: tmp_path / "x")
    monkeypatch.delenv(care_setup.SUPERVISED_ENV, raising=False)
    return seen


# --- is_supervised ---------------------------------------------------------------------------


@pytest.mark.parametrize("value", ["0", "", "true", "2", " 1", "1 "])
def test_is_supervised_only_accepts_exactly_one(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    """Só o texto exato "1" vale: qualquer outro valor deixa o agente como não supervisionado."""
    monkeypatch.setenv(care_setup.SUPERVISED_ENV, value)

    assert care_setup.is_supervised() is False


def test_is_supervised_false_without_variable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(care_setup.SUPERVISED_ENV, raising=False)

    assert care_setup.is_supervised() is False


def test_is_supervised_true(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(care_setup.SUPERVISED_ENV, "1")

    assert care_setup.is_supervised() is True


# --- describe_problems -----------------------------------------------------------------------


def test_describe_problems_empty() -> None:
    assert care_setup.describe_problems([]) == []


def test_describe_problems_keeps_order_and_alignment() -> None:
    lines = care_setup.describe_problems([("a", True, "tudo certo"), ("b", False, "caiu")])

    assert lines == ["OK        a: tudo certo", "PROBLEMA  b: caiu"]
    # Os dois rótulos têm a mesma largura, para as colunas alinharem no terminal.
    assert lines[0].index("a:") == lines[1].index("b:")


def test_describe_problems_accepts_empty_detail_and_colons() -> None:
    lines = care_setup.describe_problems([("x", False, ""), ("y:z", True, "a: b")])

    assert lines == ["PROBLEMA  x: ", "OK        y:z: a: b"]


# --- build_checks ----------------------------------------------------------------------------


def test_build_checks_minimal_returns_empty_list(
    stubbed_checks: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Sem pasta de instalação, sem API, sem TV e sem tarefas: nada a verificar."""
    monkeypatch.setattr(current_pointer, "current_app", lambda _r: Path("/nao/existe"))

    checks = care_setup.build_checks(_settings(), api_url=None, watch=None, health=None)

    assert checks == []
    assert stubbed_checks["order"] == []


def test_build_checks_empty_api_url_is_treated_as_missing(
    stubbed_checks: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    """URL vazia não é endereço: nem a verificação de conexão nem a da API entram."""
    monkeypatch.setattr(current_pointer, "current_app", lambda _r: Path("/nao/existe"))

    checks = care_setup.build_checks(_settings(), api_url="", watch=object(), health=None)  # type: ignore[arg-type]

    assert checks == []


def test_build_checks_without_watch_uses_api_check(
    stubbed_checks: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(current_pointer, "current_app", lambda _r: Path("/nao/existe"))

    checks = care_setup.build_checks(
        _settings(), api_url="https://api.test", watch=None, health=None
    )

    assert [c.name for c in checks] == ["api"]
    assert "connection" not in stubbed_checks


async def test_build_checks_api_check_probes_the_given_url(
    stubbed_checks: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(current_pointer, "current_app", lambda _r: Path("/nao/existe"))
    probed: list[str] = []

    async def reachable(url: str) -> bool:
        probed.append(url)
        return False

    care_setup.build_checks(
        _settings(), api_url="https://api.test", watch=None, health=None, reachable_api=reachable
    )
    probe = stubbed_checks["api"][0][0]

    assert await probe() is False
    assert probed == ["https://api.test"]


async def test_build_checks_connection_probe_uses_injected_reachable_api(
    stubbed_checks: dict[str, Any], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(current_pointer, "current_app", lambda _r: Path("/nao/existe"))
    probed: list[str] = []

    async def reachable(url: str) -> bool:
        probed.append(url)
        return True

    watch = object()
    care_setup.build_checks(
        _settings(),
        api_url="https://api.test",
        watch=watch,  # type: ignore[arg-type]
        health=None,
        reachable_api=reachable,
    )
    args, kwargs = stubbed_checks["connection"]

    assert args[0] is watch
    assert await args[1]() is True
    assert probed == ["https://api.test"]
    assert kwargs["restarts_marker"] == tmp_path / "runtime" / "self-care-restart.txt"
    assert "api" not in stubbed_checks


def test_build_checks_connection_restart_needs_supervisor_and_signals(
    stubbed_checks: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    """O pedido de reinício só existe com supervisor E com sinais: faltando um, fica `None`."""
    monkeypatch.setattr(current_pointer, "current_app", lambda _r: Path("/nao/existe"))

    class _Signals:
        def request_restart(self) -> None:  # pragma: no cover - não é chamado aqui
            raise AssertionError

    watch: Any = object()
    signals: Any = _Signals()

    # Sem supervisor, mesmo com sinais.
    care_setup.build_checks(
        _settings(), api_url="https://a.test", watch=watch, health=None, signals=signals
    )
    assert stubbed_checks["connection"][1]["request_restart"] is None

    # Com supervisor, sem sinais.
    monkeypatch.setenv(care_setup.SUPERVISED_ENV, "1")
    care_setup.build_checks(_settings(), api_url="https://a.test", watch=watch, health=None)
    assert stubbed_checks["connection"][1]["request_restart"] is None

    # Com os dois.
    care_setup.build_checks(
        _settings(), api_url="https://a.test", watch=watch, health=None, signals=signals
    )
    assert stubbed_checks["connection"][1]["request_restart"] == signals.request_restart


def test_build_checks_supervisor_check_points_to_runtime_folder(
    stubbed_checks: dict[str, Any], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(current_pointer, "current_app", lambda _r: Path("/nao/existe"))
    monkeypatch.setenv(care_setup.SUPERVISED_ENV, "1")

    checks = care_setup.build_checks(_settings(), api_url=None, watch=None, health=None)

    assert [c.name for c in checks] == ["supervisor"]
    assert stubbed_checks["supervisor"][0] == (tmp_path / "runtime",)


def test_build_checks_installation_check_needs_existing_app_folder(
    stubbed_checks: dict[str, Any], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    app = tmp_path / "app"
    monkeypatch.setattr(current_pointer, "current_app", lambda _r: app)

    # Pasta ausente.
    assert care_setup.build_checks(_settings(), api_url=None, watch=None, health=None) == []

    # Um arquivo com o mesmo nome também não é pasta.
    app.write_text("x", encoding="utf-8")
    assert care_setup.build_checks(_settings(), api_url=None, watch=None, health=None) == []

    app.unlink()
    app.mkdir()
    checks = care_setup.build_checks(_settings(), api_url=None, watch=None, health=None)
    assert [c.name for c in checks] == ["installation"]
    assert stubbed_checks["installation"][0] == (tmp_path,)


def test_build_checks_startup_task_only_on_windows_real_installation(
    stubbed_checks: dict[str, Any], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(current_pointer, "current_app", lambda _r: Path("/nao/existe"))
    monkeypatch.setattr(care_setup, "_is_real_installation", lambda _anchor: True)

    # Instalação "real", mas em outro sistema: a tarefa do Windows não entra.
    monkeypatch.setattr(sys, "platform", "linux")
    assert care_setup.build_checks(_settings(), api_url=None, watch=None, health=None) == []

    monkeypatch.setattr(sys, "platform", "win32")
    checks = care_setup.build_checks(_settings(), api_url=None, watch=None, health=None)
    assert [c.name for c in checks] == ["startup"]
    assert stubbed_checks["startup"][0] == (tmp_path, tmp_path / "anchor")

    # No Windows, mas fora da instalação real (ensaio): também não.
    monkeypatch.setattr(care_setup, "_is_real_installation", lambda _anchor: False)
    assert care_setup.build_checks(_settings(), api_url=None, watch=None, health=None) == []


def test_build_checks_background_tasks_check_only_with_health(
    stubbed_checks: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(current_pointer, "current_app", lambda _r: Path("/nao/existe"))
    health: Any = object()

    checks = care_setup.build_checks(_settings(), api_url=None, watch=None, health=health)

    assert [c.name for c in checks] == ["tasks"]
    assert stubbed_checks["tasks"][0] == (health,)


def test_build_checks_keeps_documented_order(
    stubbed_checks: dict[str, Any], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """A ordem das verificações é parte do contrato (o diagnóstico as lista na mesma ordem)."""
    (tmp_path / "x").mkdir()
    monkeypatch.setattr(care_setup, "_is_real_installation", lambda _anchor: True)
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setenv(care_setup.SUPERVISED_ENV, "1")

    checks = care_setup.build_checks(
        _settings(tv_host="10.0.0.5"),
        api_url="https://a.test",
        watch=object(),  # type: ignore[arg-type]
        health=object(),  # type: ignore[arg-type]
    )

    assert [c.name for c in checks] == [
        "installation",
        "startup",
        "supervisor",
        "connection",
        "tv",
        "tasks",
    ]


@pytest.mark.parametrize(
    ("kind", "port"),
    [("samsung", SAMSUNG_REST_PORT), ("android", ANDROID_REMOTE_PORT)],
)
async def test_build_checks_tv_probe_port_follows_tv_kind(
    stubbed_checks: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    port: int,
) -> None:
    """Samsung usa a porta REST; Android usa a porta do controle remoto."""
    monkeypatch.setattr(current_pointer, "current_app", lambda _r: Path("/nao/existe"))
    probes: list[tuple[str, int, float]] = []

    async def fake_probe(host: str, number: int, *, wait: float) -> PortState:
        probes.append((host, number, wait))
        return PortState.OPEN

    monkeypatch.setattr(care_setup, "tcp_probe", fake_probe)
    settings = _settings(tv_host="192.168.0.9", tv_kind=kind)

    care_setup.build_checks(settings, api_url=None, watch=None, health=None)

    assert await stubbed_checks["tv"][0][0]() is True
    assert probes == [("192.168.0.9", port, REFUSAL_WAIT_SECONDS)]


@pytest.mark.parametrize("state", [s for s in PortState if s is not PortState.OPEN])
async def test_build_checks_tv_probe_is_false_unless_port_is_open(
    stubbed_checks: dict[str, Any], monkeypatch: pytest.MonkeyPatch, state: PortState
) -> None:
    monkeypatch.setattr(current_pointer, "current_app", lambda _r: Path("/nao/existe"))

    async def fake_probe(host: str, number: int, *, wait: float) -> PortState:
        return state

    monkeypatch.setattr(care_setup, "tcp_probe", fake_probe)

    care_setup.build_checks(_settings(tv_host="tv.local"), api_url=None, watch=None, health=None)

    assert await stubbed_checks["tv"][0][0]() is False


def test_build_checks_empty_tv_host_skips_tv_check(
    stubbed_checks: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(current_pointer, "current_app", lambda _r: Path("/nao/existe"))

    checks = care_setup.build_checks(_settings(tv_host=""), api_url=None, watch=None, health=None)

    assert checks == []


# --- announce_start --------------------------------------------------------------------------


def test_announce_start_without_trace_only_records_start() -> None:
    kit = _kit()
    state = _RunState(None)

    previous = care_setup.announce_start(state, kit, _settings(), "1.2.3")  # type: ignore[arg-type]

    assert previous is None
    assert state.versions == ["1.2.3"]
    assert [call[0] for call in kit.recorder.calls] == ["agent.started"]
    _kind, severity, detail, component = kit.recorder.calls[0]
    assert (severity, component) == ("info", "main")
    assert "1.2.3" in detail
    assert _settings().update_channel in detail


def test_announce_start_clean_previous_records_only_start() -> None:
    """Saída ordenada anterior não é ocorrência: só o início atual é registrado."""
    kit = _kit()
    previous = PreviousRun("clean", "saiu de forma ordenada (x)")

    result = care_setup.announce_start(_RunState(previous), kit, _settings(), "2.0")  # type: ignore[arg-type]

    assert result is previous
    assert [call[0] for call in kit.recorder.calls] == ["agent.started"]


def test_announce_start_abrupt_records_warning_then_start(
    caplog: pytest.LogCaptureFixture,
) -> None:
    kit = _kit()
    previous = PreviousRun("abrupt", "queda de energia")

    with caplog.at_level(logging.WARNING, logger="uniover_agent"):
        result = care_setup.announce_start(_RunState(previous), kit, _settings(), "2.0")  # type: ignore[arg-type]

    assert result is previous
    assert kit.recorder.calls[0] == ("process.ended_abruptly", "warn", "queda de energia", "main")
    assert kit.recorder.calls[1][0] == "agent.started"
    assert "queda de energia" in caplog.text


def test_announce_start_supervisor_restart_is_info_without_log_warning(
    caplog: pytest.LogCaptureFixture,
) -> None:
    kit = _kit()
    previous = PreviousRun("supervisor", "encerrado de propósito")

    with caplog.at_level(logging.WARNING, logger="uniover_agent"):
        care_setup.announce_start(_RunState(previous), kit, _settings(), "2.0")  # type: ignore[arg-type]

    assert kit.recorder.calls[0] == ("process.restarted", "info", "encerrado de propósito", "main")
    assert caplog.text == ""


def test_announce_start_unknown_outcome_is_not_recorded() -> None:
    """Um desfecho que a montagem não conhece não gera ocorrência de término."""
    kit = _kit()

    care_setup.announce_start(_RunState(PreviousRun("outro", "?")), kit, _settings(), "2.0")  # type: ignore[arg-type]

    assert [call[0] for call in kit.recorder.calls] == ["agent.started"]


# --- roll_back_if_in_trial -------------------------------------------------------------------


class _Signals:
    def __init__(self, available: bool, *, fails: bool = False) -> None:
        self.available = available
        self.fails = fails
        self.rollbacks = 0

    def previous_available(self) -> bool:
        return self.available

    def request_rollback(self) -> None:
        if self.fails:
            raise OSError("sem permissão")
        self.rollbacks += 1


def _patch_rollback(
    monkeypatch: pytest.MonkeyPatch, *, supervised: bool, in_trial: bool, signals: _Signals
) -> list[Path]:
    asked: list[Path] = []

    def trial(source: Path) -> bool:
        asked.append(source)
        return in_trial

    monkeypatch.setattr(care_setup, "is_supervised", lambda: supervised)
    monkeypatch.setattr(care_setup, "update_in_trial", trial)
    monkeypatch.setattr(care_setup, "RuntimeFlagSignals", lambda: signals)
    return asked


async def test_roll_back_not_supervised_does_not_even_look_at_the_trial(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    signals = _Signals(True)
    asked = _patch_rollback(monkeypatch, supervised=False, in_trial=True, signals=signals)
    kit = _kit()

    await care_setup.roll_back_if_in_trial(_outcome(), kit)

    assert asked == []
    assert signals.rollbacks == 0
    assert kit.recorder.calls == []


async def test_roll_back_confirmed_version_is_never_reverted(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    signals = _Signals(True)
    _patch_rollback(monkeypatch, supervised=True, in_trial=False, signals=signals)
    kit = _kit()

    await care_setup.roll_back_if_in_trial(_outcome(), kit)

    assert signals.rollbacks == 0
    assert kit.recorder.calls == []


async def test_roll_back_without_previous_version_does_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    signals = _Signals(False)
    _patch_rollback(monkeypatch, supervised=True, in_trial=True, signals=signals)
    kit = _kit()

    await care_setup.roll_back_if_in_trial(_outcome(), kit)

    assert signals.rollbacks == 0
    assert kit.recorder.calls == []


async def test_roll_back_records_then_requests_rollback(monkeypatch: pytest.MonkeyPatch) -> None:
    signals = _Signals(True)
    asked = _patch_rollback(monkeypatch, supervised=True, in_trial=True, signals=signals)
    monkeypatch.setattr(care_setup, "agent_source_dir", lambda: Path("/fonte"))
    kit = _kit()

    await care_setup.roll_back_if_in_trial(_outcome(), kit)

    assert signals.rollbacks == 1
    assert asked == [Path("/fonte")]
    [(kind, severity, detail, component)] = kit.recorder.calls
    assert (kind, severity, component) == ("update.rolled_back", "error", "update")
    assert "tv" in detail
    assert "sem resposta" in detail


async def test_roll_back_propagates_signal_failure_after_recording(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """O registro sai antes do pedido; se o pedido falha, o erro chega a quem chamou."""
    signals = _Signals(True, fails=True)
    _patch_rollback(monkeypatch, supervised=True, in_trial=True, signals=signals)
    kit = _kit()

    with pytest.raises(OSError, match="sem permissão"):
        await care_setup.roll_back_if_in_trial(_outcome(), kit)

    assert [call[0] for call in kit.recorder.calls] == ["update.rolled_back"]


# --- attach_log_handler ----------------------------------------------------------------------


def test_attach_log_handler_registers_on_agent_logger_and_can_be_removed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class _Inner(logging.Handler):
        def __init__(self, _recorder: object) -> None:
            super().__init__()

    class _Offload(logging.Handler):
        def __init__(self, inner: logging.Handler) -> None:
            super().__init__()
            self.inner = inner

    monkeypatch.setattr(care_setup, "DiagnosticsLogHandler", _Inner)
    monkeypatch.setattr(care_setup, "OffloadHandler", _Offload)
    logger = logging.getLogger("uniover_agent")
    before = list(logger.handlers)

    handler = care_setup.attach_log_handler(_kit())
    try:
        assert isinstance(handler, _Offload)
        assert isinstance(handler.inner, _Inner)
        assert handler in logger.handlers
        assert logger.handlers.count(handler) == 1
    finally:
        logger.removeHandler(handler)

    assert logger.handlers == before


def test_attach_log_handler_twice_adds_two_independent_handlers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Cada chamada cria o seu próprio manipulador; quem chama é quem decide não repetir."""

    class _Plain(logging.Handler):
        def __init__(self, *_args: object) -> None:
            super().__init__()

    monkeypatch.setattr(care_setup, "DiagnosticsLogHandler", _Plain)
    monkeypatch.setattr(care_setup, "OffloadHandler", _Plain)
    logger = logging.getLogger("uniover_agent")

    first = care_setup.attach_log_handler(_kit())
    second = care_setup.attach_log_handler(_kit())
    try:
        assert first is not second
        assert first in logger.handlers
        assert second in logger.handlers
    finally:
        logger.removeHandler(first)
        logger.removeHandler(second)
