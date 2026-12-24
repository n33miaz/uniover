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
from datetime import date, time
from math import isnan
from pathlib import Path
from time import monotonic, sleep
from typing import Any

from uniover_agent.adapters.current_pointer import create_exclusive

# `None` apaga a chave; o resto é gravado como texto, número, booleano ou lista de textos.
ConfigValue = str | bool | int | float | list[str] | None

# Uma gravação por vez no processo: a faixa da TV (thread própria) e o laço principal (o relocador)
# gravam o mesmo arquivo. Sem a trava, as duas leriam a versão antiga e uma apagaria a mudança da
# outra.
_WRITE_LOCK = threading.Lock()
_REPLACE_ATTEMPTS = 6
_REPLACE_DELAY = 0.05
_REPLACE_TIMEOUT = 0.3
_BARE_KEY = re.compile(r"[A-Za-z0-9_-]+")
_NAN = object()


def _toml_string(value: str) -> str:
    """JSON quoting is valid TOML once the text stays as UTF-8 (TOML refuses the surrogate pairs
    JSON escapes an emoji into) and DEL, which JSON leaves raw, is escaped."""
    return json.dumps(value, ensure_ascii=False).replace("\x7f", "\\u007f")


def _toml_key(key: str) -> str:
    return key if _BARE_KEY.fullmatch(key) else _toml_string(key)


def _toml_value(value: Any) -> str:
    """Every kind `tomllib` returns, so a rewrite keeps what the user wrote. Tables are written
    inline, which keeps one key per line; any other kind is a `ValueError`, never dropped."""
    if isinstance(value, bool):
        return str(value).lower()
    if isinstance(value, int | float):
        # TOML spells nan, inf and -inf as Python does; JSON does not.
        return float.__repr__(value) if isinstance(value, float) else json.dumps(value)
    if isinstance(value, str):
        return _toml_string(value)
    if isinstance(value, date | time):  # a datetime is a date
        return value.isoformat()
    if isinstance(value, list):
        return "[" + ", ".join(map(_toml_value, value)) + "]"
    if isinstance(value, dict):
        pairs = (f"{_toml_key(key)} = {_toml_value(item)}" for key, item in value.items())
        return "{" + ", ".join(pairs) + "}"
    raise ValueError(f"{type(value).__name__} has no TOML form")


def _comparable(value: Any) -> Any:
    """NaN is unequal to itself: a shared marker takes its place so the read-back can match it."""
    if isinstance(value, float) and isnan(value):
        return _NAN
    if isinstance(value, list):
        return [_comparable(item) for item in value]
    if isinstance(value, dict):
        return {key: _comparable(item) for key, item in value.items()}
    return value


def _toml_text(data: dict[str, Any]) -> str:
    """The whole file, proven to read back as what was asked; `ValueError` when it does not."""
    lines = (f"{_toml_key(key)} = {_toml_value(value)}" for key, value in data.items())
    text = "\n".join(lines) + "\n"
    # Through UTF-8, as on disk: a lone surrogate has no encoding and fails here.
    if _comparable(tomllib.loads(text.encode("utf-8").decode("utf-8"))) != _comparable(data):
        raise ValueError("the configuration would not read back as written")
    return text


def update_config(path: Path, values: dict[str, ConfigValue]) -> None:
    """Grava as chaves dadas (ou apaga as que vêm `None`), preservando todas as outras.

    Preservar tudo o que o arquivo tinha importa: o agente reescreve este arquivo durante o uso
    (ao reencontrar a TV) e não pode perder, por exemplo, `tv_cleanup_keep`. A gravação é atômica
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
    temporary = create_exclusive(path, text)
    try:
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
