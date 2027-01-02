"""Isolamento: nenhum teste toca na configuração nem no certificado reais do usuário."""

import faulthandler
import logging
import os
import sys
import threading
import warnings
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import (
    crash_trace,
    local_networks,
    pc_screen_presence,
    pc_windows,
    startup_trace,
)
from uniover_agent.adapters import wol as _wol

from . import scheduler_tasks as scheduler
from .support_helper_threads import helper_threads as helper_threads  # noqa: PLC0414 - autouse fixture
from .test_pc_windows_shared import FakeTimer

# O envio real do pacote mágico (os testes trocam `wol._send`; o do próprio WOL o usa de volta).
REAL_WOL_SEND = _wol._send


TIMEOUT_ENV = "UNIOVER_TEST_TIMEOUT"
TIMEOUT_EXIT_CODE = 70


def pytest_addoption(parser: pytest.Parser) -> None:
    parser.addini(
        "uniover_test_timeout",
        "Seconds one test (setup, call and teardown) may take before the run is ended (0 = off).",
        default="120",
    )


def _test_timeout(config: pytest.Config) -> float:
    return float(os.environ.get(TIMEOUT_ENV) or config.getini("uniover_test_timeout"))


def _end_stuck_test(config: pytest.Config, nodeid: str, limit: float) -> None:
    """A stuck test cannot be interrupted portably (a blocked native call ignores signals and
    async exceptions), so the watchdog names it, dumps every thread and ends the process: with
    `-n` the controller reports the crashed worker, without it the run exits non-zero."""
    message = f"\nFAILED {nodeid}: timed out after {limit:g}s (limit: {TIMEOUT_ENV})\n"
    try:
        capture = config.pluginmanager.getplugin("capturemanager")
        if capture is not None:
            capture.suspend_global_capture()  # the report must reach the real stderr
        sys.stderr.write(message)
        sys.stderr.flush()
        faulthandler.dump_traceback(file=sys.stderr, all_threads=True)
        sys.stderr.flush()
    finally:
        os._exit(TIMEOUT_EXIT_CODE)


@pytest.hookimpl(wrapper=True)
def pytest_runtest_protocol(item: pytest.Item, nextitem: pytest.Item | None) -> Iterator[None]:
    limit = _test_timeout(item.config)
    if limit <= 0:
        return (yield)
    timer = threading.Timer(limit, _end_stuck_test, args=(item.config, item.nodeid, limit))
    timer.daemon = True
    timer.start()
    try:
        return (yield)
    finally:
        timer.cancel()


