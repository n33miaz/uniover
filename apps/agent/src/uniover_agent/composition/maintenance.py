"""Manutenção do agente: `diagnose` e `self-update`."""

import logging
import os
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from uniover_agent.adapters.installation import installation_base, migrate_layout
from uniover_agent.adapters.maintenance_signals import RuntimeFlagSignals
from uniover_agent.adapters.self_update import (
    DISK_RESUME_BYTES,
    TV_IDLE_SECONDS,
    TV_MAX_DEFER_SECONDS,
    apply_prepared,
    self_update,
)
from uniover_agent.adapters.system_clock import SystemClock
from uniover_agent.adapters.update_basics import DEFAULT_CHANNEL, UpdateResult
from uniover_agent.adapters.update_lock import update_lock
from uniover_agent.adapters.update_status import (
    default_status_path,
    record_failure,
    record_result,
    record_updating,
)
from uniover_agent.care_setup import (
    DiagnosticsKit,
    build_checks,
    build_diagnostics,
    describe_problems,
    is_supervised,
)
from uniover_agent.composition.connection import log_file_path
from uniover_agent.composition.system import EXIT_FAILURE, EXIT_OK
from uniover_agent.config import Settings, agent_source_dir
from uniover_agent.core.self_care import SelfCare

_log = logging.getLogger("uniover_agent")
# Quanto um `self-update` espera a trava de atualização (a passagem a segura até 60 s).
UPDATE_LOCK_WAIT_SECONDS = 5.0


async def diagnose(settings: Settings, *, repair: bool) -> int:
    """`diagnose`: roda o auto-diagnóstico uma vez, em palavras simples, e diz o que viu.

    Não abre conexão com a API nem mexe na TV. Sai com 1 se alguma verificação achou um problema de
    verdade (um aviso, como a TV desligada, não conta).
    """
    clock = SystemClock()
    kit = build_diagnostics(clock)
    checks = build_checks(settings, api_url=settings.api_url, watch=None, health=None)
    care = SelfCare(checks, kit.recorder, clock)
    outcomes = await care.run_once(repair=repair)
    lines = [(o.name, o.result.ok or o.repaired, o.result.detail) for o in outcomes]
    for line in describe_problems(lines):
        print(line)
    for outcome in outcomes:
        if outcome.repaired:
            print(f"Reparado: {outcome.name}.")
    print(f"Detalhes no registro: {log_file_path(settings)}")
    failed = [o for o in outcomes if not o.result.ok and o.result.severity == "error"]
    return EXIT_FAILURE if failed else EXIT_OK


def update_agent(
    *,
    sync: bool,
    settings: Settings | None = None,
    kit: DiagnosticsKit | None = None,
    apply: bool = False,
) -> int:
    """Prepara a versão nova do canal (ou, com `apply`, troca para a já preparada); se falhar, o
    atual continua valendo. Preparar não derruba nada: a versão fica em `app.staging` com o
    ambiente dela e quem troca é o supervisor (passagem sem queda) ou `apply` (reserva)."""
    migrate_layout(windows_setup=False)  # the `run` does it, once connected
    # Preparar, aplicar e a passagem do supervisor usam a mesma trava: um `self-update` que
    # chega no meio de uma passagem espera um pouco e desiste sem apagar nem podar nada.
    with update_lock(installation_base(), wait_seconds=UPDATE_LOCK_WAIT_SECONDS) as held:
        if not held:
            _log.info("outra atualização está em andamento; esta fica para a próxima checagem")
            print("Outra atualização está em andamento; tento de novo na próxima checagem.")
            return EXIT_OK
        return _update_locked(sync=sync, settings=settings, kit=kit, apply=apply)


