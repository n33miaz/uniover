"""The reason of a failed `uv` run, short and without secrets, for the log and the update status.

`self_update` re-exports `summarize_failure`, with the same object.
"""

import re

_SECRET_PAIR = re.compile(
    r"(?i)\b(token|password|passwd|secret|authorization|api[_-]?key|bearer)\b(\s*[=:]\s*|\s+)\S+"
)
_URL_CREDENTIALS = re.compile(r"(?i)(\w+://)[^/\s:@]+(?::[^/\s@]*)?@")
_LONG_TOKEN = re.compile(r"\b[A-Za-z0-9_\-]{32,}\b")
_REASON_LINES = 4
_REASON_LIMIT = 400


def summarize_failure(text: str) -> str:
    """O fim da saída de erro do `uv`, curto e sem segredos (para o registro dizer o motivo).

    Tira credenciais de URL, pares `token=...` e sequências longas que parecem chave."""
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    tail = " | ".join(lines[-_REASON_LINES:])
    tail = _URL_CREDENTIALS.sub(r"\1***@", tail)
    tail = _SECRET_PAIR.sub(lambda m: f"{m.group(1)}=***", tail)
    tail = _LONG_TOKEN.sub("***", tail)
    return tail[:_REASON_LIMIT]
