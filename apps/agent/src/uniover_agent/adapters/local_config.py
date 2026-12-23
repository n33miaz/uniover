"""Arquivo de configuração local do usuário (`agent.toml`), fora do repositório.

Guarda só dados não secretos: o endereço da API, o `agentId` recebido no pareamento e o que o
agente descobre sozinho sobre a TV (tipo, endereço e identificador estável).
"""

import json
import os
import re
import threading
import tomllib
from contextlib import suppress
from pathlib import Path
from time import monotonic, sleep
from typing import Any

# `None` apaga a chave; o resto é gravado como texto, número, booleano ou lista de textos.
ConfigValue = str | bool | int | float | list[str] | None

# Uma gravação por vez no processo: a faixa da TV (thread própria) e o laço principal (o relocador)
# gravam o mesmo arquivo, pelo mesmo temporário. Sem a trava, as duas leriam a versão antiga, uma
# apagaria a mudança da outra e a segunda troca falharia com o temporário já movido.
_WRITE_LOCK = threading.Lock()
_REPLACE_ATTEMPTS = 6
_REPLACE_DELAY = 0.05
_REPLACE_TIMEOUT = 0.3
_BARE_KEY = re.compile(r"[A-Za-z0-9_-]+")


def _toml_string(value: str | list[str]) -> str:
    """JSON quoting is valid TOML once the text stays as UTF-8 (TOML refuses the surrogate pairs
    JSON escapes an emoji into) and DEL, which JSON leaves raw, is escaped."""
    return json.dumps(value, ensure_ascii=False).replace("\x7f", "\\u007f")


def _toml_key(key: str) -> str:
    return key if _BARE_KEY.fullmatch(key) else _toml_string(key)


def _toml_value(value: Any) -> str | None:
    """Só o que o `agent.toml` usa."""
    if isinstance(value, bool):
        return str(value).lower()
    if isinstance(value, int | float):
        return json.dumps(value)
    if isinstance(value, str) or (
        isinstance(value, list) and all(isinstance(item, str) for item in value)
    ):
        return _toml_string(value)
    return None


def _toml_text(data: dict[str, Any]) -> str:
    """The whole file, proven to read back as what was asked; `ValueError` when it does not."""
    written = {key: text for key, value in data.items() if (text := _toml_value(value)) is not None}
    text = "\n".join(f"{_toml_key(key)} = {value}" for key, value in written.items()) + "\n"
    # Through UTF-8, as on disk: a lone surrogate has no encoding and fails here.
    if tomllib.loads(text.encode("utf-8").decode("utf-8")) != {key: data[key] for key in written}:
        raise ValueError("the configuration would not read back as written")
    return text


def update_config(path: Path, values: dict[str, ConfigValue]) -> None:
    """Grava as chaves dadas (ou apaga as que vêm `None`), preservando todas as outras.

    Preservar listas e números importa: o agente reescreve este arquivo durante o uso (ao
    reencontrar a TV) e não pode perder, por exemplo, `tv_cleanup_keep`. A gravação é atômica
    (arquivo temporário e troca): uma queda de energia no meio não deixa o arquivo pela metade.
    Ler, alterar e gravar é uma coisa só (`_WRITE_LOCK`): gravações de threads diferentes não se
    atropelam. O texto novo é lido de volta antes da troca: se não conferir, `ValueError`, e o
    arquivo anterior fica.
    """
    with _WRITE_LOCK:
        _update_locked(path, values)


def _update_locked(path: Path, values: dict[str, ConfigValue]) -> None:
    data: dict[str, Any] = {}
    if path.exists():
        with path.open("rb") as handle:
            data = tomllib.load(handle)
    for key, value in values.items():
        if value is None:
            data.pop(key, None)
        else:
            data[key] = value
    text = _toml_text(data)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    try:
        temporary.write_text(text, encoding="utf-8")
        _replace_config(temporary, path)
    except OSError:
        with suppress(OSError):
            temporary.unlink(missing_ok=True)
        raise


def _replace_config(temporary: Path, path: Path) -> None:
    # No Windows, até um leitor pode impedir a troca por um instante.
    deadline = monotonic() + _REPLACE_TIMEOUT
    for attempt in range(1, _REPLACE_ATTEMPTS + 1):
        try:
            os.replace(temporary, path)
            return
        except PermissionError:
            if attempt == _REPLACE_ATTEMPTS or monotonic() + _REPLACE_DELAY >= deadline:
                raise
            sleep(_REPLACE_DELAY)
            if monotonic() >= deadline:
                raise


def save_agent_config(path: Path, *, api_url: str, agent_id: str) -> None:
    """Grava `api_url` e `agent_id`, preservando as demais chaves que o usuário tenha posto."""
    update_config(path, {"api_url": api_url, "agent_id": agent_id})
