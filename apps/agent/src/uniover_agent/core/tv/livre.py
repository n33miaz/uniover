"""TV Livre: instalar o launcher próprio da TV, defini-lo como padrão e voltar ao original.

Tudo é opt-in e reversível, e a ordem dos passos é o que impede a TV de ficar sem tela inicial
(`apps/tv-launcher/README.md` tem a mesma sequência, com os comandos):

- **Instalar** identifica e guarda o launcher de fábrica por leitura, sem trocar a Home; só então
  instala e abre o app uma vez. Atualizar por cima (a Home já é o TV Livre) não tem original a
  capturar e nunca para num erro do launcher de fábrica.
- **Definir como padrão** só vale depois de verificar que a home nova virou o padrão; qualquer
  falha devolve o original. O launcher de fábrica só é desativado (opcional) depois da conferência.
- **Voltar ao original** é o caminho inverso: reabilita, define o original, verifica, e só então
  desinstala. Sem a verificação, nada é desinstalado.

O estado anterior (launcher de fábrica e o que foi desativado) é gravado em disco ANTES de cada
passo que muda a TV, para que uma queda do agente no meio ainda deixe a volta possível. Nenhum
texto livre chega ao shell da TV: os comandos são fixos e o nome de pacote é validado.
"""

import asyncio
import base64
import hashlib
import io
import json
import logging
import re
import tempfile
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final, Protocol

from PIL import Image, UnidentifiedImageError

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.tv.cleanup import PROTECTED_PACKAGES, PROTECTED_PREFIXES
from uniover_agent.core.tv.livre_config import (
    InvalidConfigError,
    build_launcher_config,
    is_valid_package_name,
)
from uniover_agent.core.tv.presence import SleepScreenObserver
from uniover_agent.core.tv.state_owner import with_mac
from uniover_agent.ports import AdbError, AdbNotReady, Clock, Transport, TransportError
from uniover_agent.ports.tv_livre import LauncherApkError, LauncherApkSource, TvLivreAdb

_log = logging.getLogger(__name__)

CAPABILITY: Final = "tv.livre.v1"
# O agente entende os acréscimos do segundo passo do módulo (tempo no pedido de dormir, nível do
# launcher e apply sem interromper no estado). Só vai ao `hello` depois de a API listá-la.
EXTENDED_CAPABILITY: Final = "tv.livre.v2"
SLEEP_NO_INSTALL_CAPABILITY: Final = "tv.livre.sleep-no-install.v1"
# O aviso ao dono (`notice`) num resultado `ok`. Separada de `tv.livre.v2`: a API que só conhece
# aquela tem o resultado fechado e recusaria o campo. Só vai ao `hello` depois de a API listá-la.
NOTICE_CAPABILITY: Final = "tv.livre.notice.v1"
# A API aceita `publishedVersion` no estado (uma anterior recusaria o campo). É só uma entrada de
# `features`: o agente não a declara no `hello`, porque a API nada faz de diferente por causa dela.
PUBLISHED_VERSION_FEATURE: Final = "tv.livre.state.published_version"
# Quanto vale a versão publicada já lida; a leitura que falhou é refeita mais cedo.
PUBLISHED_VERSION_TTL_SECONDS: Final = 300.0
PUBLISHED_VERSION_RETRY_SECONDS: Final = 60.0
PACKAGE: Final = "br.uniover.launcher"
HOME_COMPONENT: Final = f"{PACKAGE}/.HomeActivity"
SLEEP_COMPONENT: Final = f"{PACKAGE}/.SleepActivity"
FILES_DIR: Final = f"/sdcard/Android/data/{PACKAGE}/files"
MIN_SDK: Final = 28
MAX_PHOTO_BYTES: Final = 400 * 1024
PHOTO_TTL_SECONDS: Final = 600.0
MAX_STATE_APPS: Final = 300
MAX_PHOTO_SIDE: Final = 4096
MAX_SLEEP_MINUTES: Final = 720
# O launcher sem a pergunta de nível (anterior ao nível 2) conta como nível 1.
OLD_LAUNCHER_LEVEL: Final = 1
AUDIT_LIMIT: Final = 50
SEND_FAILED: Final = "send_failed"
STARTUP_WAIT_SECONDS: Final = 1.5
# Na TV TCL, o gerenciador de teclas envia o POWER a este app de TV ao vivo: sem ele (desinstalado
# para o usuário 0 por um debloat antigo) a TV não desliga pela tecla física nem pelo controle.
TCL_TV_PACKAGE: Final = "com.tcl.tv"
TCL_PACKAGE_MISSING: Final = "tcl_tv_package_missing"
_TCL_BRAND: Final = "tcl"
_TCL_MISSING_NOTICE: Final = (
    "O app de TV ao vivo da TCL estava removido e a TV não desligava pelo controle. "
    "Restaurei o pacote com.tcl.tv; não o remova de novo."
)
_TCL_FAILED_NOTICE: Final = (
    "O app de TV ao vivo da TCL (com.tcl.tv) está removido e não consegui restaurá-lo: "
    "a TV pode não desligar pelo controle."
)

_COMPONENT: Final = re.compile(
    r"[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+/\.?[A-Za-z0-9_.$]+"
)
_VERSION_NAME: Final = re.compile(r"versionName=(\S{1,40})")
_DIGITS: Final = re.compile(r"\d{1,3}")
_PID: Final = re.compile(r"\d+")
_OWNER_OF_COMPONENT: Final = re.compile(r"([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+)/")
_HOME_ROLE_HOLDER: Final = re.compile(
    r"name=android\.app\.role\.HOME\s+holders=([A-Za-z][A-Za-z0-9_.]+)"
)
_LAUNCHER_LEVEL: Final = re.compile(r'result=\d+, data="level=(\d{1,2})"')
# O app da frente: o pacote da atividade retomada (`ActivityRecord{hash u0 pacote/.Atividade t12}`).
_RESUMED_PACKAGE: Final = re.compile(
    r"ResumedActivity[:=]\s*ActivityRecord\{\S+ u\d+ "
    r"([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+)/"
)
_FOREGROUND: Final = 'dumpsys activity activities | grep -E "ResumedActivity"'
_MAIN: Final = "-a android.intent.action.MAIN"
_HOME_CATEGORY: Final = "-c android.intent.category.HOME"
_RESOLVE_HOME: Final = f"cmd package resolve-activity --brief {_MAIN} {_HOME_CATEGORY}"
_QUERY_HOME: Final = f"cmd package query-activities --brief {_MAIN} {_HOME_CATEGORY}"
_OPEN_LAUNCHER: Final = f"am start -n {HOME_COMPONENT}"
_BROADCAST: Final = (
    f"am broadcast -n {PACKAGE}/.ConfigReceiver -a {PACKAGE}.action.APPLY_CONFIG --es config_b64 "
)
_QUERY_LEVEL: Final = f"am broadcast -n {PACKAGE}/.ConfigReceiver -a {PACKAGE}.action.QUERY"
SLEEP_MINUTES_EXTRA: Final = f"{PACKAGE}.extra.MAX_MINUTES"

