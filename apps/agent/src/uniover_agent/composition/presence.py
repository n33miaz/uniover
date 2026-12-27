r"""Montagem do serviço de presença (ADR 0025) e dos comandos que o instalam e desinstalam.

- `presence-service`: o próprio serviço, iniciado pelo Windows como LocalService. Lê só o que está
  em `%ProgramData%\UniOver\presence` (nunca a pasta do usuário, que o LocalService não enxerga).
- `presence install | uninstall | status`: rodam como o usuário. Instalar e desinstalar pedem
  elevação (UAC) uma vez; recusado o UAC, nada muda. Desinstalar usa a cópia protegida do script.
"""

import asyncio
import importlib.metadata
import logging
import os
import re
import shutil
import sys
import threading
import tomllib
from collections.abc import Callable
from pathlib import Path
from typing import Final

from uniover_agent.adapters import elevated_inputs
from uniover_agent.adapters.api_reach import ApiReach
from uniover_agent.adapters.presence_files import (
    LOG_DIR,
    LOG_FILE,
    SERVICE_NAME,
    DpapiSealer,
    PresenceConfig,
    PresenceConfigError,
    TempHandoffStore,
    default_data_dir,
    load_config,
    read_token,
)
from uniover_agent.adapters.presence_pipe import PipeHandoffStore
from uniover_agent.adapters.system_clock import SystemClock
from uniover_agent.adapters.transport_ws import WebSocketTransport, build_presence_url
from uniover_agent.composition.system import EXIT_FAILURE, EXIT_NOT_PAIRED, EXIT_OK
from uniover_agent.config import ConfigError, Settings, agent_source_dir, require_api_url
from uniover_agent.core.envelope_gate import EnvelopeGate
from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.presence_service import (
    ElevatedStep,
    PresenceReporter,
    install_presence,
    uninstall_presence,
)
from uniover_agent.ports import SecretStore
from uniover_agent.ports.presence import (
    ElevationResult,
    Elevator,
    HandoffSealer,
    HandoffStore,
    PresenceTokenApi,
)

_log = logging.getLogger(__name__)

# Recusar o UAC não é erro: o PC segue como estava. Código próprio para o instalador saber.
EXIT_DECLINED: Final = 9
PLAN_PREFIX: Final = "UNIOVER-PRESENCE="
SCRIPT_NAME: Final = "install-presence.ps1"
_WINDOWS_ONLY: Final = "O serviço de presença só existe no Windows."
_DECLINED: Final = "Permissão recusada. Nada mudou neste PC."
_UPDATE_FIRST: Final = (
    "instale ou atualize antes o serviço (`uniover-agent presence install`), ou use o "
    "desinstalador do UniOver"
)
_NOT_PAIRED: Final = "Este PC ainda não está pareado. Rode `uniover-agent pair` antes."


_VERSION: Final = re.compile(r"[0-9A-Za-z.+-]{1,64}")


def service_version(package_dir: Path | None = None) -> str:
    """A versão do agente de onde o serviço saiu. Instalado como pacote, pelos metadados; copiado
    para `%ProgramFiles%` (o serviço), pelo `pyproject.toml` que o passo elevado põe ao lado."""
    try:
        return importlib.metadata.version("uniover-agent")
    except importlib.metadata.PackageNotFoundError:
        pass
    folder = package_dir or Path(__file__).resolve().parents[1]
    try:
        with (folder.parent / "pyproject.toml").open("rb") as handle:
            version = tomllib.load(handle).get("project", {}).get("version")
    except OSError, tomllib.TOMLDecodeError:
        version = None
    return version if isinstance(version, str) and _VERSION.fullmatch(version) else "0.0.0"


# ---------------------------------------------------------------------------------------------
# O serviço
# ---------------------------------------------------------------------------------------------


