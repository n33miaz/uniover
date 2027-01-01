"""Desativar e reativar apps da TV pelo TV Livre, sem tocar nas peças do sistema."""

from uniover_agent.core.tv.livre_config import is_valid_package_name
from uniover_agent.core.tv.livre_protection import is_protected_for_disable
from uniover_agent.core.tv.livre_shell import (
    _OWNER_OF_COMPONENT,
    _QUERY_HOME,
    PACKAGE,
    _components,
    _package_of,
)
from uniover_agent.core.tv.livre_state_file import LivreStateFile
from uniover_agent.core.tv.livre_types import LivreError
from uniover_agent.ports.tv_livre import TvLivreAdb


async def _read(adb: TvLivreAdb, command: str) -> str:
    result = await adb.shell(command)
    if not result.ok:
        raise LivreError(
            "livre_failed", "A TV não disse quais apps está usando. Nada foi desativado."
        )
    return result.text


async def _live_protected(adb: TvLivreAdb, state: LivreStateFile) -> frozenset[str]:
    """Pacotes que a TV usa agora e que nunca se desativam (lidos; falha de leitura recusa)."""
    protected = {PACKAGE}
    stored = state.load()
    if isinstance(stored.get("factory"), str):
        protected.add(_package_of(stored["factory"]))
    protected.update(_package_of(c) for c in _components(await _read(adb, _QUERY_HOME)))
    ime = (await _read(adb, "settings get secure default_input_method")).strip()
    accessibility = (await _read(adb, "settings get secure enabled_accessibility_services")).strip()
    protected.update(_OWNER_OF_COMPONENT.findall(f"{ime}\n{accessibility}"))
    return frozenset(protected)


async def set_apps(
    adb: TvLivreAdb, state: LivreStateFile, disable: list[str], enable: list[str]
) -> None:
    packages = [*disable, *enable]
    if not all(is_valid_package_name(p) for p in packages):
        raise LivreError("invalid_package", "Nome de pacote inválido.", rejected=True)
    stored = state.load()
    disabled = [p for p in stored.get("disabled", []) if is_valid_package_name(p)]
    if disable:
        live = await _live_protected(adb, state)
        blocked = [p for p in disable if is_protected_for_disable(p, live)]
        if blocked:
            raise LivreError(
                "protected_package",
                "Um dos apps é peça do sistema e não pode ser desativado.",
                rejected=True,
            )
    for package in disable:
        added = package not in disabled
        if added:
            disabled.append(package)
            stored["disabled"] = disabled
            state.save(stored)  # antes: se cair no meio, a volta ainda reativa
        result = await adb.shell(f"pm disable-user --user 0 {package}")
        if not result.ok or "disabled" not in result.text:
            if added:  # o que já estava desativado segue na lista, para a volta reativar
                disabled.remove(package)
                stored["disabled"] = disabled
                state.save(stored)
            raise LivreError("disable_failed", "A TV não deixou desativar o app.")
    for package in enable:
        result = await adb.shell(f"pm enable --user 0 {package}")
        if not result.ok:
            raise LivreError("enable_failed", "A TV não deixou reativar o app.")
        if package in disabled:
            disabled.remove(package)
            stored["disabled"] = disabled
            state.save(stored)