def _update_locked(
    *, sync: bool, settings: Settings | None, kit: DiagnosticsKit | None, apply: bool
) -> int:
    status_file = default_status_path()
    channel = settings.update_channel if settings is not None else DEFAULT_CHANNEL
    _safely(record_updating, status_file, datetime.now(UTC))
    try:
        # Um pedido explícito do dono (`update-now`), que o supervisor passa por esta variável, vale
        # mais que o adiamento de uma versão devolvida por culpa do PC.
        forced = os.environ.get("UNIOVER_UPDATE_FORCE") == "1"
        limits = _update_limits(settings)
        if apply:
            result = apply_prepared(
                agent_source_dir(),
                ignore_deferral=forced,
                **{
                    name: value
                    for name, value in limits.items()
                    if name in {"tv_idle_seconds", "tv_max_defer_seconds"}
                },
            )
        else:
            result = self_update(
                agent_source_dir(),
                sync=sync,
                channel=channel,
                ignore_deferral=forced,
                staged=True,
                **limits,
            )
    except Exception as exc:
        # Não devia acontecer (a atualização devolve o motivo); se ocorrer, o estado diz que falhou.
        _log.exception("a auto-atualização falhou de forma inesperada")
        _safely(
            record_failure,
            status_file,
            f"erro inesperado na atualização ({type(exc).__name__})",
            datetime.now(UTC),
        )
        if kit is not None:
            # Toda falha de atualização chega ao dono (Sistema e alerta), mesmo a imprevista.
            kit.recorder.record(
                "update.failed",
                "error",
                "erro inesperado na atualização",
                component="update",
                error=exc,
            )
        print("A atualização falhou; o agente atual continua valendo.")
        return EXIT_OK
    _safely(record_result, status_file, result, datetime.now(UTC))
    if kit is not None:
        _note_update_outcome(kit, result)
    print(result.message)
    if apply and result.updated and not is_supervised():
        _ask_for_the_restart()
    return EXIT_OK


def _ask_for_the_restart() -> None:
    """After an `--apply` by hand the old process would serve until someone restarted it.

    The supervisor restarts the agent by itself after the `--apply` it runs."""
    try:
        RuntimeFlagSignals().request_restart()
    except OSError as exc:
        _log.warning("não consegui pedir o reinício (%s)", type(exc).__name__)
        print("O agente antigo ainda está rodando; reinicie com `uniover-agent restart`.")
        return
    print("O agente reinicia na versão nova em alguns segundos.")


def _update_limits(settings: Settings | None) -> dict[str, Any]:
    """Os limites da atualização que a configuração mudou; o que está no padrão não é repassado
    (valem os padrões do próprio `self_update`)."""
    if settings is None:
        return {}
    wanted: dict[str, Any] = {
        "resume_free_bytes": settings.disk_warn_mb * 1024 * 1024,
        "tv_idle_seconds": float(settings.update_tv_idle_seconds),
        "tv_max_defer_seconds": float(settings.update_max_defer_seconds),
    }
    defaults: dict[str, Any] = {
        "resume_free_bytes": DISK_RESUME_BYTES,
        "tv_idle_seconds": TV_IDLE_SECONDS,
        "tv_max_defer_seconds": TV_MAX_DEFER_SECONDS,
    }
    return {name: value for name, value in wanted.items() if value != defaults[name]}


def _note_update_outcome(kit: DiagnosticsKit, result: UpdateResult) -> None:
    """O que a atualização concluiu vira ocorrência (a recusa de um pacote é a que mais importa)."""
    if result.rejected:
        kit.recorder.record("update.rejected", "error", result.message, component="update")
    elif result.outcome == "failed":
        kit.recorder.record("update.failed", "error", result.message, component="update")
    elif result.outcome == "updated":
        kit.recorder.record("update.installed", "info", "versão nova instalada", component="update")


def _safely(action: Callable[..., None], *arguments: Any) -> None:
    """O estado da atualização é só informativo: nada nele pode atrapalhar o agente."""
    try:
        action(*arguments)
    except Exception:
        _log.exception("não consegui registrar o estado da atualização")