@pytest.fixture
def private_screen_names(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> str:
    """Nomes só deste teste para os objetos da tela e da bandeja (derivados da pasta de instalação,
    aqui a pasta do teste): um agente instalado no PC não é visto, parado nem tomado por bandeja
    viva. Devolve o nome do carimbo da bandeja."""
    monkeypatch.setenv("UNIOVER_HOME", str(tmp_path))
    pc_screen_presence._namespace.cache_clear()
    return f"{pc_screen_presence._namespace()}.Showing"


@pytest.fixture
def live_tray(private_screen_names: str) -> Iterator[pc_screen_presence.TrayBeat]:
    """Uma bandeja viva (um carimbo recém-gravado, que vale por `TRAY_STALE_SECONDS`)."""
    tray = pc_screen_presence.TrayBeat()
    tray.beat()
    stopped = threading.Event()

    def auto_ack() -> None:
        wake = pc_screen_presence.create_tray_wake_event()
        try:
            while not stopped.is_set():
                v = pc_screen_presence.viewing_session()
                if v and pc_screen_presence.tray_alive():
                    pc_screen_presence.acknowledge_viewing(v)
                if not pc_screen_presence.wait_tray_wake(wake, 0.02):
                    stopped.wait(0.01)
        finally:
            pc_screen_presence.close_tray_handle(wake)

    thread = threading.Thread(target=auto_ack, daemon=True)
    thread.start()
    try:
        yield tray
    finally:
        stopped.set()
        pc_screen_presence.wake_tray()
        thread.join(timeout=1)
        tray.withdraw()


@pytest.fixture(autouse=True)
def no_real_scheduling(monkeypatch: pytest.MonkeyPatch) -> None:
    """Nenhum teste muda a prioridade de thread nem o conjunto de trabalho do processo de teste
    (um mínimo duro de memória no pytest, numa máquina com pouca RAM, seria um dano real)."""
    from uniover_agent.adapters import windows_scheduling  # noqa: PLC0415

    monkeypatch.setattr(windows_scheduling, "raise_thread_priority", lambda: True)
    monkeypatch.setattr(windows_scheduling, "protect_working_set", lambda minimum_mb: True)
    # Nem a prioridade do processo de teste e dos ancestrais dele (o terminal de quem roda).
    monkeypatch.setattr(windows_scheduling, "keep_agent_responsive", lambda: None)
    monkeypatch.setattr(windows_scheduling, "restore_normal_priority", lambda pid=None: None)


@pytest.fixture(autouse=True)
def no_stall_dump(monkeypatch: pytest.MonkeyPatch) -> None:
    """O cão das paradas (`stall_dump`) grava em `logs/stalls.log` da instalação e usa o único
    despejador do `faulthandler` do processo: nenhum teste o liga sem pedir (os dele passam o
    `StallDumper` direto, com pasta própria)."""
    monkeypatch.setenv("UNIOVER_STALL_DUMP", "0")


@pytest.fixture(autouse=True)
def no_real_keyboard_state(monkeypatch: pytest.MonkeyPatch) -> None:
    """Nenhum teste consulta o teclado e o mouse reais: sem isto o adaptador do PC, ao soltar o que
    uma execução anterior deixou apertado, mandaria entrada de verdade se quem roda os testes
    estivesse segurando uma tecla. Os testes que precisam de outra resposta passam o `key_probe`."""
    from uniover_agent.adapters import pc_windows  # noqa: PLC0415

    monkeypatch.setattr(pc_windows, "_key_is_down", lambda vk: False)


@pytest.fixture(autouse=True)
def no_real_power_actions(monkeypatch: pytest.MonkeyPatch) -> None:
    """Nenhum teste desliga, reinicia, hiberna, suspende, bloqueia nem encerra a sessão do PC de
    quem roda os testes (é o mesmo PC que serve a TV): as primitivas do Windows viram funções que
    reprovam o teste se alguém as chamar. Quem precisa de uma resposta injeta a sua (`run`, `lock`,
    `suspend`, `hibernation`, `monitor_off`) ou troca `run_hidden`, como o teste do executor do
    `shutdown.exe` faz."""
    from uniover_agent.adapters import pc_lid_windows, pc_windows  # noqa: PLC0415

    def refuse(*args: object, **kwargs: object) -> object:
        raise AssertionError("um teste tentou executar uma ação de energia de verdade")

    for name in ("run_hidden", "_lock_workstation", "_suspend", "_monitor_off"):
        monkeypatch.setattr(pc_windows, name, refuse)
    monkeypatch.setattr(pc_lid_windows, "run_hidden", refuse)

    def refuse_countdown(*args: object, **kwargs: object) -> object:
        raise AssertionError(
            "um teste abriu uma contagem de energia de verdade (use `power_timers`)"
        )

    # Uma contagem real sobreviveria ao fim do teste e, já sem esta guarda, chegaria ao Windows.
    monkeypatch.setattr(pc_windows, "_start_power_timer", refuse_countdown)
    # A contagem é uma por processo: cada teste começa com a sua, sem herdar a do anterior.
    monkeypatch.setattr(pc_windows, "_PROCESS_COUNTDOWN", pc_windows.PowerCountdown())
    # Os desfechos à espera da confirmação da API também: cada teste começa sem nenhum.
    from uniover_agent.composition import pc as pc_composition  # noqa: PLC0415
    from uniover_agent.core.pc.power_outcomes import PendingOutcomes  # noqa: PLC0415

    monkeypatch.setattr(pc_composition, "_PROCESS_OUTCOMES", PendingOutcomes())
    # Nem o aviso da contagem na tela: uma janela de verdade apareceria no desktop de quem roda.
    from uniover_agent.adapters import pc_approval_prompt, pc_power_notice  # noqa: PLC0415

    def refuse_notice(*args: object, **kwargs: object) -> object:
        raise AssertionError("um teste tentou abrir o aviso de energia de verdade na tela")

    monkeypatch.setattr(pc_power_notice, "show_dialog", refuse_notice)
    monkeypatch.setattr(pc_approval_prompt, "show_dialog", refuse_notice)
    monkeypatch.setattr(pc_power_notice, "_windows_close", refuse_notice)
    # Só leitura, mas também fora dos testes: a resposta vem sempre de quem monta o cenário.
    monkeypatch.setattr(pc_windows, "_hibernation_enabled", refuse)
    monkeypatch.setattr(pc_windows, "_power_capabilities", refuse)
    monkeypatch.setattr(pc_lid_windows, "_power_capabilities", refuse)
    # Os ajustes do mouse do Windows (só leitura): fixos nos testes, iguais em qualquer máquina.
    monkeypatch.setattr(pc_windows, "_mouse_parameters", lambda: (1, 10))


@pytest.fixture(autouse=True)
def no_real_media_or_clipboard(monkeypatch: pytest.MonkeyPatch) -> None:
    """Nenhum teste lê a sessão de mídia nem lê ou troca a área de transferência de quem roda os
    testes (o texto copiado pode ser uma senha, e a troca apagaria o que a pessoa copiou): o
    PowerShell do "Tocando agora" e a API da área viram funções que reprovam o teste. Quem precisa
    de uma resposta injeta a sua (`run` na sessão de mídia, `api` na área de transferência)."""
    from uniover_agent.adapters import pc_clipboard, pc_media_session  # noqa: PLC0415

    def refuse(*args: object, **kwargs: object) -> object:
        raise AssertionError("um teste tentou ler a mídia ou a área de transferência de verdade")

    monkeypatch.setattr(pc_media_session, "run_hidden", refuse)
    monkeypatch.setattr(pc_clipboard, "_system_api", refuse)


@pytest.fixture(autouse=True)
def no_real_hotspot_query(monkeypatch: pytest.MonkeyPatch) -> None:
    """Nenhum teste consulta o hotspot móvel de quem roda os testes: a resposta vem sempre do
    cenário (`run` no adaptador)."""
    from uniover_agent.adapters import pc_hotspot_windows  # noqa: PLC0415

    def refuse(*args: object, **kwargs: object) -> object:
        raise AssertionError("um teste tentou consultar o hotspot móvel de verdade")

    monkeypatch.setattr(pc_hotspot_windows, "run_hidden", refuse)


@pytest.fixture(autouse=True)
def fresh_agent_start(monkeypatch: pytest.MonkeyPatch) -> None:
    """Cada teste é uma partida nova do agente: a TV que faltou num teste não vaza para o próximo
    (a partida é do processo e sobrevive ao recomeço de `run`, ver `core/tv/relocator.py`)."""
    import time  # noqa: PLC0415

    from uniover_agent.core.tv import relocator  # noqa: PLC0415

    monkeypatch.setattr(relocator, "_AGENT_START", relocator.AgentStart(time.monotonic()))


@pytest.fixture(autouse=True)
def no_real_network(monkeypatch: pytest.MonkeyPatch) -> None:
    """Nenhum teste fala com a rede local: o teste de vida da TV, a leitura do REST Samsung, o
    ARP, o SSDP e o mDNS são trocados por respostas fixas (os testes que precisam de outra
    resposta a trocam de novo)."""
    from uniover_agent import main as main_module  # noqa: PLC0415
    from uniover_agent.adapters import self_update as self_update_module  # noqa: PLC0415
    from uniover_agent.adapters import (  # noqa: PLC0415
        tv_discovery,
        tv_locate,
        tv_samsung,
        wol,
    )
    from uniover_agent.adapters.tv_discovery import PortState  # noqa: PLC0415
    from uniover_agent.composition import connection as connection_module  # noqa: PLC0415
    from uniover_agent.composition import tv as tv_module  # noqa: PLC0415

    async def alive(host: str, port: int, wait: float = 1.0) -> bool:
        return True

    async def open_probe(host: str, port: int, wait: float = 1.0) -> PortState:
        return PortState.OPEN

    async def api_features(base_url: str, wait_seconds: float = 10.0) -> frozenset[str]:
        return frozenset(
            {
                "agent.diagnostics.v1",
                "tv.pair.v1",
                "tv.state.not_paired",
                "tv.state.waking",
                "tv.presence.v1",
                "tv.settings.open.v1",
            }
        )

    async def no_info(host: str) -> None:
        return None

    async def no_arp() -> dict[str, list[str]]:
        return {}

    async def no_json(url: str) -> None:
        return None

    async def no_ssdp(kind: str, interface: str, wait: float = 0.0) -> list[str]:
        return []

    async def no_mac(host: str) -> None:
        return None

    async def no_identity(kind: str, host: str) -> None:
        return None

    async def no_mdns(listen_seconds: float = 0.0) -> list[object]:
        return []

    monkeypatch.setattr(tv_discovery, "discover_android_tvs", no_mdns)
    monkeypatch.setattr(tv_locate, "tcp_open", alive)
    monkeypatch.setattr(connection_module, "tcp_probe", open_probe)
    monkeypatch.setattr(tv_module, "tcp_probe", open_probe)
    monkeypatch.setattr(main_module, "identify_tv", no_identity)
    # A API dos testes "aceita o diagnóstico e a presença"; os testes do rollout trocam isto por
    # vazio ou `None`.
    monkeypatch.setattr(connection_module, "fetch_api_features", api_features)
    # A trava da identidade vale para a máquina toda: duas execuções dos testes (ou um agente de
    # verdade) com o mesmo slug se recusariam. Os testes dela a pedem direto, com slug próprio.
    monkeypatch.setattr(connection_module, "acquire_slug", lambda agent_id: True)
    monkeypatch.setattr(tv_locate, "http_json", no_json)
    monkeypatch.setattr(tv_locate, "ssdp_search", no_ssdp)
    monkeypatch.setattr(tv_locate, "arp_mac", no_mac)
    monkeypatch.setattr(wol, "_send", lambda mac, host: None)
    monkeypatch.setattr(tv_samsung, "fetch_samsung_info", no_info)
    # A conferência dos arquivos contra o GitHub nunca sai da máquina nos testes. Cenários que
    # chegam nela fornecem uma árvore explícita; sem ela, a atualização deve recusar o pacote.
    monkeypatch.setattr(self_update_module, "fetch_git_tree", lambda sha: None)
    monkeypatch.setattr(self_update_module, "install_files_digest", lambda sha, client: None)
    monkeypatch.setattr("uniover_agent.adapters.tv_samsung_volume.ssdp_locations", lambda host: [])
    monkeypatch.setattr(tv_locate, "arp_table", no_arp)
    monkeypatch.setattr("uniover_agent.composition.tv_parked.arp_table", no_arp)
    # Nenhum teste lista as placas reais do PC (a varredura e a vigia da rede só enxergam o que o
    # teste põe ali): sem isto uma varredura de teste cairia na rede de verdade.
    monkeypatch.setattr(tv_locate, "local_interfaces", lambda: [])
    monkeypatch.setattr(local_networks, "local_interfaces", lambda: [])
    # Nenhum teste baixa as ferramentas do Android da Google nem consulta o custo da rede real: os
    # testes do download passam um cliente HTTP falso e uma conferência de rede própria.
    from uniover_agent.adapters import android_tools  # noqa: PLC0415

    async def no_download() -> object:
        raise AssertionError("teste tentou baixar as ferramentas do Android da internet")

    monkeypatch.setattr(android_tools, "_default_client", no_download)
    monkeypatch.setattr(android_tools, "network_block_reason", lambda: "testes sem rede")


@pytest.fixture(autouse=True)
def restore_process_hooks() -> Iterator[None]:
    """O rastro de queda que `run` liga (ganchos e faulthandler) volta ao que o pytest tinha, e o
    `hello` já dado (que encerra a fase de partida) é esquecido."""
    excepthook, threading_hook = sys.excepthook, threading.excepthook
    startup_trace._session["started"] = False  # o `hello` de um teste não vale para o seguinte
    yield
    sys.excepthook, threading.excepthook = excepthook, threading_hook
    startup_trace._session["started"] = False
    faulthandler.disable()
    faulthandler.enable()
    for handle in crash_trace._keep_open:
        handle.close()
    crash_trace._keep_open.clear()


@pytest.fixture(autouse=True)
def isolated_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    pc_screen_presence._namespace.cache_clear()
    for name in (
        "API_URL",
        "AGENT_ID",
        "LOG_LEVEL",
        "ALLOW_INSECURE",
        "TV_HOST",
        "TV_KIND",
        "TV_ID_HINT",
        "TV_MAC",
        "LOG_FILE",
        "TV_CLIENT_NAME",
        "TV_NAME",
        "TV_HIBERNATE_SECONDS",
        "TV_ADB_PORT",
        "TV_ROKU_REFUSE_VOLUME_WITHOUT_CEC",
        "ADB_TIMEOUT_SECONDS",
        "ADB_PULL_TIMEOUT_SECONDS",
        "ICONS_DIR",
        "TV_CLEANUP_KEEP",
        "PC_CONTROL",
        "PC_HOTSPOT",
        "PC_APPS",
        "PC_SHUTDOWN_DELAY_SECONDS",
        "UPDATE_DRILL",
        "UPDATE_SOURCE_URL",
        "UPDATE_CHANNEL",
        "SELF_CARE",
        "HOME",
        "SUPERVISED",
        # O supervisor de uma instalação real deixa isto no ambiente do processo: herdado, um
        # `app.staging/<sha>` de outra instalação protegeria o slot de mesmo nome daqui (a
        # proteção olha só o nome) e os testes de arrumação falhariam com o código correto.
        "APP_DIR",
        # A migração de instalações antigas liga isto em `os.environ` e só o `run` o consome:
        # um teste que a roda sem desfazer faria o próximo `main(["run"])` do processo sair cedo.
        "LEGACY_TAKEOVER",
    ):
        monkeypatch.delenv(f"UNIOVER_{name}", raising=False)
    # A pasta do certificado da TV vive em `%LOCALAPPDATA%`: nenhum teste toca na real.
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "localappdata"))
    # Nenhum teste roda o `adb` de verdade: o caminho aponta para um arquivo que não existe (uma
    # escolha explícita errada não cai na busca pelo PATH). Os testes do canal ADB trocam isto.
    monkeypatch.setenv("UNIOVER_ADB_PATH", str(tmp_path / "sem-adb" / "adb.exe"))
    # Idem para o `aapt2` (que também não é procurado no SDK real) e o cache de ícones: nenhum
    # teste lê o Android SDK nem grava em `%LOCALAPPDATA%` de verdade.
    monkeypatch.setenv("UNIOVER_AAPT_PATH", str(tmp_path / "sem-aapt" / "aapt2.exe"))
    monkeypatch.setenv("UNIOVER_ICONS_DIR", str(tmp_path / "icones"))
    for sdk_variable in ("ANDROID_HOME", "ANDROID_SDK_ROOT"):
        monkeypatch.delenv(sdk_variable, raising=False)
    config = tmp_path / "agent.toml"
    monkeypatch.setenv("UNIOVER_CONFIG_FILE", str(config))
    return config