def run_service(*, console: bool = False, data_dir: Path | None = None) -> int:
    """Entrada do serviço. `console`: roda em primeiro plano (diagnóstico com o PowerShell como
    administrador), sem o Gerenciador de Serviços; Ctrl+C para."""
    from uniover_agent.composition import system  # noqa: PLC0415

    data = data_dir or default_data_dir()
    system.configure_logging("INFO", str(data / LOG_DIR / LOG_FILE))

    def body(stop: threading.Event) -> int:
        try:
            config = load_config(data)
        except PresenceConfigError as exc:
            _log.error("serviço de presença sem configuração válida: %s", exc)
            return EXIT_FAILURE
        _log.info("serviço de presença %s iniciado (agente %s)", service_version(), config.agent_id)
        asyncio.run(_serve(config, data, stop))
        _log.info("serviço de presença parado")
        return EXIT_OK

    if console:
        stop = threading.Event()
        try:
            return body(stop)
        except KeyboardInterrupt:
            return EXIT_OK
    from uniover_agent.adapters.windows_service import run_as_service  # noqa: PLC0415

    return run_as_service(SERVICE_NAME, body)


async def _serve(config: PresenceConfig, data: Path, stop_signal: threading.Event) -> None:
    from uniover_agent.adapters.presence_windows import WindowsPcProbe  # noqa: PLC0415

    loop = asyncio.get_running_loop()
    stop = asyncio.Event()
    # A parada chega numa thread do Gerenciador de Serviços; o laço a vê pelo `Event` dele.
    threading.Thread(
        target=lambda: (stop_signal.wait(), loop.call_soon_threadsafe(stop.set)),
        name="presence-stop",
        daemon=True,
    ).start()
    transport = WebSocketTransport(
        build_presence_url(config.api_url, config.agent_id),
        lambda: read_token(data),
        user_agent="uniover-presence",
        reach=ApiReach(),
    )
    reporter = PresenceReporter(
        transport=transport,
        envelopes=EnvelopeFactory(config.agent_id, EnvelopeGate(config.agent_id), SystemClock()),
        probe=WindowsPcProbe(config.agent_id),
        service_version=service_version(),
        timings=config.timings,
    )
    await reporter.run(stop)


# ---------------------------------------------------------------------------------------------
# Os comandos do usuário
# ---------------------------------------------------------------------------------------------


def is_windows() -> bool:
    return sys.platform == "win32"


def find_uv() -> str | None:
    """O `uv` como o supervisor acha (`tools/run-agent.ps1`): o `PATH`, o caminho que o instalador
    anotou e os lugares de cada forma de instalar. O winget só põe o `uv` no `PATH` das sessões
    novas."""
    from uniover_agent.adapters.installation import installation_base  # noqa: PLC0415

    found = os.environ.get("UV") or shutil.which("uv")
    if found:
        return found
    candidates: list[Path] = []
    try:
        noted = (installation_base() / "runtime" / "uv-path.txt").read_text(encoding="utf-8")
        if Path(noted.strip()).is_absolute():
            candidates.append(Path(noted.strip()))
    except OSError:
        pass
    local = os.environ.get("LOCALAPPDATA")
    if local:
        for relative in ("Microsoft/WinGet/Links/uv.exe", "Microsoft/WindowsApps/uv.exe"):
            candidates.append(Path(local) / relative)
    candidates.append(Path.home() / ".local" / "bin" / "uv.exe")
    candidates.append(Path.home() / ".cargo" / "bin" / "uv.exe")
    return next((str(path) for path in candidates if path.is_file()), None)


def _script() -> Path:
    return agent_source_dir() / "tools" / SCRIPT_NAME


def _install_log() -> Path:
    """O log do passo elevado: numa pasta protegida dos dados (o processo elevado nunca grava numa
    pasta que o usuário controla). Os usuários só leem."""
    data = os.environ.get("ProgramData") or r"C:\ProgramData"
    return Path(data) / "UniOver" / "presence-install.log"


def _final_path(path: Path | str) -> str:
    """O caminho de verdade, sem links (o atalho do winget para o `uv` é um link): o passo elevado
    recusa links e confere o arquivo e as pastas que vai mesmo usar."""
    return os.path.realpath(path) if os.path.exists(path) else str(path)


def _default_api(api_url: str, agent_id: str) -> PresenceTokenApi:
    from uniover_agent.adapters.presence_http import HttpPresenceTokenApi  # noqa: PLC0415

    return HttpPresenceTokenApi(api_url, agent_id)


def _default_elevator(*, in_place: bool = False) -> Elevator:
    from uniover_agent.adapters.presence_elevation import ShellElevator  # noqa: PLC0415

    return ShellElevator(in_place=in_place)