# Além dos pacotes que o fechamento de apps já protege: peças sem as quais instalar, conceder
# permissão ou parear um controle Bluetooth deixa de funcionar.
EXTRA_PROTECTED: Final = frozenset(
    {
        "com.android.shell",
        "com.android.packageinstaller",
        "com.google.android.packageinstaller",
        "com.android.permissioncontroller",
        "com.google.android.permissioncontroller",
        "com.android.keychain",
        "com.android.certinstaller",
        "com.android.inputdevices",
    }
)
PROTECTED_DISABLE_PREFIXES: Final = (*PROTECTED_PREFIXES, "com.android.bluetooth")
PROTECTED_DISABLE_FRAGMENTS: Final = ("remote",)


class LivreError(Exception):
    """Falha do módulo. `code` é estável (vai à API); `message` é seguro para a tela do dono."""

    def __init__(self, code: str, message: str, *, rejected: bool = False) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        # Recusa por regra (pedido que não deve ser repetido igual), em vez de falha do aparelho.
        self.rejected = rejected


@dataclass(frozen=True, slots=True)
class LivreApp:
    package: str
    factory: bool
    disabled: bool


@dataclass(frozen=True, slots=True)
class LivreState:
    """Corpo de `tv.livre.state.v1` (sem o `requestId` e o horário, que a mensagem acrescenta)."""

    supported: bool
    sdk: int | None
    installed: bool
    version: str | None
    is_home: bool
    factory_launcher: str | None
    disabled_packages: tuple[str, ...]
    apps: tuple[LivreApp, ...]
    # O nível do launcher instalado (o que ele sabe fazer); `None` sem o app ou sem resposta.
    launcher_level: int | None = None


def _package_of(component: str) -> str:
    return component.split("/", 1)[0]


def _components(text: str) -> list[str]:
    """Os componentes `pacote/Atividade` de uma saída, na ordem e sem repetir."""
    found: list[str] = []
    for line in text.splitlines():
        candidate = line.strip()
        if _COMPONENT.fullmatch(candidate) and candidate not in found:
            found.append(candidate)
    return found


def is_protected_for_disable(package: str, live: frozenset[str]) -> bool:
    """Pacote que `pm disable-user` nunca toca. `live` são os lidos da TV agora.

    Regra própria (e não a do fechamento de apps): aquela protege tudo que não é "app de uso",
    o que recusaria justamente os apps de fábrica que o dono quer desativar.
    """
    if (
        package in live
        or package in PROTECTED_PACKAGES
        or package in EXTRA_PROTECTED
        or package == TCL_TV_PACKAGE
    ):
        return True
    lowered = package.lower()
    return lowered.startswith(PROTECTED_DISABLE_PREFIXES) or any(
        fragment in lowered for fragment in PROTECTED_DISABLE_FRAGMENTS
    )


def is_decodable_jpeg(photo: bytes) -> bool:
    """JPEG de verdade: o cabeçalho diz JPEG com lados razoáveis e a imagem inteira decodifica.

    Três bytes iniciais não bastam: um arquivo truncado ou corrompido chegaria à TV e o launcher
    cairia para o degradê sem ninguém saber por quê.
    """
    try:
        with Image.open(io.BytesIO(photo)) as image:
            width, height = image.size
            if image.format != "JPEG" or not (
                0 < width <= MAX_PHOTO_SIDE and 0 < height <= MAX_PHOTO_SIDE
            ):
                return False
            image.load()
    except UnidentifiedImageError, OSError, SyntaxError, ValueError:
        return False
    return True


def _photo_matches(photo: bytes, sha256: str) -> bool:
    """JPEG que decodifica e tem o hash anunciado (roda numa thread: é a parte pesada)."""
    return is_decodable_jpeg(photo) and hashlib.sha256(photo).hexdigest() == sha256


class PhotoStaging:
    """Junta os pedaços da foto do fundo e a guarda, na memória, até o `apply` que a cita."""

    def __init__(self, clock: Clock) -> None:
        self._clock = clock
        self._photo_id: str | None = None
        self._parts: dict[int, bytes] = {}
        self._ready: bytes | None = None
        self._since = 0.0

    async def add(self, photo_id: str, index: int, total: int, sha256: str, data: str) -> None:
        """Guarda um pedaço; ao completar, confere tamanho, JPEG e hash (senão `LivreError`).

        Os pedaços chegam pelo leitor da conexão, na ordem. Só a conferência final (decodificar
        até 400 KiB de JPEG e o hash) vai para uma thread: o laço segue livre e quem chama ainda
        espera por ela, então o `apply` que vem depois já encontra a foto pronta."""
        now = self._clock.monotonic()
        if photo_id != self._photo_id or now - self._since > PHOTO_TTL_SECONDS:
            self._photo_id, self._parts, self._ready, self._since = photo_id, {}, None, now
        try:
            self._parts[index] = base64.b64decode(data, validate=True)
        except ValueError:
            self._reset()
            raise LivreError("invalid_photo", "A foto veio corrompida.", rejected=True) from None
        if len(self._parts) < total:
            return
        photo = b"".join(self._parts[i] for i in range(total) if i in self._parts)
        valid = (
            len(self._parts) == total
            and 0 < len(photo) <= MAX_PHOTO_BYTES
            and await asyncio.to_thread(_photo_matches, photo, sha256)
        )
        if not valid:
            self._reset()
            raise LivreError("invalid_photo", "A foto veio corrompida.", rejected=True)
        self._ready = photo

    def take(self, photo_id: str) -> bytes | None:
        if (
            self._ready is None
            or photo_id != self._photo_id
            or self._clock.monotonic() - self._since > PHOTO_TTL_SECONDS
        ):
            return None
        return self._ready

    def _reset(self) -> None:
        self._photo_id, self._parts, self._ready = None, {}, None


