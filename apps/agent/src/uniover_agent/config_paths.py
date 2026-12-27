"""Onde ficam o arquivo de configuração, as pastas das TVs e o código em uso."""

import os
import re
from pathlib import Path

from uniover_agent.adapters import current_pointer
from uniover_agent.adapters.installation import installation_base

CONFIG_FILE_ENV = "UNIOVER_CONFIG_FILE"
# A pasta do código que o supervisor pôs para rodar: vale mais que o ponteiro, que só muda depois
# de uma passagem sem queda (a versão nova já roda e o ponteiro ainda aponta para a antiga).
APP_DIR_ENV = "UNIOVER_APP_DIR"


def default_config_path() -> Path:
    """Arquivo de configuração na pasta organizada da instalação."""
    return installation_base() / "config" / "agent.toml"


def connection_page_path() -> Path:
    """Página local do QR do pareamento: ao lado do arquivo de configuração em uso."""
    config = config_path()
    if config.parent.name == "config":
        return config.parent.parent / "web" / "conectar.html"
    # Overrides de desenvolvimento e wrappers antigos continuam tendo a página ao lado do TOML.
    return config.parent / "conectar.html"


def tv_cert_dir(tv_name: str) -> Path:
    """Pasta do par certificado/chave da TV: fora do repositório, por usuário e por TV."""
    safe = re.sub(r"[^A-Za-z0-9._-]", "-", tv_name).strip(".-")[:40] or "tv"
    return installation_base() / "tv" / safe


def adb_key_backup_dir() -> Path:
    """Cópia da chave do `adb` do usuário: fica na pasta de instalação, que atualização não toca.

    O nome começa com ponto, que `tv_cert_dir` nunca produz (ele tira os pontos das pontas): não
    colide com a pasta de nenhuma TV.
    """
    return installation_base() / "tv" / ".adb-key"


def agent_source_dir() -> Path:
    r"""A pasta do código do agente em uso: a que o supervisor passou, a do ponteiro
    (`runtime\current.json`) ou, sem nenhum dos dois, a `app` do instalador."""
    chosen = os.environ.get(APP_DIR_ENV)
    if chosen and Path(chosen).is_absolute():
        return Path(chosen)
    return current_pointer.current_app(installation_base())


def config_path() -> Path:
    override = os.environ.get(CONFIG_FILE_ENV)
    return Path(override) if override else default_config_path()