class _Seen:
    """Guarda como o passo elevado terminou: o caso de uso só devolve o desfecho."""

    def __init__(self, elevator: Elevator) -> None:
        self._elevator = elevator
        self.exit_code: int | None = None

    def run(self, script: Path, arguments: list[str]) -> ElevationResult:
        result = self._elevator.run(script, arguments)
        self.exit_code = result.exit_code
        return result

    def failure(self, what: str) -> str:
        if self.exit_code == elevated_inputs.EXIT_CHANGED:
            return elevated_inputs.CHANGED_TEXT
        return f"{what} não terminou. Veja {_install_log()}."


def _install_step(
    settings: Settings, store: SecretStore, api: PresenceTokenApi | None = None
) -> tuple[ElevatedStep, str, PresenceTokenApi] | int:
    """O passo com elevação, o token deste PC e a API; sem passo, o código de saída."""
    if not is_windows():
        print(_WINDOWS_ONLY, file=sys.stderr)
        return EXIT_FAILURE
    agent_id = settings.agent_id
    device_token = store.get(agent_id) if agent_id else None
    if not agent_id or not device_token:
        print(_NOT_PAIRED, file=sys.stderr)
        return EXIT_NOT_PAIRED
    api_url = require_api_url(settings)
    uv = find_uv()
    if uv is None:
        print("Não achei o `uv` deste PC (o instalador do agente o instala).", file=sys.stderr)
        return EXIT_FAILURE
    arguments = [
        "-Action", "install",
        "-Source", _final_path(agent_source_dir()),
        "-ApiUrl", api_url,
        "-AgentId", agent_id,
        "-Uv", _final_path(uv),
    ]  # fmt: skip
    try:
        digest = elevated_inputs.inputs_digest(_final_path(agent_source_dir()), _final_path(uv))
    except (OSError, elevated_inputs.InputsError) as exc:
        print(f"Não pedi a permissão de administrador: {exc}.", file=sys.stderr)
        return EXIT_FAILURE
    arguments += ["-InputsDigest", digest]
    if api_url.startswith("http:"):
        arguments.append("-AllowInsecure")
    step = ElevatedStep(_script(), tuple(arguments))
    return step, device_token, api or _default_api(api_url, agent_id)


async def install(  # noqa: PLR0913 - as portas, todas por nome e com padrão
    settings: Settings,
    store: SecretStore,
    *,
    api: PresenceTokenApi | None = None,
    elevator: Elevator | None = None,
    sealer: HandoffSealer | None = None,
    handoff: HandoffStore | None = None,
) -> int:
    """Instala (ou reinstala) o serviço de presença. Um pedido de UAC; recusado, nada muda."""
    ready = _install_step(settings, store, api)
    if isinstance(ready, int):
        return ready
    step, device_token, api = ready
    print("O Windows vai pedir permissão de administrador para instalar o serviço de presença.")
    seen = _Seen(elevator or _default_elevator())
    outcome = await install_presence(
        device_token=device_token,
        step=step,
        api=api,
        sealer=sealer or DpapiSealer(),
        handoff=handoff or PipeHandoffStore(),
        elevator=seen,
    )
    return _report_install(outcome, seen)


class _Planner:
    """No lugar do pedido de UAC, escreve o passo para o instalador. Escrito o passo, quem apaga a
    passagem do token é o instalador, no fim do pedido dele; sem passo, ela sai aqui."""

    def __init__(self, handoff: HandoffStore) -> None:
        self._handoff = handoff
        self._planned = False

    def write(self, blob: bytes) -> Path:
        return self._handoff.write(blob)

    def discard(self, path: Path) -> None:
        if not self._planned:
            self._handoff.discard(path)

    def run(self, script: Path, arguments: list[str]) -> ElevationResult:
        from uniover_agent.adapters.presence_elevation import scripts_refusal  # noqa: PLC0415

        refusal = scripts_refusal(script)
        try:
            data = elevated_inputs.step_data(script, (), arguments)
        except (OSError, elevated_inputs.InputsError) as exc:
            refusal = refusal or str(exc)
        if refusal is not None:
            print(f"Passo de administrador recusado: {refusal}.", file=sys.stderr)
            return ElevationResult("failed")
        print(PLAN_PREFIX + data, flush=True)
        self._planned = True
        return ElevationResult("ok", 0)