class LivreStateFile:
    """O que precisa sobreviver a uma queda do agente: o original e o que foi desativado."""

    def __init__(
        self, path: Path | Callable[[], Path], tv_mac: Callable[[], str | None] = lambda: None
    ) -> None:
        # A callable is resolved at the first use: only then is this run the one that owns the file.
        self._where = path
        self._tv_mac = tv_mac

    @property
    def _path(self) -> Path:
        if not isinstance(self._where, Path):
            self._where = self._where()
        return self._where

    def load(self) -> dict[str, Any]:
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
        except OSError, ValueError:
            return {}
        return data if isinstance(data, dict) else {}

    def save(self, data: dict[str, Any]) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self._path.with_suffix(".tmp")
        data = with_mac(self._path, data, self._tv_mac())
        temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        temporary.replace(self._path)

    def delete(self) -> None:
        self._path.unlink(missing_ok=True)


# Ações que consultam ou mexem no launcher pelo ADB: já derrubaram o serviço do controle da TV.
_REMOTE_RISK_ACTIONS: Final = frozenset({"install", "set-home", "restore", "apply", "set-apps"})


class RemoteDropGuard(Protocol):
    """Quem cuida da sessão do controle enquanto uma operação pesada roda pelo ADB."""

    def expect_remote_drop(self) -> None: ...

    def settle_remote_drop(self) -> None: ...


