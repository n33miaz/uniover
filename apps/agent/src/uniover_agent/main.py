"""Ponto de entrada e orquestração de alto nível da linha de comando do agente."""

import asyncio
import contextlib
import logging
import os
import sys
import tomllib
from collections.abc import Sequence
from typing import TYPE_CHECKING, Any, Final

from pydantic import ValidationError

from uniover_agent import start_steps
from uniover_agent.adapters.installation import (
    installation_base,
    legacy_wrapper_start,
    migrate_layout,
)
from uniover_agent.adapters.known_tvs import restart_slot
from uniover_agent.adapters.single_instance import (
    ALREADY_RUNNING_MESSAGE,
    EXIT_ALREADY_RUNNING,
    acquire,
)
from uniover_agent.adapters.startup_trace import (
    describe_exception,
    log_once,
    record_startup_failure,
    session_started,
)
from uniover_agent.adapters.system_clock import SystemClock
from uniover_agent.cli import _parser
from uniover_agent.composition import system
from uniover_agent.config import ConfigError, Settings, config_path
from uniover_agent.config_checks import ICE_SERVERS_REFUSED
from uniover_agent.ports import SecretStore

if TYPE_CHECKING:
    from uniover_agent.adapters.tv_discovery import TvKindName
    from uniover_agent.care_setup import DiagnosticsKit
    from uniover_agent.core.tv.locator import TvIdentity

# Cada comando importa só o que usa: a bandeja (`tray`) é um processo à parte que fica aberto o
# dia todo e não carrega a conexão, a TV, o cofre nem a atualização. O auto-diagnóstico da versão
# nova (`selfcheck`) importa todos estes, para uma candidata quebrada não passar por ele.
LAZY_MODULES: Final = (
    "uniover_agent.adapters.secret_store_keyring",
    "uniover_agent.adapters.tv_locate",
    "uniover_agent.adapters.tv_pairing",
    "uniover_agent.adapters.windows_scheduling",
    "uniover_agent.care_setup",
    "uniover_agent.composition.connection",
    "uniover_agent.composition.maintenance",
    "uniover_agent.composition.pairing",
    "uniover_agent.composition.pc",
    "uniover_agent.composition.prelogon",
    "uniover_agent.composition.presence",
    "uniover_agent.composition.secure_desktop",
    "uniover_agent.composition.secure_desktop_prelogon",
    "uniover_agent.composition.tv",
)
# As bibliotecas que o `run` só carrega no uso (foto da TV Livre, QR do pareamento, procura por
# mDNS): o auto-diagnóstico também as importa, pelo mesmo motivo.
LAZY_LIBRARIES: Final = ("PIL.Image", "segno", "zeroconf.asyncio")
# O serviço do acesso antes do logon (ADR 0046): só o Windows o inicia.
PRELOGON_COMMAND: Final = "prelogon-service"
# The `run` and what the supervisor opens beside it.
RUN_COMPANIONS: Final = frozenset({"run", "tray", "self-update"})
_KEYRING_STORE: Final = "uniover_agent.adapters.secret_store_keyring"
# Nível de registro da bandeja quando a configuração foi recusada: o mesmo padrão de `log_level`,
# porque o arquivo que daria o nível é justamente o que não passou na validação.
_TRAY_LOG_LEVEL: Final = "INFO"


async def identify_tv(kind: TvKindName, host: str) -> TvIdentity | None:
    """`tv_locate.identify_tv`, carregado só quando o `tv-pair` precisa."""
    from uniover_agent.adapters.tv_locate import identify_tv as identify  # noqa: PLC0415

    return await identify(kind, host)


def _expected_errors() -> tuple[type[Exception], ...]:
    """Os erros que viram uma frase (configuração e cofre), e não um rastro.

    O cofre só é importado quando um comando o abre (ele carrega o keyring): se o módulo dele não
    está carregado, nenhum `SecretStoreError` pode ter sido levantado."""
    store = sys.modules.get(_KEYRING_STORE)
    return (ConfigError,) if store is None else (ConfigError, store.SecretStoreError)


class InvalidSettingsError(ConfigError):
    """A configuração recusada pelo pydantic; `fields` são os nomes dos campos (nunca valores)."""

    def __init__(self, message: str, fields: Sequence[str]) -> None:
        super().__init__(message)
        self.fields = tuple(fields)


