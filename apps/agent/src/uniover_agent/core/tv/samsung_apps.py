"""Lista e abertura de apps Samsung pelo mesmo canal do controle remoto."""

import base64
import logging
import re
from collections.abc import Awaitable, Collection
from typing import Any, Protocol

from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.tv.apps import AppEntry, AppsMemory
from uniover_agent.core.tv.icons import icon_messages, validate_icon
from uniover_agent.core.tv.session import TV_NOT_PAIRED, TV_UNREACHABLE, TvSessionError
from uniover_agent.ports import AppIcon, Transport, TvChannelError, TvNotPaired, TvSendUncertain

_log = logging.getLogger(__name__)
SAMSUNG_APP_PREFIX = "samsung.app.id"


class SamsungAppsDriver(Protocol):
    async def app_list(self) -> list[dict[str, Any]] | None: ...

    async def run_app(self, app_id: str) -> None: ...


class Wakeable(Protocol):
    async def wake(self) -> None: ...


_PACKAGE_PATTERN = re.compile(r"^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$")


class SamsungTvApps:
    """Adapta a lista Tizen (ou do Roku) ao contrato de apps, guardando o `appId` original."""

    def __init__(  # noqa: PLR0913 - o prefixo e o nome do aparelho são opcionais, com padrão
        self,
        tv: Wakeable,
        driver: SamsungAppsDriver,
        transport: Transport,
        envelopes: EnvelopeFactory,
        *,
        prefix: str = SAMSUNG_APP_PREFIX,
        always_prefix: bool = False,
        vendor: str = "a TV Samsung",
        drawn_app_ids: Collection[str] = (),
        memory: AppsMemory | None = None,
    ) -> None:
        # Apps que o produto já sabe desenhar: contam como "com ícone" mesmo sem a imagem da TV.
        self._drawn = frozenset(drawn_app_ids)
        self._tv = tv
        self._prefix = prefix
        self._always_prefix = always_prefix
        self._vendor = vendor
        self._driver = driver
        self._transport = transport
        self._envelopes = envelopes
        self._memory = memory or AppsMemory()

    @property
    def cache(self) -> list[AppEntry] | None:
        return self._memory.listed

    @property
    def last_opened_app_id(self) -> str | None:
        """O `appId` Tizen do último app que o UniOver abriu (a manutenção nunca o fecha)."""
        return self._memory.last_opened_id

    async def refresh(self) -> list[AppEntry]:
        await self._tv.wake()
        listed = await _driven(self._driver.app_list())
        if listed is None:
            raise TvSessionError("unsupported", f"{self._vendor} não informa a lista de apps")
        self._memory.ids.clear()
        self._memory.icons.clear()
        entries: list[AppEntry] = []
        for item in listed:
            app_id = item.get("appId") or item.get("app_id")
            if not isinstance(app_id, str) or not app_id:
                continue
            # O contrato chama esse campo de pacote e exige segmentos que começam por letra; o
            # id Tizen pode ser só numérico, então o alias fica válido sem perder o id original.
            alias = app_alias(app_id, self._prefix, always=self._always_prefix)
            self._memory.ids[alias] = app_id
            icon = _icon(item.get("imageBase64"))
            if icon is not None:
                self._memory.icons[alias] = icon
            label = item.get("name") or item.get("app_name") or app_id
            entries.append(AppEntry(alias, str(label)[:100]))
        # Quem não tem ícone fica sempre no fim; no resto vale a ordem da TV.
        entries.sort(key=lambda app: not self._has_icon(app.package))
        self._memory.listed = entries
        return entries

    def _has_icon(self, alias: str) -> bool:
        return alias in self._memory.icons or self._memory.ids[alias] in self._drawn

    async def publish(self, apps: list[AppEntry], correlation_id: str | None = None) -> None:
        # Com imagens vale o contrato v2, o mesmo da Android TV, em quantas mensagens o limite da
        # API exigir. Sem nenhuma continuamos no v1: a web conhece os ícones locais dos apps Tizen
        # comuns.
        icons = self._memory.icons
        known = [(app.package, icons[app.package]) for app in apps if app.package in icons]
        sent = False
        for message, _ in icon_messages(self._envelopes, apps, known, correlation_id):
            await self._transport.send(message)
            sent = True
        if sent:
            return
        await self._transport.send(
            self._envelopes.tv_apps([(app.package, app.label) for app in apps], correlation_id)
        )

    async def launch_package(self, package: str) -> None:
        # O app pode ter sido salvo antes da última lista: se vier um `appId` direto, a TV ainda
        # recebe esse valor; se vier o alias atual, recuperamos o identificador Tizen exato.
        await self._tv.wake()
        app_id = self._memory.ids.get(package)
        if app_id is None and package.startswith(self._prefix):
            app_id = await self._resolve(package)
        app_id = app_id or package
        await _driven(self._driver.run_app(app_id))
        self._memory.last_opened_id = app_id

    async def _resolve(self, alias: str) -> str:
        """Um atalho salvo antes de o agente reiniciar: relê a lista; sem ela, tira o prefixo."""
        try:
            await self.refresh()
        except TvSessionError as exc:
            _log.info("sem a lista de apps para abrir %s (%s)", alias, exc.code)
        return self._memory.ids.get(alias) or alias.removeprefix(self._prefix)


async def _driven[T](action: Awaitable[T]) -> T:
    """Falha do canal vira o erro estruturado que os comandos e as novas tentativas esperam."""
    try:
        return await action
    except TvNotPaired as exc:
        raise TvSessionError(TV_NOT_PAIRED, str(exc)) from None
    except TvChannelError as exc:
        sent = isinstance(exc, TvSendUncertain)
        raise TvSessionError(TV_UNREACHABLE, str(exc), may_have_sent=sent) from None


def app_alias(app_id: str, prefix: str = SAMSUNG_APP_PREFIX, *, always: bool = False) -> str:
    """Alias válido no contrato para um `appId` (Tizen, Roku) que pode conter só dígitos.

    `always`: prefixa também ids com pontos (canais do Roku como `tvinput.hdmi1`), para a API não
    os tomar por pacotes Android.
    """
    if _PACKAGE_PATTERN.fullmatch(app_id):
        return prefix + app_id if always else app_id
    normalized = "".join(char if char.isalnum() or char == "_" else "_" for char in app_id)
    return f"{prefix}{normalized or 'unknown'}"


def _icon(encoded: object) -> AppIcon | None:
    """Decodifica somente um PNG/WebP que caiba no contrato público."""
    if not isinstance(encoded, str):
        return None
    try:
        return validate_icon(base64.b64decode(encoded, validate=True))
    except ValueError:
        return None