class TvLivre:
    """Os passos do TV Livre sobre o canal ADB; um por vez."""

    def __init__(  # noqa: PLR0913, PLR0917 - dependências injetadas, todas necessárias
        self,
        adb: TvLivreAdb,
        apk: LauncherApkSource,
        state: LivreStateFile,
        photos: PhotoStaging,
        clock: Clock,
        remote_guard: RemoteDropGuard | None = None,
        extended: Callable[[], bool] = lambda: False,
        notice: Callable[[], bool] = lambda: False,
        published: Callable[[], bool] = lambda: False,
    ) -> None:
        self._remote_guard = remote_guard
        # A API entende os acréscimos (`EXTENDED_CAPABILITY`): sem isso o agente age como antes.
        self._extended = extended
        # A API aceita `notice` no resultado `ok` (`NOTICE_CAPABILITY`): sem isso o aviso não vai.
        self._notice_supported = notice
        # A API aceita a versão publicada no estado (`PUBLISHED_VERSION_FEATURE`).
        self._published_supported = published
        # A versão publicada lida por último e até quando vale; `None` pede uma nova leitura.
        self._published: tuple[str | None, float] | None = None
        self._apply_deferred = False
        self._notice: str | None = None
        self._notice_is_failure = False
        self._adb = adb
        self._apk = apk
        self._state = state
        self._photos = photos
        self._clock = clock
        self._lock = asyncio.Lock()

    @property
    def extended(self) -> bool:
        return self._extended()

    @property
    def notice_supported(self) -> bool:
        return self._notice_supported()

    @property
    def published_supported(self) -> bool:
        return self._published_supported()

    async def published_version(self) -> str | None:
        """A versão do launcher publicado agora; `None` se não deu para saber.

        Fica fora da trava do ADB: é só rede, e não pode segurar o próximo passo na TV."""
        now = self._clock.monotonic()
        if self._published is not None and now < self._published[1]:
            return self._published[0]
        version = await self._apk.published_version()
        ttl = PUBLISHED_VERSION_RETRY_SECONDS if version is None else PUBLISHED_VERSION_TTL_SECONDS
        self._published = (version, now + ttl)
        return version

    def take_apply_deferred(self) -> bool:
        """Se o último `apply` só gravou a configuração (outro app estava na frente); lê uma vez."""
        deferred, self._apply_deferred = self._apply_deferred, False
        return deferred

    def take_notice(self) -> str | None:
        """Aviso para o dono deixado pela última ação (o pedido deu certo); lê uma vez."""
        notice, self._notice = self._notice, None
        self._notice_is_failure = False
        return notice

    @property
    def notice_is_failure(self) -> bool:
        """O aviso pendente é de algo que não deu certo (o resultado `ok` não leva texto)."""
        return self._notice is not None and self._notice_is_failure

    # --- leitura ------------------------------------------------------------------------------

    async def read_state(self) -> LivreState:
        async with self._lock:
            return await self._read_state()

    async def _read_state(self) -> LivreState:
        sdk = await self._sdk()
        if sdk is None:
            raise AdbNotReady("a TV ainda está inicializando")
        if sdk < MIN_SDK or not await self._has_leanback():
            return LivreState(False, sdk, False, None, False, None, (), ())
        stored = self._state.load()
        installed = "package:" in (await self._adb.shell(f"pm path {PACKAGE}")).text
        version = None
        level = None
        if installed:
            match = _VERSION_NAME.search((await self._adb.shell(f"dumpsys package {PACKAGE}")).text)
            version = match.group(1) if match else None
            level = await self._launcher_level()
        resolved = _components((await self._adb.shell(_RESOLVE_HOME)).text)
        is_home = bool(resolved) and _package_of(resolved[-1]) == PACKAGE
        factory = stored.get("factory")
        disabled = stored.get("disabled", [])
        if (
            isinstance(factory, str)
            and _COMPONENT.fullmatch(factory)
            and isinstance(disabled, list)
            and not is_home
        ):
            package = _package_of(factory)
            factory_may_be_disabled = package in disabled
            role_is_ours = await self._home_role_holder() == PACKAGE
            if factory_may_be_disabled or role_is_ours:
                # Uma queda pode ocorrer depois de mudar o papel HOME e antes de desativar a
                # fábrica, ou depois de desativá-la. Em ambos os casos a próxima leitura repara.
                await self._restore_home(factory, enable=factory_may_be_disabled)
                if (
                    await self._resolved_home_package() == package
                    and await self._home_role_holder() == package
                ):
                    await self._forget_disabled(stored, package)
                    stored = self._state.load()
        ours: list[str] = [p for p in stored.get("disabled", []) if is_valid_package_name(p)]
        return LivreState(
            True,
            sdk,
            installed,
            version,
            is_home,
            stored.get("factory") if isinstance(stored.get("factory"), str) else None,
            tuple(ours),
            await self._apps(frozenset(ours)),
            level,
        )

    async def _launcher_level(self) -> int | None:
        """O nível do launcher, perguntado a ele; o que não sabe responder é o nível 1.

        Um launcher anterior ignora a ação e devolve só o código padrão. Falha do ADB não diz nada
        sobre o app: `None`, e quem lê não conclui que há versão velha."""
        result = await self._adb.shell(_QUERY_LEVEL)
        if not result.ok:
            return None
        match = _LAUNCHER_LEVEL.search(result.text)
        return int(match.group(1)) if match else OLD_LAUNCHER_LEVEL

    async def _sdk(self) -> int | None:
        # Algumas TVs imprimem linhas de ruído antes da resposta: vale a última linha só de dígitos.
        text = (await self._adb.shell("getprop ro.build.version.sdk")).text
        numbers = [line.strip() for line in text.splitlines() if _DIGITS.fullmatch(line.strip())]
        return int(numbers[-1]) if numbers else None

    async def _apps(self, disabled_by_us: frozenset[str]) -> tuple[LivreApp, ...]:
        launchable = [app.package for app in await self._adb.list_apps()]
        system = (await self._adb.shell("pm list packages -s -f")).text
        factory: set[str] = set()
        for line in system.splitlines():
            path, _, package = line.strip().removeprefix("package:").rpartition("=")
            if package and not path.startswith("/data/"):
                factory.add(package)
        disabled = {
            line.strip().removeprefix("package:")
            for line in (await self._adb.shell("pm list packages -d")).text.splitlines()
        }
        packages = [p for p in dict.fromkeys(launchable) if p != PACKAGE]
        packages += [p for p in sorted(disabled_by_us) if p not in packages]
        return tuple(
            LivreApp(package, package in factory, package in disabled)
            for package in packages[:MAX_STATE_APPS]
            if is_valid_package_name(package)
        )

    # --- passos -------------------------------------------------------------------------------

    async def run(self, body: dict[str, Any]) -> None:
        """Executa a ação do pedido. Levanta `LivreError`, `AdbError` ou `LauncherApkError`.

        Enquanto ela roda, o gerenciador sabe que o controle da TV pode cair; ao fim (com êxito ou
        não) ele arma o vigia, e o resultado da ação não muda por causa disso.
        """
        guard = self._remote_guard if body.get("action") in _REMOTE_RISK_ACTIONS else None
        if guard is not None:
            guard.expect_remote_drop()
        try:
            await self._run_action(body)
        finally:
            if guard is not None:
                try:
                    guard.settle_remote_drop()
                except Exception:
                    _log.exception("TV Livre: falha ao conferir o controle da TV")

    async def _run_action(self, body: dict[str, Any]) -> None:
        action = body.get("action")
        async with self._lock:
            if action == "status":
                # Só confirma que a TV responde; o estado sai da leitura que o handler faz depois.
                await self._read_support()
                return
            await self._require_supported()
            if action == "install":
                await self._install()
            elif action == "set-home":
                await self._set_home(body.get("disableFactory") is True)
            elif action == "restore":
                await self._restore(body.get("uninstall") is not False)
            elif action == "apply":
                await self._apply(body)
            elif action == "set-apps":
                await self._set_apps(body.get("disable") or [], body.get("enable") or [])
            elif action == "sleep":
                await self._sleep(body.get("minutes"), skip_install=body.get("skipInstall") is True)
            else:
                raise LivreError("unknown_action", "Ação desconhecida.", rejected=True)

    async def _require_supported(self) -> None:
        state = await self._read_support()
        if not state:
            raise LivreError(
                "unsupported",
                "Esta TV não é Android TV ou Google TV (Android 9 ou mais).",
                rejected=True,
            )

    async def _read_support(self) -> bool:
        sdk = await self._sdk()
        if sdk is None:
            raise AdbNotReady("a TV ainda está inicializando")
        if sdk < MIN_SDK:
            return False
        return await self._has_leanback()

    async def _has_leanback(self) -> bool:
        result = await self._adb.shell("pm list features")
        if not result.ok or not result.text.strip():
            raise AdbNotReady("a TV ainda está inicializando")
        return "android.software.leanback" in result.text

    async def _is_installed(self) -> bool:
        return "package:" in (await self._adb.shell(f"pm path {PACKAGE}")).text

    async def _require_installed(self) -> None:
        if not await self._is_installed():
            raise LivreError(
                "not_installed", "O TV Livre ainda não está instalado na TV.", rejected=True
            )

    async def _resolved_home(self) -> str | None:
        found = _components((await self._adb.shell(_RESOLVE_HOME)).text)
        return found[-1] if found else None

    async def _set_home_activity(self, component: str) -> bool:
        """`set-home-activity`, com a repetição `--user 0` que alguns sistemas pedem."""
        for command in (
            f"cmd package set-home-activity {component}",
            f"cmd package set-home-activity --user 0 {component}",
        ):
            result = await self._adb.shell(command)
            if "Success" in result.text:
                return True
        return False

    async def _capture_original(self) -> dict[str, Any]:
        """Guarda a Home atual após confirmar que ela consta entre as atividades HOME."""
        stored = self._state.load()
        if isinstance(stored.get("factory"), str) and stored["factory"]:
            return stored
        current = await self._resolved_home()
        candidates = [
            c
            for c in _components((await self._adb.shell(_QUERY_HOME)).text)
            if _package_of(c) != PACKAGE
        ]
        candidates = list(dict.fromkeys(candidates))
        if current is not None and current in candidates:
            stored.update({"factory": current, "candidates": candidates})
            stored.setdefault("disabled", [])
            self._state.save(stored)
            return stored
        raise LivreError(
            "no_factory_launcher",
            "Não achei a tela inicial atual da TV para garantir a volta; nada foi instalado.",
            rejected=True,
        )

    async def _runs(self, command: str, package: str) -> bool:
        """Abre e confere que de fato abriu: `am start` sem erro E o processo do app vivo.

        Um APK que instala mas não inicia (ou cai ao abrir) passaria na verificação do gerenciador
        de pacotes; esta é a conferência de que a tela inicial realmente executa.
        """
        started = await self._adb.shell(command)
        if not started.ok or any(
            line.strip().startswith("Error") or "Exception" in line
            for line in started.text.splitlines()
        ):
            return False
        await self._clock.sleep(STARTUP_WAIT_SECONDS)
        alive = await self._adb.shell(f"pidof {package}")
        running = any(_PID.fullmatch(token) for token in alive.text.split())
        if running and isinstance(self._remote_guard, SleepScreenObserver):
            # A tela inicial já abriu, mesmo que uma etapa posterior da ação falhe.
            self._remote_guard.sleep_screen_closed()
        return running

    async def _require_launcher_runs(self) -> None:
        if not await self._runs(_OPEN_LAUNCHER, PACKAGE):
            raise LivreError(
                "launcher_not_running",
                "O TV Livre instalou, mas não abriu na TV; nada foi alterado na tela inicial.",
            )

    async def _restore_home(self, component: str, *, enable: bool = False) -> None:
        """Tenta devolver a tela inicial anterior depois de uma troca que não pôde ser confirmada.

        A volta é melhor esforço: a falha original continua sendo a que vai para a API, mas abrir a
        activity explicitamente evita depender de como cada fabricante interpreta o intent HOME.
        """
        package = _package_of(component)
        if enable:
            await self._adb.shell(f"pm enable --user 0 {package}")
        await self._set_home_activity(component)
        await self._runs(f"am start -n {component}", package)

    async def _install(self) -> None:
        # Atualizar por cima não troca a tela inicial, e com o TV Livre já como Home não há original
        # a capturar. Quem responde isso é a Home lida da TV, e não a pergunta "está instalado?":
        # uma leitura que falhe na TV faria a atualização parar num erro do launcher de fábrica, que
        # não tem nada a ver com ela. "Usar Como Tela Inicial" captura o seu antes de trocar.
        was_home = await self._resolved_home_package() == PACKAGE
        if not was_home and not await self._is_installed():
            await self._capture_original()
        # Antes de instalar: é melhor esforço e o aviso não pode se perder se a instalação falhar.
        await self._ensure_tcl_tv_package()
        apk = await self._apk.fetch()
        # O que se baixou é a publicação de agora: o estado que sai a seguir a lê de novo.
        self._published = None
        result = await self._adb.install(apk.path)
        if "INSTALL_FAILED_UPDATE_INCOMPATIBLE" in result.text:
            raise LivreError(
                "signature_mismatch",
                "Há um TV Livre de outra assinatura: use Voltar ao Original e instale outra vez.",
            )
        if not result.ok or "Success" not in result.text:
            raise LivreError("install_failed", "A TV não aceitou a instalação.")
        # Abre uma vez: cria a pasta da configuração. O launcher de fábrica segue como padrão.
        await self._require_launcher_runs()
        if was_home and await self._resolved_home_package() != PACKAGE:
            # Atualizar por cima não deve tirar o TV Livre do lugar de tela inicial: se o sistema
            # soltou o papel na troca do app, refaz a escolha, e nunca deixa a TV de fábrica.
            if not await self._set_home_activity(HOME_COMPONENT):
                _log.warning("TV Livre: a atualização perdeu a tela inicial e não a recuperei")

    async def _is_tcl(self) -> bool:
        """Fabricante ou marca TCL (qual dos dois diz TCL varia por modelo)."""
        for prop in ("ro.product.manufacturer", "ro.product.brand"):
            result = await self._adb.shell(f"getprop {prop}")
            if result.ok and _TCL_BRAND in result.text.lower():
                return True
        return False

    async def _ensure_tcl_tv_package(self) -> None:
        """Na TV TCL, devolve o `com.tcl.tv` se ele foi removido; é melhor esforço e nunca falha.

        A instalação do TV Livre já terminou: um problema aqui só vira aviso para o dono.
        """
        try:
            if not await self._is_tcl():
                return
            listed = await self._adb.shell(f"pm list packages --user 0 {TCL_TV_PACKAGE}")
            lines = {line.strip() for line in listed.text.splitlines()}
            if listed.ok and f"package:{TCL_TV_PACKAGE}" in lines:
                return
            _log.warning("TV Livre: %s ausente na TV TCL; restaurando", TCL_TV_PACKAGE)
            restored = await self._adb.shell(f"cmd package install-existing {TCL_TV_PACKAGE}")
            if restored.ok and "installed for user" in restored.text:
                self._notice = _TCL_MISSING_NOTICE
                return
            _log.warning("TV Livre: não consegui restaurar %s", TCL_TV_PACKAGE)
        except AdbError, OSError:
            _log.warning("TV Livre: falha ao conferir %s", TCL_TV_PACKAGE, exc_info=True)
        self._notice = _TCL_FAILED_NOTICE
        self._notice_is_failure = True

    async def _install_for_sleep(self) -> None:
        """`_install` com a mesma vigia do controle que a ação "Instalar" arma em `run`."""
        guard = self._remote_guard
        if guard is not None:
            guard.expect_remote_drop()
        try:
            _log.info("TV Livre: launcher ausente; instalo antes do Modo Dormir")
            await self._install()
        finally:
            if guard is not None:
                try:
                    guard.settle_remote_drop()
                except Exception:
                    _log.exception("TV Livre: falha ao conferir o controle da TV")

    async def _apply(self, body: dict[str, Any]) -> None:
        await self._require_installed()
        photo: bytes | None = None
        photo_id = body.get("photoId")
        if isinstance(photo_id, str):
            photo = self._photos.take(photo_id)
            if photo is None:
                raise LivreError(
                    "photo_missing", "A foto não chegou inteira; envie de novo.", rejected=True
                )
        revision = body.get("revision")
        try:
            config = build_launcher_config(
                str(body.get("configJson", "")),
                revision if isinstance(revision, int) else -1,
                photo=photo is not None,
            )
        except InvalidConfigError as exc:
            raise LivreError(
                "invalid_config", f"Configuração recusada ({exc}).", rejected=True
            ) from None
        text = json.dumps(config, ensure_ascii=False, separators=(",", ":"))
        if not await self._files_dir_ready():
            if photo is not None:
                raise LivreError(
                    "no_files_dir", "A TV não tem a pasta do app: a foto não foi enviada."
                )
            await self._broadcast(text)
        else:
            with tempfile.TemporaryDirectory(prefix="uniover-livre-") as scratch:
                if photo is not None:
                    await self._push_atomic(Path(scratch), "wallpaper.jpg", photo)
                await self._push_atomic(Path(scratch), "config.json", text.encode("utf-8"))
        # Sem prazo no pedido, o launcher usa a última configuração que chegou à TV.
        stored = self._state.load()
        minutes = config.get("sleep", {}).get("maxMinutes", 0)
        if minutes != stored.get("sleepMinutes", 0):
            stored["sleepMinutes"] = minutes
            self._state.save(stored)
        if self._extended() and await self._other_app_in_front():
            # Alguém está vendo outra coisa: o arquivo chegou, e a tela inicial o lê sozinha quando
            # voltar à frente. Abrir a home agora tiraria o filme da tela.
            self._apply_deferred = True
            return
        await self._require_launcher_runs()

    async def _foreground_package(self) -> str | None:
        """O app que está na frente, lido uma vez do ADB já aberto; `None` se não deu para saber."""
        result = await self._adb.shell(_FOREGROUND)
        if not result.ok:
            return None
        match = _RESUMED_PACKAGE.search(result.text)
        return match.group(1) if match else None

    async def _other_app_in_front(self) -> bool:
        """Há um app que não é tela inicial na frente. Sem certeza, não: a home abre como antes."""
        package = await self._foreground_package()
        if package is None:
            return False
        stored = self._state.load()
        homes = {PACKAGE}
        homes.update(_package_of(c) for c in stored.get("candidates", []) if isinstance(c, str))
        if isinstance(stored.get("factory"), str):
            homes.add(_package_of(stored["factory"]))
        resolved = await self._resolved_home_package()
        if resolved is not None:
            homes.add(resolved)
        return package not in homes

    async def _files_dir_ready(self) -> bool:
        if (await self._adb.shell(f"ls {FILES_DIR}")).ok:
            return True
        await self._adb.shell(_OPEN_LAUNCHER)
        return (await self._adb.shell(f"ls {FILES_DIR}")).ok

    async def _push_atomic(self, scratch: Path, name: str, content: bytes) -> None:
        """Envia como `.tmp` e renomeia: o app nunca lê um arquivo pela metade."""
        local = scratch / name
        local.write_bytes(content)
        await self._adb.push(local, f"{FILES_DIR}/{name}.tmp")
        moved = await self._adb.shell(f"mv -f {FILES_DIR}/{name}.tmp {FILES_DIR}/{name}")
        if not moved.ok:
            raise LivreError("push_failed", "A TV não aceitou o arquivo.")

    async def _broadcast(self, config_text: str) -> None:
        encoded = base64.b64encode(config_text.encode("utf-8")).decode("ascii")
        result = await self._adb.shell(f"{_BROADCAST}'{encoded}'")
        if "result=1" not in result.text:
            raise LivreError("push_failed", "A TV não aceitou a configuração.")

    async def _set_home(  # noqa: PLR0912 - cada ramo é uma verificação ou volta da troca
        self, disable_factory: bool
    ) -> None:
        await self._require_installed()
        stored = await self._capture_original()
        factory = str(stored["factory"])
        package = _package_of(factory)
        # Antes de tocar na tela inicial: a home nova precisa abrir e ficar de pé.
        await self._require_launcher_runs()
        phase = "definir o papel HOME"
        try:
            # Mesmo um timeout aqui pode ter mudado o papel no Android: a volta cobre o comando.
            if not await self._set_home_activity(HOME_COMPONENT):
                raise LivreError(
                    "set_home_failed", "A TV não aceitou a nova tela inicial; nada mudou."
                )
            phase = "conferir a prioridade da Home"
            resolved = await self._resolved_home_package()
            if resolved != PACKAGE and not await self._holds_home_role():
                raise LivreError(
                    "verify_failed", "A nova tela inicial não ficou como padrão; voltei à original."
                )
            if resolved != PACKAGE and not disable_factory:
                raise LivreError(
                    "factory_priority",
                    "Esta TV mantém a tela de fábrica em primeiro lugar. Para usar o TV Livre, "
                    "ative Desativar o Launcher de Fábrica e tente novamente.",
                )
            phase = "abrir a Home antes de desativar a fábrica"
            if not await self._runs(_OPEN_LAUNCHER, PACKAGE):
                raise LivreError(
                    "launcher_not_running", "A nova tela inicial não abriu; voltei à original."
                )
            if disable_factory:
                phase = "conferir o papel HOME antes de desativar a fábrica"
                if not await self._holds_home_role():
                    raise LivreError(
                        "verify_failed",
                        "A TV não confirmou o TV Livre como Home; voltei à original.",
                    )
                disabled = list(stored.get("disabled", []))
                if package not in disabled:
                    disabled.append(package)
                    stored["disabled"] = disabled
                    # Persistir antes: uma queda ainda deixa a volta possível.
                    self._state.save(stored)
                phase = "desativar a Home de fábrica"
                result = await self._adb.shell(f"pm disable-user --user 0 {package}")
                if not result.ok or "disabled" not in result.text:
                    raise LivreError(
                        "disable_failed",
                        "A TV não deixou desativar o launcher de fábrica.",
                    )
                phase = "conferir a Home após desativar a fábrica"
                if await self._resolved_home_package() != PACKAGE:
                    raise LivreError(
                        "verify_failed",
                        "A tela inicial não mudou; reativei a fábrica e voltei.",
                    )
                phase = "abrir a Home após desativar a fábrica"
                if not await self._runs(_OPEN_LAUNCHER, PACKAGE):
                    raise LivreError(
                        "verify_failed",
                        "A Home nova caiu depois da troca; reativei a fábrica e voltei.",
                    )
        except (AdbError, LivreError, OSError) as exc:
            _log.warning(
                "TV Livre: falha ao definir Home na etapa %s (%s)",
                phase,
                type(exc).__name__,
            )
            try:
                await self._restore_home(factory, enable=disable_factory)
                if (
                    await self._resolved_home_package() == package
                    and await self._home_role_holder() == package
                ):
                    if disable_factory:
                        await self._forget_disabled(stored, package)
                else:
                    _log.error("TV Livre: a Home de fábrica ainda não foi confirmada após a volta")
            except AdbError, OSError:
                _log.exception("TV Livre: a volta automática da Home ficou pendente")
            raise

    async def _holds_home_role(self) -> bool:
        """Confere o papel HOME antes de desativar uma Home de fábrica com prioridade maior."""
        return await self._home_role_holder() == PACKAGE

    async def _home_role_holder(self) -> str | None:
        result = await self._adb.shell("dumpsys role")
        holder = _HOME_ROLE_HOLDER.search(result.text) if result.ok else None
        return holder.group(1) if holder is not None else None

    async def _resolved_home_package(self) -> str | None:
        component = await self._resolved_home()
        return _package_of(component) if component else None

    async def _forget_disabled(self, stored: dict[str, Any], package: str) -> None:
        stored["disabled"] = [p for p in stored.get("disabled", []) if p != package]
        self._state.save(stored)

    async def _restore(self, uninstall: bool) -> None:
        stored = self._state.load()
        previous = await self._resolved_home()
        candidates = [c for c in stored.get("candidates", []) if isinstance(c, str)]
        if isinstance(stored.get("factory"), str):
            candidates.insert(0, stored["factory"])
        if not candidates:
            candidates = [
                c
                for c in _components((await self._adb.shell(_QUERY_HOME)).text)
                if _package_of(c) != PACKAGE
            ]
        candidates = list(dict.fromkeys(candidates))
        disabled = [p for p in stored.get("disabled", []) if is_valid_package_name(p)]
        restored = False
        for component in candidates:
            package = _package_of(component)
            # 1. reabilita o launcher (se foi desativado) e 2. define como padrão.
            await self._adb.shell(f"pm enable --user 0 {package}")
            if (
                await self._set_home_activity(component)
                and await self._resolved_home_package() == package
                and await self._runs(f"am start -n {component}", package)
            ):
                restored = True
                break
        if not restored:
            # Não desinstala nada: o launcher novo segue como estava.
            if previous is not None:
                await self._restore_home(previous)
            raise LivreError(
                "verify_failed",
                "Não consegui confirmar a tela inicial original; nada foi desinstalado.",
            )
        remaining: list[str] = []
        for package in disabled:
            result = await self._adb.shell(f"pm enable --user 0 {package}")
            if not result.ok:
                remaining.append(package)
        stored["disabled"] = remaining
        self._state.save(stored)
        if uninstall:
            result = await self._adb.shell(f"pm uninstall {PACKAGE}")
            if "Success" not in result.text and "Unknown package" not in result.text:
                raise LivreError(
                    "uninstall_failed", "A TV voltou ao original, mas não desinstalou o TV Livre."
                )
        self._settle_restored_state(stored, uninstall, remaining)

    def _settle_restored_state(
        self, stored: dict[str, Any], uninstall: bool, remaining: list[str]
    ) -> None:
        """Guarda só o que a TV restaurada ainda precisa; sem nada pendente, apaga o estado."""
        if uninstall and remaining:
            stored.pop("sleepMinutes", None)
            self._state.save(stored)
        elif not uninstall and not remaining and stored.get("sleepMinutes"):
            self._state.save({"sleepMinutes": stored["sleepMinutes"]})
        elif not remaining:
            self._state.delete()

    async def _live_protected(self) -> frozenset[str]:
        """Pacotes que a TV usa agora e que nunca se desativam (lidos; falha de leitura recusa)."""
        protected = {PACKAGE}
        stored = self._state.load()
        if isinstance(stored.get("factory"), str):
            protected.add(_package_of(stored["factory"]))
        protected.update(
            _package_of(c) for c in _components((await self._adb.shell(_QUERY_HOME)).text)
        )
        ime = (await self._adb.shell("settings get secure default_input_method")).text.strip()
        accessibility = (
            await self._adb.shell("settings get secure enabled_accessibility_services")
        ).text.strip()
        protected.update(_OWNER_OF_COMPONENT.findall(f"{ime}\n{accessibility}"))
        return frozenset(protected)

    async def _set_apps(self, disable: list[str], enable: list[str]) -> None:
        packages = [*disable, *enable]
        if not all(is_valid_package_name(p) for p in packages):
            raise LivreError("invalid_package", "Nome de pacote inválido.", rejected=True)
        stored = self._state.load()
        disabled = [p for p in stored.get("disabled", []) if is_valid_package_name(p)]
        if disable:
            live = await self._live_protected()
            blocked = [p for p in disable if is_protected_for_disable(p, live)]
            if blocked:
                raise LivreError(
                    "protected_package",
                    "Um dos apps é peça do sistema e não pode ser desativado.",
                    rejected=True,
                )
        for package in disable:
            if package not in disabled:
                disabled.append(package)
                stored["disabled"] = disabled
                self._state.save(stored)  # antes: se cair no meio, a volta ainda reativa
            result = await self._adb.shell(f"pm disable-user --user 0 {package}")
            if not result.ok or "disabled" not in result.text:
                disabled.remove(package)
                stored["disabled"] = disabled
                self._state.save(stored)
                raise LivreError("disable_failed", "A TV não deixou desativar o app.")
        for package in enable:
            result = await self._adb.shell(f"pm enable --user 0 {package}")
            if not result.ok:
                raise LivreError("enable_failed", "A TV não deixou reativar o app.")
            if package in disabled:
                disabled.remove(package)
                stored["disabled"] = disabled
                self._state.save(stored)

    async def _sleep(self, minutes: object = None, *, skip_install: bool = False) -> None:
        if minutes is not None and (
            not isinstance(minutes, int)
            or isinstance(minutes, bool)
            or not 0 <= minutes <= MAX_SLEEP_MINUTES
        ):
            raise LivreError("invalid_minutes", "O tempo do Modo Dormir é inválido.", rejected=True)
        if not await self._is_installed():
            if skip_install:
                raise LivreError(
                    "launcher_required", "O dono precisa preparar a TV.", rejected=True
                )
            # Para o dono, sem o launcher (PC reinstalado, TV restaurada) o próprio
            # pedido o instala, do mesmo jeito que "Instalar" (APK assinado, a tela inicial de
            # fábrica continua a padrão), e então abre a tela preta.
            await self._install_for_sleep()
        # O tempo vai no pedido: o Modo Dormir o usa sem depender da configuração aplicada. Um
        # launcher que não o conhece ignora o extra e usa a configuração, como sempre.
        extra = f" --ei {SLEEP_MINUTES_EXTRA} {minutes}" if minutes is not None else ""
        result = await self._adb.shell(f"am start -n {SLEEP_COMPONENT}{extra}")
        if not result.ok or "Error" in result.text:
            message = "A TV não abriu o Modo Dormir."
            if self._notice is not None:
                message = f"{message} {self._notice}"
            raise LivreError("sleep_failed", message)
        if isinstance(self._remote_guard, SleepScreenObserver):
            if minutes is None or await self._ignores_sleep_minutes():
                minutes = self._state.load().get("sleepMinutes")
            self._remote_guard.sleep_screen_opened(
                PACKAGE,
                minutes if isinstance(minutes, int) and 0 <= minutes <= MAX_SLEEP_MINUTES else None,
            )

    async def _ignores_sleep_minutes(self) -> bool:
        """O launcher de nível 1 não lê o prazo do pedido: vale o da configuração dele.

        Sem resposta do ADB não se conclui nada, e a tela já aberta não vira falha por isso."""
        try:
            level = await self._launcher_level()
        except AdbError, OSError:
            return False
        return level is not None and level <= OLD_LAUNCHER_LEVEL

    # --- auditoria ----------------------------------------------------------------------------

    def audit(self, action: str, code: str, detail: str = "") -> None:
        """Um registro curto por ação (guardado no mesmo arquivo de estado e no log do agente)."""
        _log.info("tv.livre %s -> %s %s", action, code, detail)
        stored = self._state.load()
        entries = [e for e in stored.get("audit", []) if isinstance(e, dict)]
        entries.append(
            {
                "at": self._clock.now().isoformat(timespec="seconds"),
                "action": action,
                "result": code,
            }
        )
        stored["audit"] = entries[-AUDIT_LIMIT:]
        try:
            self._state.save(stored)
        except OSError:
            _log.warning("não consegui gravar a auditoria do TV Livre")