def _load_settings(overrides: dict[str, Any] | None = None) -> Settings:
    """`Settings()`, com a recusa do pydantic vista como erro de configuração.

    A mensagem do pydantic traz os valores recebidos, e eles podem ser segredos: só os nomes dos
    campos seguem adiante.
    """
    try:
        settings = Settings(**(overrides or {}))
    except ValidationError as exc:
        fields = ", ".join(sorted({".".join(str(part) for part in e["loc"]) for e in exc.errors()}))
        raise InvalidSettingsError(
            f"configuração inválida ({fields})", fields.split(", ")
        ) from None
    except tomllib.TOMLDecodeError, UnicodeDecodeError:
        # O erro de sintaxe cita trecho do arquivo, que pode ter segredo: nada dele segue adiante.
        raise ConfigError("agent.toml ilegível (sintaxe ou codificação inválida)") from None
    if settings.pc_direct_ice_servers:
        raise InvalidSettingsError(ICE_SERVERS_REFUSED, ["pc_direct_ice_servers"])
    return settings


def _run_tray() -> int:
    """A bandeja, importada só aqui: pystray e Pillow são opcionais para o processo principal.

    Sem bandeja, a TV segue funcionando e o supervisor tenta o ícone de novo depois.
    """
    from uniover_agent.adapters.tray import run_tray  # noqa: PLC0415 - dependência opcional

    return run_tray()


def _other_instance_owns() -> bool:
    """Pega a trava do agente desta instalação; `True` (e avisa, sem repetir) se já é de outro."""
    if acquire():
        return False
    print(f"Erro: {ALREADY_RUNNING_MESSAGE}", file=sys.stderr)
    log_once("ja_rodando", ALREADY_RUNNING_MESSAGE)
    return True


def _hurry_start() -> None:
    """Na entrada do Windows, carrega em classe alta; `_keep_responsive` a desfaz ao servir."""
    with contextlib.suppress(Exception):
        from uniover_agent.adapters import windows_scheduling  # noqa: PLC0415

        if os.environ.pop(windows_scheduling.START_BOOST_VARIABLE, "") == "1":
            start_steps.note_sign_in()
            windows_scheduling.set_start_priority(high=True)


def _keep_responsive() -> None:
    """A tarefa agendada dá ao agente e a quem o vigia CPU, memória e E/S baixas: devolve ao
    normal. Uma falha aqui (ctypes, Windows antigo) nunca impede a partida."""
    try:
        from uniover_agent.adapters import windows_scheduling  # noqa: PLC0415

        windows_scheduling.set_start_priority(high=False)
        windows_scheduling.keep_agent_responsive()
    except Exception:
        logging.getLogger("uniover_agent").warning(
            "não consegui devolver a prioridade do agente ao normal; sigo assim", exc_info=True
        )