# A migração grava estas variáveis direto em `os.environ`. O `monkeypatch` não registra nada ao
# apagar uma variável que não existe, então sem esta guarda o valor de um teste vazaria para os
# próximos testes do mesmo processo (do mesmo worker no xdist).
MIGRATION_ENV = (
    "UNIOVER_CONFIG_FILE",
    "UNIOVER_LOG_FILE",
    "UV_PROJECT_ENVIRONMENT",
    "UNIOVER_LEGACY_TAKEOVER",
)


@pytest.fixture(autouse=True)
def restore_migration_env() -> Iterator[None]:
    """Devolve as variáveis que a migração grava, independente do `monkeypatch` (que um
    `monkeypatch.undo()` no meio do teste esvaziaria)."""
    before = {name: os.environ.get(name) for name in MIGRATION_ENV}
    yield
    for name, value in before.items():
        if value is None:
            os.environ.pop(name, None)
        else:
            os.environ[name] = value


@pytest.fixture(autouse=True)
def restore_logging() -> Iterator[None]:
    """`configure_logging` troca os destinos do logger raiz e `run` põe o do diagnóstico no logger
    do agente, cada um escrevendo numa thread de fundo (`OffloadHandler`). Sem tirar o que o teste
    pôs, o destino sobrevive a ele e escreve num fluxo já fechado ou no `diagnostics.jsonl` de
    outro teste. Os do pytest (`caplog`, relatório) são trocados por fase e ficam como estão."""
    root = logging.getLogger()
    loggers = (root, logging.getLogger("uniover_agent"))
    before = [list(logger.handlers) for logger in loggers]
    level = root.level
    yield
    for logger, kept in zip(loggers, before, strict=True):
        for handler in list(logger.handlers):
            if handler not in kept and type(handler).__module__ != "_pytest.logging":
                logger.removeHandler(handler)
                handler.close()
    root.setLevel(level)


