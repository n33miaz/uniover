"""O motivo gravado de uma falha de atualização vira um de cinco tipos."""

import ast
from pathlib import Path

import pytest

from uniover_agent.adapters import self_update
from uniover_agent.core.update_report import STALE_REASON, FailureKind, clean_reason, failure_kind

# Cada mensagem de falha de `self_update.py`, como o código a escreve, com valores possíveis para
# as partes variáveis e o tipo esperado. Uma mensagem nova só passa depois de entrar aqui.
MESSAGES: dict[str, list[tuple[tuple[str, ...], FailureKind]]] = {
    "modo ensaio sem origem local válida (http://127.0.0.1:porta)": [((), "unknown")],
    "o manifesto assinado não é um JSON válido": [((), "unknown")],
    "o manifesto assinado não é um objeto": [((), "unknown")],
    "o manifesto assinado tem campos inesperados": [((), "unknown")],
    "a assinatura do manifesto não confere": [((), "unknown")],
    "a assinatura pós-quântica do manifesto falta ou não confere": [((), "unknown")],
    "o manifesto assinado tem formato inválido": [((), "unknown")],
    "o manifesto assinado não é do commit esperado": [((), "unknown")],
    "o manifesto assinado não tem hash válido": [((), "unknown")],
    "o manifesto assinado aponta para um pacote inesperado": [((), "unknown")],
    "o manifesto assinado é mais antigo que o já aceito neste PC (rebaixamento recusado)": [
        ((), "unknown")
    ],
    "não consegui obter o manifesto assinado ({})": [
        (("ConnectError",), "no_internet"),
        (("HTTPStatusError",), "server_busy"),
    ],
    "não consegui obter a assinatura pós-quântica do manifesto ({})": [
        (("ConnectError",), "no_internet"),
        (("HTTPStatusError",), "server_busy"),
    ],
    "não consegui consultar as atualizações ({})": [
        (("ConnectError",), "no_internet"),
        (("ConnectTimeout",), "no_internet"),
        (("ReadTimeout",), "no_internet"),
        (("HTTPStatusError",), "server_busy"),
        (("JSONDecodeError",), "unknown"),
    ],
    "resposta das atualizações fora do esperado": [((), "unknown")],
    "o pacote baixado é grande demais": [((), "unknown")],
    "o arquivo do Release é grande demais": [((), "unknown")],
    "o download passou de {} s": [(("900",), "no_internet")],
    "não consegui baixar o pacote ({})": [
        (("ReadError",), "no_internet"),
        (("RemoteProtocolError",), "no_internet"),
        (("HTTPStatusError",), "server_busy"),
        (("TooManyRedirects",), "unknown"),
    ],
    "o pacote baixado não é um zip válido": [((), "unknown")],
    "o pacote baixado está corrompido": [((), "unknown")],
    "o pacote baixado não é do commit esperado": [((), "unknown")],
    "não consegui ler o pacote baixado ({})": [
        (("PermissionError",), "file_blocked"),
        (("FileNotFoundError",), "unknown"),
    ],
    "o pacote baixado não confere com o manifesto assinado": [((), "unknown")],
    # O pacote acabou de ser baixado: há internet, e quem não respondeu foi o servidor.
    "não consegui conferir a árvore do pacote": [((), "server_busy")],
    "os arquivos do pacote não são os do commit": [((), "unknown")],
    "um arquivo do pacote difere do commit": [((), "unknown")],
    "o pacote baixado tem um caminho inválido": [((), "unknown")],
    "o pacote baixado não contém apps/agent": [((), "unknown")],
    "a pasta do agente está em uso; fica para a próxima vez": [((), "file_blocked")],
    "não consegui pôr a versão nova no lugar": [((), "unknown")],
    "uv não encontrado para sincronizar as dependências": [((), "unknown")],
    "{} falhou ({})": [
        (("a sincronização das dependências", "passou de 600 s"), "unknown"),
        (
            ("a sincronização das dependências", "código 2: No space left (os error 112)"),
            "disk_full",
        ),
        (
            ("a sincronização das dependências", "código 2: Acesso negado. (os error 5)"),
            "file_blocked",
        ),
        (
            ("a sincronização das dependências", "código 2: Failed to fetch | dns error"),
            "no_internet",
        ),
        (
            (
                "a sincronização das dependências",
                "código 2: Failed to fetch | HTTP status server error (503 Service Unavailable)",
            ),
            "server_busy",
        ),
        (
            ("o auto-diagnóstico da versão nova", "não consegui executar o uv (PermissionError)"),
            "file_blocked",
        ),
        (("o auto-diagnóstico da versão nova", "código 1: ValidationError"), "unknown"),
    ],
    "não consegui registrar a prova da versão nova ({})": [
        (("PermissionError",), "file_blocked"),
        (("OSError",), "unknown"),
    ],
    "a atualização passou do tempo máximo; fica para a próxima vez": [((), "unknown")],
    "a TV voltou a ser usada; a troca fica para quando parar": [((), "unknown")],
    "pouco espaço no disco ({} MB livres); a atualização espera ter espaço": [
        (("12",), "disk_full")
    ],
    "pacote recusado: {}": [(("o pacote baixado está corrompido",), "unknown")],
    # O `OSError` do Windows entra inteiro, com o número e o caminho.
    "não atualizei agora: {}": [
        (("[WinError 112] Espaço insuficiente no disco: 'C:\\\\pasta\\\\x'",), "disk_full"),
        (("[Errno 28] No space left on device",), "disk_full"),
        (("[WinError 5] Acesso negado: 'C:\\\\pasta\\\\x'",), "file_blocked"),
        (("[WinError 32] O arquivo já está sendo usado: 'C:\\\\pasta\\\\x'",), "file_blocked"),
        (("[Errno 13] Permission denied: 'x'",), "file_blocked"),
        (("[WinError 225] O arquivo contém um vírus",), "file_blocked"),
        (("folder is a link: x",), "unknown"),
    ],
    "não atualizei agora: não consegui registrar a prova da versão nova ({})": [
        (("PermissionError",), "file_blocked")
    ],
    "não atualizei agora: não consegui gravar o ponteiro ({})": [
        (("PermissionError",), "file_blocked"),
        (("OSError",), "unknown"),
    ],
}