def main(  # noqa: PLR0911, PLR0912, PLR0915 - um retorno e uma importação por comando
    argv: Sequence[str] | None = None, *, secrets: SecretStore | None = None
) -> int:
    start_steps.note("main")
    words = list(sys.argv[1:] if argv is None else argv)
    if words[:1] == [PRELOGON_COMMAND]:
        # A peça de rede da tela de entrada roda como LocalService: nada da pasta do usuário.
        from uniover_agent.composition import prelogon  # noqa: PLC0415

        return prelogon.main(words[1:])
    parser = _parser()
    args = parser.parse_args(words)
    if getattr(args, "extra_range", None) and args.action != "prelogon-on":
        parser.error("--extra-range só vale com prelogon-on")
    command = args.command or "run"
    if command == "run":
        _hurry_start()
    if command == "presence-service":
        # O serviço roda como LocalService: nada da pasta do usuário (migração, configuração,
        # cofre).
        from uniover_agent.composition import presence  # noqa: PLC0415

        return presence.run_service(console=args.console, data_dir=args.data_dir)
    if command in {"desktop-service", "desktop-helper", "secure-desktop"}:
        # O serviço e o ajudante rodam como SYSTEM (nada da pasta do usuário); instalar, tirar e
        # consultar não dependem da configuração do agente.
        from uniover_agent.composition import secure_desktop  # noqa: PLC0415

        if command == "desktop-service":
            return secure_desktop.run_service(console=args.console)
        if command == "desktop-helper":
            return secure_desktop.run_helper(args.session, args.user_sid)
        if args.action == "install":
            return asyncio.run(secure_desktop.install())
        if args.action == "uninstall":
            return asyncio.run(secure_desktop.uninstall())
        if args.action in {"lock-on", "lock-off"}:
            return asyncio.run(secure_desktop.lock("on" if args.action == "lock-on" else "off"))
        if args.action in {"prelogon-on", "prelogon-off"}:
            from uniover_agent.composition import secure_desktop_prelogon  # noqa: PLC0415

            switch = secure_desktop_prelogon.switch
            return asyncio.run(switch(args.action == "prelogon-on", args.extra_range))
        return secure_desktop.status()
    if command == "presence" and args.action == "status":
        # Só pergunta ao Gerenciador de Serviços: não depende da pasta do usuário nem da
        # configuração do agente (uma configuração recusada não esconde o estado do serviço).
        from uniover_agent.composition import presence  # noqa: PLC0415

        return presence.status()
    try:
        # Antes de qualquer acesso a arquivo do agente (a fila de diagnóstico é de um dono só): dois
        # agentes com a mesma identidade se derrubam no servidor.
        # O wrapper antigo que só entrega a instalação ao lançador novo (e sai) não toma a trava:
        # quem sabe disso é a migração, que só a seguir avisa por `UNIOVER_LEGACY_TAKEOVER`. Nesse
        # caso a trava é decidida depois dela; em todos os outros, antes.
        legacy = command == "run" and legacy_wrapper_start()
        # A execução de uma passagem sem queda convive com a anterior até ela sair: a trava é
        # tomada depois (`composition.connection`), quando a anterior a largar.
        handover = bool(getattr(args, "handover", False))
        if command == "run" and not legacy and not handover and _other_instance_owns():
            return EXIT_ALREADY_RUNNING
        # Também roda quando um wrapper antigo inicia o código novo pela primeira vez.
        # The task and the power settings wait for the connection of the `run` (`connection`); the
        # commands that live beside it leave them to it, so two never register the task at once.
        migrate_layout(windows_setup=command not in RUN_COMPANIONS)
        if legacy and not os.environ.get("UNIOVER_LEGACY_TAKEOVER") and _other_instance_owns():
            return EXIT_ALREADY_RUNNING
        settings: Settings | None = None
        try:
            settings = _load_settings()
        except ConfigError as exc:
            if command == "tray":
                # A bandeja é o ícone que mostra o problema: uma configuração recusada não pode
                # apagá-la (o `tray._show` já usa o site padrão e o ícone de aviso). O nível sai
                # do padrão (o arquivo recusado não é lido); o destino do registro vem do ambiente.
                print(f"Aviso: {exc}", file=sys.stderr)
                system.configure_logging(
                    _TRAY_LOG_LEVEL,
                    system.log_file_for(command, os.environ.get("UNIOVER_LOG_FILE")),
                )
            elif command == "presence" and args.action == "uninstall":
                # Tirar o serviço de presença é um passo local: a configuração recusada só impede
                # tirar o token na API, que fica para depois.
                print(f"Aviso: {exc}", file=sys.stderr)
                from uniover_agent.composition import presence  # noqa: PLC0415

                return asyncio.run(presence.uninstall(None, None))
            else:
                raise
        if settings is None:
            # Fora do `except`: a bandeja vive por horas e não deve carregar o erro como contexto.
            return _run_tray()
        system.configure_logging(
            settings.log_level, system.log_file_for(command, settings.log_file)
        )
        kit: DiagnosticsKit | None = None
        if command in {"run", "self-update"} and settings.self_care:
            from uniover_agent.care_setup import attach_log_handler, build_diagnostics  # noqa: PLC0415

            # Daqui em diante, todo erro registrado vira também uma ocorrência de diagnóstico.
            kit = build_diagnostics(SystemClock())
            attach_log_handler(kit)

        def open_store() -> SecretStore:
            # O cofre só é aberto quando o comando precisa dele.
            if secrets is not None:
                return secrets
            from uniover_agent.adapters.secret_store_keyring import KeyringSecretStore  # noqa: PLC0415

            return KeyringSecretStore()

        if command == "pair":
            from uniover_agent.composition import pairing  # noqa: PLC0415

            return asyncio.run(
                pairing.pair(
                    settings,
                    open_store,
                    args.name,
                    if_needed=args.if_needed,
                    no_browser=args.no_browser,
                    installing=args.installing,
                    site=not args.no_site,
                )
            )
        if command == "restart":
            return system.request_restart()
        if command == "status":
            from uniover_agent.composition import pairing  # noqa: PLC0415

            return asyncio.run(pairing.status(settings, open_store))
        if command in {"tv-pair", "tv-find", "tv-volume"}:
            from uniover_agent.composition import tv  # noqa: PLC0415
        if command == "tv-pair":
            from uniover_agent.adapters.tv_pairing import ask_code_in_window  # noqa: PLC0415

            return asyncio.run(
                tv.tv_pair(
                    settings,
                    args.host,
                    args.name,
                    args.kind,
                    open_store(),
                    ask_code_in_window if args.installing else tv._ask_tv_code,
                    if_needed=args.if_needed,
                    identify=identify_tv,
                    code_on_phone=args.code_on_phone,
                )
            )
        if command == "tv-find":
            return asyncio.run(tv.tv_find(args.kind))
        if command == "tv-volume":
            return asyncio.run(tv.tv_volume(settings))
        if command in {"self-update", "diagnose"}:
            from uniover_agent.composition import maintenance  # noqa: PLC0415
        if command == "self-update":
            return maintenance.update_agent(
                sync=not args.no_sync, settings=settings, kit=kit, apply=args.apply
            )
        if command == "diagnose":
            return asyncio.run(maintenance.diagnose(settings, repair=args.repair))
        if command == "pc-control":
            from uniover_agent.composition import pc  # noqa: PLC0415

            return pc.pc_control(settings, args.state)
        if command == "pc-files":
            from uniover_agent.composition import pc  # noqa: PLC0415

            if args.state == "manager":
                return pc.pc_files_manager(settings, args.manager_state)
            return pc.pc_files(settings, args.state)
        if command == "pc-hotspot":
            from uniover_agent.composition import pc  # noqa: PLC0415

            return pc.pc_hotspot_status(settings)
        if command == "presence":
            from uniover_agent.composition import presence  # noqa: PLC0415

            if args.action == "install":
                return asyncio.run(presence.install(settings, open_store()))
            if args.action == "plan":
                return asyncio.run(presence.plan(settings, open_store()))
            return asyncio.run(presence.uninstall(settings, open_store))
        if command == "tray":
            return _run_tray()
        if os.environ.pop("UNIOVER_LEGACY_TAKEOVER", None):
            # O lançador novo já foi destacado; o wrapper legado fica sem o código antigo e não
            # deve abrir uma segunda conexão com a API.
            return system.EXIT_OK
        from uniover_agent.composition import connection, secure_desktop  # noqa: PLC0415

        start_steps.note("imports")
        with contextlib.suppress(Exception):
            start_steps.note_process()
        # Uma vez por processo (o laço abaixo recomeça quando a TV muda de endereço).
        _keep_responsive()
        relocate = True
        warned = False
        while True:
            with secure_desktop.lock_watch(installation_base() / "runtime"):
                code = asyncio.run(
                    connection.run(settings, open_store, kit, handover=handover, relocate=relocate)
                )
            # Um recomeço (a TV mudou de endereço) já é desta execução, dona da instalação.
            handover = False
            if code == system.EXIT_NOT_PAIRED:
                record_startup_failure("nao_pareado", "sem agent_id ou sem token no cofre")
            elif code == system.EXIT_CREDENTIAL_REJECTED and not session_started():
                # Depois de um `hello` (token revogado horas depois) não é falha de partida.
                record_startup_failure("credencial_recusada", "o servidor recusou a credencial")
            if code != system.EXIT_TV_MOVED:
                return code
            # A TV nova já está no arquivo: neste processo, ela vale sobre as variáveis.
            previous = (settings.tv_kind, settings.tv_host, settings.tv_name)
            settings = _load_settings(restart_slot(config_path()))
            # Sem mudança no arquivo, procurar de novo só repetiria o recomeço.
            relocate = (settings.tv_kind, settings.tv_host, settings.tv_name) != previous
            named = os.environ.get("UNIOVER_TV_HOST")
            if not warned and named and named != settings.tv_host:
                warned = True
                logging.getLogger("uniover_agent").warning(
                    "UNIOVER_TV_HOST aponta outro endereço; vale o do agent.toml até o agente sair"
                )
    except _expected_errors() as exc:
        print(f"Erro: {exc}", file=sys.stderr)
        if command == "run" and not session_started():
            reason = "configuracao" if isinstance(exc, ConfigError) else "cofre"
            record_startup_failure(reason, str(exc), keep=getattr(exc, "fields", ()))
        return system.EXIT_FAILURE
    except KeyboardInterrupt:
        print("Encerrado.")
        return system.EXIT_OK
    except Exception as exc:
        # O erro continua subindo (o Python o imprime e sai com 1); antes de subir, fica no disco:
        # o processo não tem janela e o que ele imprime se perde.
        if command == "run" and not session_started():
            record_startup_failure("excecao", describe_exception(exc))
        raise


if __name__ == "__main__":
    sys.exit(main())