async def plan(settings: Settings, store: SecretStore) -> int:
    """O passo de `install` para o instalador, sem pedir elevação: uma linha com os valores em JSON
    e base64. O token fica no arquivo de passagem de sempre; a linha leva só o caminho."""
    ready = _install_step(settings, store)
    if isinstance(ready, int):
        return ready
    step, token, api = ready
    planner, sealer = _Planner(TempHandoffStore()), DpapiSealer()
    outcome = await install_presence(
        device_token=token, step=step, api=api, sealer=sealer, handoff=planner, elevator=planner
    )
    return EXIT_OK if outcome == "installed" else _report_install(outcome, _Seen(planner))


def _report_install(outcome: str, seen: _Seen) -> int:
    if outcome == "installed":
        print("Serviço de presença instalado: o app passa a ver este PC ligado mesmo sem sessão.")
        return EXIT_OK
    if outcome == "cancelled":
        print(_DECLINED)
        return EXIT_DECLINED
    if outcome == "api_failed":
        print("A API não entregou o token de presença. Tente de novo mais tarde.", file=sys.stderr)
        return EXIT_FAILURE
    print(seen.failure("A instalação"), file=sys.stderr)
    return EXIT_FAILURE


def _device_token(agent_id: str | None, open_store: Callable[[], SecretStore] | None) -> str | None:
    if not agent_id or open_store is None:
        return None
    try:
        return open_store().get(agent_id)
    except Exception as exc:
        _log.warning(
            "cofre indisponível (%s); o token de presença fica para depois", type(exc).__name__
        )
        return None


async def uninstall(
    settings: Settings | None,
    open_store: Callable[[], SecretStore] | None,
    *,
    api: PresenceTokenApi | None = None,
    elevator: Elevator | None = None,
) -> int:
    """Tira o serviço de presença e o token dele. Um pedido de UAC; recusado, nada muda.

    Tirar o serviço do PC não depende da configuração do agente, do cofre nem da API: sem algum
    deles, o serviço sai do mesmo jeito e só a retirada do token na API fica para depois."""
    if not is_windows():
        print(_WINDOWS_ONLY, file=sys.stderr)
        return EXIT_FAILURE
    from uniover_agent.composition.secure_desktop import protected_script  # noqa: PLC0415

    # A cópia do serviço da tela de bloqueio traz o mesmo script: tira também uma presença instalada
    # antes de o próprio serviço guardar a dele.
    script = protected_script(("presence", "desktop"), (SCRIPT_NAME,), _UPDATE_FIRST)
    if script is None:
        return EXIT_FAILURE
    agent_id = settings.agent_id if settings is not None else None
    device_token = _device_token(agent_id, open_store)
    resolved_api = api
    if resolved_api is None and agent_id and settings is not None and settings.api_url:
        try:
            resolved_api = _default_api(require_api_url(settings), agent_id)
        except ConfigError as exc:
            _log.warning("endereço da API recusado (%s); o token de presença fica para depois", exc)
    print("O Windows vai pedir permissão de administrador para tirar o serviço de presença.")
    seen = _Seen(elevator or _default_elevator(in_place=True))
    outcome = await uninstall_presence(
        device_token=device_token if resolved_api is not None else None,
        step=ElevatedStep(script, ("-Action", "uninstall")),
        api=resolved_api or _NoApi(),
        elevator=seen,
    )
    if outcome == "removed":
        print("Serviço de presença removido.")
        return EXIT_OK
    if outcome == "removed_api_pending":
        print(
            "Serviço de presença removido deste PC. A API não confirmou a retirada do token; "
            "ele deixa de valer de vez se o PC for desconectado no app."
        )
        return EXIT_OK
    if outcome == "cancelled":
        print(_DECLINED)
        return EXIT_DECLINED
    print(seen.failure("A remoção"), file=sys.stderr)
    return EXIT_FAILURE


def status() -> int:
    from uniover_agent.adapters.windows_service import query_state  # noqa: PLC0415

    state = query_state(SERVICE_NAME)
    texts = {
        "running": "no ar",
        "stopped": "parado",
        "starting": "iniciando",
        "stopping": "parando",
        "not_installed": "não instalado",
        "unknown": "estado desconhecido",
    }
    print(f"Serviço de presença: {texts[state]}.")
    return EXIT_OK


class _NoApi:
    """Sem `agent_id` ou endereço da API: a remoção do PC segue, e o token fica para depois."""

    async def issue(self, device_token: str) -> str:
        raise NotImplementedError

    async def revoke(self, device_token: str) -> None:
        return None