def _template(node: ast.expr) -> str:
    """O texto com `{}` em cada parte variável; o que não for texto aparece como código."""
    if isinstance(node, ast.JoinedStr):
        return "".join(
            str(part.value) if isinstance(part, ast.Constant) else "{}" for part in node.values
        )
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    return ast.unparse(node)


def _failure_messages() -> set[str]:
    """O que `self_update.py` levanta e o que ele devolve como `failed`."""
    found: set[str] = set()
    for node in ast.walk(ast.parse(Path(self_update.__file__).read_text(encoding="utf-8"))):
        if isinstance(node, ast.Raise) and isinstance(node.exc, ast.Call):
            found.add(_template(node.exc.args[0]))
        elif (
            isinstance(node, ast.Call)
            and ast.unparse(node.func) == "UpdateResult"
            and any(isinstance(arg, ast.Constant) and arg.value == "failed" for arg in node.args)
        ):
            found.add(_template(node.args[1]))
    return found


def test_every_failure_message_of_the_updater_is_listed() -> None:
    assert _failure_messages() == set(MESSAGES)


@pytest.mark.parametrize(
    ("message", "kind"),
    [
        (template.format(*values), kind)
        for template, cases in MESSAGES.items()
        for values, kind in cases
    ],
)
def test_the_stored_message_has_the_expected_kind(message: str, kind: FailureKind) -> None:
    assert failure_kind(clean_reason(message)) == kind


@pytest.mark.parametrize(
    ("reason", "kind"),
    [
        ("pouco espaco em disco (12 MB livres); a atualizacao espera ter espaco", "disk_full"),
        ("a atualizacao passou do prazo e foi interrompida", "unknown"),
        ("o processo de atualizacao terminou com erro (codigo 5)", "unknown"),
        ("a versao nova caiu repetidamente; voltei para a anterior", "unknown"),
        ("uma versão nova voltou por demora ou disco deste PC; fica adiada", "unknown"),
        ("erro inesperado na atualização (PermissionError)", "file_blocked"),
        (STALE_REASON, "unknown"),
        ("", "unknown"),
        (None, "unknown"),
    ],
)
def test_what_the_supervisor_and_the_agent_write_has_a_kind_too(
    reason: str | None, kind: FailureKind
) -> None:
    assert failure_kind(reason) == kind


def test_the_number_of_the_system_wins_over_the_words_around_it() -> None:
    assert failure_kind("Failed to download x (os error 112)") == "disk_full"
    assert failure_kind("Failed to download x (os error 5)") == "file_blocked"
    assert failure_kind("Failed to download x (os error 10054)") == "no_internet"
    # Um número maior que começa igual é outro erro.
    assert failure_kind("x (os error 50)") == "unknown"