def tv_livre_handler(livre: TvLivre, transport: Transport, envelopes: EnvelopeFactory) -> Handler:
    """`tv.livre.v1`: executa a ação, manda o estado (antes do resultado) e responde."""

    async def handle(command: Command) -> CommandResult:
        request_id = command.body.get("requestId")
        action = str(command.body.get("action", ""))
        if not isinstance(request_id, str) or not request_id:
            return CommandResult(command.id, ResultStatus.REJECTED, "campo 'requestId' ausente")
        outcome = await _run(livre, command.body)
        deferred = livre.take_apply_deferred()
        failure = livre.notice_is_failure
        notice = livre.take_notice()
        if notice is not None and outcome.status is ResultStatus.OK:
            if failure:
                # `ok` não leva texto no contrato: o dono só lê o aviso num resultado com erro (o
                # estado da TV já foi enviado e o TV Livre foi instalado).
                outcome = CommandResult("", ResultStatus.FAILED, notice, TCL_PACKAGE_MISSING)
            elif livre.notice_supported:
                # Só a API que lista `tv.livre.notice.v1` aceita `notice` no resultado `ok`.
                outcome = CommandResult("", ResultStatus.OK, notice=notice)
        livre.audit(action, outcome.code or "ok", _detail(command.body))
        # A consulta à publicação corre junto com a leitura da TV: o pedido tem prazo curto na API e
        # não deve esperar uma depois da outra.
        lookup = (
            asyncio.create_task(livre.published_version()) if livre.published_supported else None
        )
        try:
            state = await livre.read_state()
            published = await lookup if lookup is not None and state.installed else None
            await transport.send(
                envelopes.tv_livre_state(
                    request_id,
                    command.id,
                    supported=state.supported,
                    sdk=state.sdk,
                    installed=state.installed,
                    version=state.version,
                    is_home=state.is_home,
                    factory_launcher=state.factory_launcher,
                    disabled_packages=state.disabled_packages,
                    apps=[(a.package, a.factory, a.disabled) for a in state.apps],
                    # Campos novos só vão à API que os entende (o esquema do estado é fechado).
                    launcher_level=state.launcher_level if livre.extended else None,
                    apply_deferred=True if deferred and livre.extended else None,
                    published_version=published,
                )
            )
        except AdbError:
            _log.info("TV Livre: sem estado para enviar (a TV não respondeu)")
        except TransportError:
            return CommandResult(
                command.id, ResultStatus.FAILED, "não consegui enviar o estado à API", SEND_FAILED
            )
        finally:
            if lookup is not None:
                # Sem o app ou sem estado ninguém a esperou: não fica tarefa solta.
                lookup.cancel()
                await asyncio.wait([lookup])
        return CommandResult(
            command.id, outcome.status, outcome.detail, outcome.code, outcome.notice
        )

    return handle


