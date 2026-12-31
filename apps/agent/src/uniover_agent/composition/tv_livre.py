"""Montagem do TV Livre na sessão da Android TV."""

from uniover_agent.adapters.installation import installation_base
from uniover_agent.adapters.tv_adb import AdbTv
from uniover_agent.adapters.tv_livre_apk import ReleaseApkSource
from uniover_agent.adapters.tv_livre_signer import ApkSignerVerifier
from uniover_agent.adapters.tv_state_files import livre_state_path
from uniover_agent.composition.tv_setup import TvSetup
from uniover_agent.config import Settings, tv_cert_dir
from uniover_agent.core import user_initiated
from uniover_agent.core.tv.livre import CAPABILITY as LIVRE_CAPABILITY
from uniover_agent.core.tv.livre import EXTENDED_CAPABILITY as LIVRE_EXTENDED_CAPABILITY
from uniover_agent.core.tv.livre import NOTICE_CAPABILITY as LIVRE_NOTICE_CAPABILITY
from uniover_agent.core.tv.livre import (
    PUBLISHED_VERSION_FEATURE as LIVRE_PUBLISHED_VERSION_FEATURE,
)
from uniover_agent.core.tv.livre import (
    SLEEP_NO_INSTALL_CAPABILITY,
    LivreStateFile,
    PhotoStaging,
    TvLivre,
    tv_livre_handler,
    tv_livre_photo_handler,
)
from uniover_agent.ports import Clock


def compose_livre(setup: TvSetup, settings: Settings, adb: AdbTv, host: str, clock: Clock) -> None:
    """Liga o TV Livre: só reage a comandos do dono, um passo por vez e sempre reversível.

    A instalação leva vários segundos (baixa o APK e copia para a TV): roda fora do laço de
    mensagens, como a limpeza. O pedaço de foto é rápido e fica no laço.
    """
    if not settings.tv_livre:
        return
    base = installation_base()
    photos = PhotoStaging(clock)
    livre = TvLivre(
        adb,
        ReleaseApkSource(
            settings.tv_livre_apk_url,
            base / "tv-livre-apk",
            # O hash não autentica o APK: a assinatura v2/v3, conferida localmente, sim.
            verifier=ApkSignerVerifier(),
        ),
        LivreStateFile(
            lambda: livre_state_path(base, tv_cert_dir(settings.tv_name), host, setup.known.macs),
            tv_mac=lambda: next(iter(setup.known.macs), None),
        ),
        photos,
        clock,
        remote_guard=setup.manager,
        extended=lambda: setup.api_supports(LIVRE_EXTENDED_CAPABILITY),
        notice=lambda: setup.api_supports(LIVRE_NOTICE_CAPABILITY),
        published=lambda: setup.api_supports(LIVRE_PUBLISHED_VERSION_FEATURE),
    )
    # Ler o estado ao abrir a tela não é pedido de permissão; as ações do TV Livre (instalar,
    # aplicar) são ações da pessoa e podem abrir o aviso do ADB.
    setup.handlers["tv.livre.v1"] = user_initiated(
        tv_livre_handler(livre, setup.transport, setup.envelopes),
        when=lambda command: command.body.get("action") != "status",
    )
    setup.handlers["tv.livre.photo.v1"] = tv_livre_photo_handler(photos)
    setup.background_commands.add("tv.livre.v1")

    def declare() -> None:
        # Sem ADB utilizável não há módulo; o gancho cobre o ADB autorizado só depois da partida.
        if LIVRE_CAPABILITY not in setup.capabilities:
            setup.capabilities.append(LIVRE_CAPABILITY)
            # Só chega ao `hello` depois de a API listá-la (ver `API_LISTED_CAPABILITIES`).
            setup.capabilities.append(LIVRE_EXTENDED_CAPABILITY)
            setup.capabilities.append(SLEEP_NO_INSTALL_CAPABILITY)
            setup.capabilities.append(LIVRE_NOTICE_CAPABILITY)

    async def declare_when_usable() -> None:
        # Depois da declaração do ADB (passo anterior).
        if "tv.adb" in setup.capabilities:
            declare()

    setup.prepare.append(declare_when_usable)
    setup.adb_declared.append(declare)