def sweep_leftovers() -> None:
    """A killed run never reaches its finalizers: the next one removes what it left."""
    if os.name != "nt" or os.environ.get("UNIOVER_TEST_TASK_SWEEP", "1") == "0":
        return
    try:
        max_age = float(
            os.environ.get("UNIOVER_TEST_TASK_MAX_AGE_SECONDS", scheduler.MAX_AGE_SECONDS)
        )
    except TypeError, ValueError:
        max_age = scheduler.MAX_AGE_SECONDS
    try:
        scheduler.sweep_stale_tasks(max_age=max_age)
    except Exception as error:  # best effort: it must never turn a whole run into errors
        warnings.warn(f"could not sweep leftover test tasks: {error!r}", stacklevel=1)


@pytest.fixture(scope="session", autouse=True)
def sweep_leftover_scheduler_tasks(tmp_path_factory: pytest.TempPathFactory) -> Iterator[None]:
    """The sweep, like every test, runs against the fake scheduler."""
    session = pytest.MonkeyPatch()
    state = tmp_path_factory.mktemp("fake-scheduler")
    for key, value in scheduler.shadow_environment(dict(os.environ), state).items():
        session.setenv(key, value)
    try:
        sweep_leftovers()
        yield
    finally:
        session.undo()


@pytest.fixture(autouse=True)
def fake_task_scheduler(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[Path]:
    """Every test gets its own empty fake Task Scheduler, and none can reach the real one."""
    state = tmp_path / "fake-scheduler"
    for key, value in scheduler.shadow_environment(dict(os.environ), state).items():
        monkeypatch.setenv(key, value)
    scheduler.forbid_real_scheduler(monkeypatch)
    yield state


@pytest.fixture
def scheduler_tasks() -> Iterator[scheduler.SchedulerTasks]:
    """Fake tasks of one test, removed however it ends; a task that survives fails the test."""
    tasks = scheduler.SchedulerTasks()
    try:
        yield tasks
    finally:
        left = tasks.remove_all()
        assert not left, f"test tasks still registered: {left}"


@pytest.fixture(params=[False, True], ids=["main-loop", "link-thread"])
def cloud_link(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Roda o teste com a conexão da API no laço principal e, de novo, na thread própria."""
    if not request.param:
        yield
        return
    from uniover_agent.adapters.cloud_link_thread import CloudLinkThread  # noqa: PLC0415
    from uniover_agent.adapters.transport_ws import WebSocketTransport  # noqa: PLC0415
    from uniover_agent.core.tv.arrival import ArrivalOrder  # noqa: PLC0415

    thread = CloudLinkThread(ArrivalOrder())
    thread.start()
    original = WebSocketTransport.__init__

    def on_thread(self: WebSocketTransport, *args: Any, **kwargs: Any) -> None:
        original(self, *args, **kwargs)
        self.read_on(thread)

    monkeypatch.setattr(WebSocketTransport, "__init__", on_thread)
    yield
    thread._host.stop()


# Fixtures for Windows PC power tests
@pytest.fixture
def power_timers(monkeypatch: pytest.MonkeyPatch) -> list[FakeTimer]:
    timers: list[FakeTimer] = []

    def timer(interval: float, callback: Callable[[], None]) -> FakeTimer:
        pending = FakeTimer(interval, callback)
        pending.start()
        timers.append(pending)
        return pending

    monkeypatch.setattr(pc_windows, "_start_power_timer", timer)
    return timers
