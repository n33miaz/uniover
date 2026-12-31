"""O comando `tv-pair`: pareia a TV escolhida pela linha de comando ou pelo instalador."""

import asyncio
import sys
from collections.abc import Awaitable, Callable

from uniover_agent.adapters.tv_discovery import TvKindName
from uniover_agent.adapters.tv_pairing import TvPairingError, is_paired, pair_tv
from uniover_agent.adapters.tv_roku import ROKU_BLOCKED_MESSAGE, fetch_roku_info, roku_blocked
from uniover_agent.composition.samsung_access import (
    resolve_samsung_client_name,
    reuse_samsung_permission,
    samsung_permission_key,
    samsung_token_usable,
)
from uniover_agent.composition.samsung_tokens import (
    SAMSUNG_FIRST_START_KEY,
    mark_samsung_permission,
    samsung_identity,
    select_samsung_token,
    set_aside_samsung_token,
)
from uniover_agent.composition.system import (
    EXIT_FAILURE,
    EXIT_OK,
    EXIT_TV_CODE_ON_PHONE,
    EXIT_TV_PERMISSION_ON_PHONE,
)
from uniover_agent.composition.tv_identity import remember_tv_identity
from uniover_agent.config import Settings, require_tv_host, tv_cert_dir
from uniover_agent.core import TvIdentity, TvKnown
from uniover_agent.core.tv.prompt_lease import PromptGuard
from uniover_agent.ports import SecretStore


async def _ask_tv_code() -> str:
    print("\nA TV deve estar mostrando um código de 6 caracteres na tela.")
    return await asyncio.to_thread(input, "Digite o código da TV: ")


async def tv_pair(  # noqa: PLR0911, PLR0913, PLR0917 - espelha a linha de comando e os testes
    settings: Settings,
    host: str | None,
    name: str | None,
    kind: str | None = None,
    secrets: SecretStore | None = None,
    ask_code: Callable[[], Awaitable[str]] = _ask_tv_code,
    *,
    if_needed: bool = False,
    identify: Callable[[TvKindName, str], Awaitable[TvIdentity | None]] | None = None,
    code_on_phone: bool = False,
) -> int:
    """Pareia a TV escolhida e guarda a credencial no lugar adequado ao driver.

    Com `if_needed`, uma TV que já tem credencial guardada não é pareada de novo (o instalador
    roda de novo para atualizar sem pedir outro aceite na TV). Com `code_on_phone`, uma Android
    TV sem pareamento nem é contatada: o código que ela mostra é digitado no app do celular,
    depois que o agente já está rodando, e não numa janela no PC.
    """
    tv_host = require_tv_host(host or settings.tv_host)
    tv_kind = kind or settings.tv_kind
    tv_name = name or settings.tv_name
    configured = tv_host == settings.tv_host and tv_kind == settings.tv_kind
    if tv_kind == "roku":
        return await _check_roku(settings, tv_host, configured, identify)
    if tv_kind == "samsung":
        if secrets is None:
            print("Não consegui abrir o Cofre de Credenciais para a TV Samsung.", file=sys.stderr)
            return EXIT_FAILURE
        # O mesmo nome de sempre: a TV liga a permissão a ele.
        resolve_samsung_client_name(secrets, tv_name, settings.tv_client_name)
        identity = samsung_identity(settings) if configured else ()
        if configured:
            reuse_samsung_permission(settings, secrets)
            _, mine = select_samsung_token(secrets, tv_name, identity)
            # Without the record the first start is still to come, and it names this very TV.
            starting = secrets.get(SAMSUNG_FIRST_START_KEY) is None
            mine = mine and (starting or samsung_token_usable(settings, secrets, tv_name, tv_host))
        else:
            # Another TV: the configured TV's token is never sent to it, and stays with that TV.
            set_aside_samsung_token(secrets, tv_name, samsung_identity(settings))
            mine = False
        # With the mark, the TV stopped knowing the token: "already paired" would be false.
        if mine and secrets.get(samsung_permission_key(tv_name)) is None:
            print("A TV Samsung já está pareada.")
            return EXIT_OK
        # O instalador nunca pede nada na TV Samsung: o aviso "Permitir" só aparece com o celular
        # na tela de espera do app, que é quem manda aceitar na TV. Daqui só sai a leitura passiva
        # de quem ela é (REST), que não mostra nada.
        if configured:
            mark_samsung_permission(secrets, tv_name, identity, needed=True)
            await _remember_paired_identity(settings, tv_kind, tv_host, configured, identify)
        print(
            "A TV Samsung será pareada pelo celular: abra a TV no UniOver, toque em Pedir Agora "
            "e aceite o aviso na tela da TV."
        )
        if not configured:
            print(
                f"Agora defina UNIOVER_TV_KIND=samsung e UNIOVER_TV_HOST={tv_host} "
                "(ou no agent.toml)."
            )
        return EXIT_TV_PERMISSION_ON_PHONE if code_on_phone else EXIT_OK
    cert_dir = tv_cert_dir(tv_name)
    if if_needed and is_paired(cert_dir):
        print("A TV já está pareada.")
        return EXIT_OK
    if code_on_phone:
        print("A TV será pareada pelo celular: o app pede o código que aparecer na TV.")
        return EXIT_TV_CODE_ON_PHONE
    print(f"Pareando com a TV em {tv_host}. Deixe a TV ligada e a tela de pareamento aberta.")
    try:
        await pair_tv(
            tv_host, settings.tv_client_name, cert_dir, ask_code, guard=PromptGuard.at_terminal()
        )
    except TvPairingError as exc:
        print(f"Falha no pareamento da TV: {exc}", file=sys.stderr)
        return EXIT_FAILURE
    print(f"TV pareada. Certificado guardado em {cert_dir} (acesso só do seu usuário).")
    await _remember_paired_identity(settings, tv_kind, tv_host, configured, identify)
    if not configured:
        print(f"Agora defina UNIOVER_TV_HOST={tv_host} (ou tv_host no agent.toml) e rode `run`.")
    return EXIT_OK


async def _check_roku(
    settings: Settings,
    host: str,
    configured: bool,
    identify: Callable[[TvKindName, str], Awaitable[TvIdentity | None]] | None,
) -> int:
    """O Roku não pareia: basta o ECP responder e aceitar comandos da rede."""
    info = await fetch_roku_info(host)
    if info is None or roku_blocked(info):
        print(ROKU_BLOCKED_MESSAGE if info else f"O Roku em {host} não respondeu.", file=sys.stderr)
        return EXIT_FAILURE
    print("Roku pronto: ele não pede pareamento.")
    await _remember_paired_identity(settings, "roku", host, configured, identify)
    return EXIT_OK


async def _remember_paired_identity(
    settings: Settings,
    kind: str,
    host: str,
    configured: bool,
    identify: Callable[[TvKindName, str], Awaitable[TvIdentity | None]] | None,
) -> None:
    """Depois de parear, grava o `duid` e o MAC da TV (a TV está ligada e acabou de responder).

    Só quando é a TV já configurada: parear outra por `--host` não mexe no arquivo."""
    if identify is None or not configured or kind not in {"android", "samsung", "roku"}:
        return
    identity = await identify(kind, host)  # type: ignore[arg-type]
    if identity is None:
        return
    remember_tv_identity(TvKnown(settings.tv_id_hint, settings.tv_mac), identity)