def _detail(body: dict[str, Any]) -> str:
    count = len(body.get("disable") or []) + len(body.get("enable") or [])
    return f"({count} apps)" if count else ""


async def _run(livre: TvLivre, body: dict[str, Any]) -> CommandResult:
    ok = CommandResult("", ResultStatus.OK)
    try:
        await livre.run(body)
    except LivreError as exc:
        status = ResultStatus.REJECTED if exc.rejected else ResultStatus.FAILED
        return CommandResult("", status, exc.message, exc.code)
    except LauncherApkError as exc:
        return CommandResult("", ResultStatus.FAILED, exc.message, exc.code)
    except AdbError as exc:
        return CommandResult("", ResultStatus.FAILED, exc.message, exc.code)
    except Exception:
        _log.exception("falha inesperada no TV Livre")
        return CommandResult(
            "", ResultStatus.FAILED, "O TV Livre falhou por um erro inesperado.", "livre_failed"
        )
    return ok


def tv_livre_photo_handler(photos: PhotoStaging) -> Handler:
    """`tv.livre.photo.v1`: recebe um pedaço da foto do fundo (rápido, no laço de mensagens)."""

    async def handle(command: Command) -> CommandResult:
        body = command.body
        try:
            await photos.add(
                str(body["photoId"]),
                int(body["index"]),
                int(body["total"]),
                str(body["sha256"]),
                str(body["data"]),
            )
        except LivreError as exc:
            return CommandResult(command.id, ResultStatus.REJECTED, exc.message, exc.code)
        return CommandResult(command.id, ResultStatus.OK)

    return handle
