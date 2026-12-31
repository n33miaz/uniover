"""O trecho do registro que vai para a API não leva perfil de usuário, e-mail nem endereço IP."""

import time

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.core import Command, EnvelopeFactory, EnvelopeGate, ResultStatus
from uniover_agent.core.redaction import EMAIL_MARK, IP_MARK, PATH_MARK, REDACTED
from uniover_agent.core.remote_care import TEXT_LIMIT_CHARS, agent_logs_handler

from .support import AGENT_ID, TOKEN

REQUEST_ID = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8ea0"
COMMAND_ID = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e9f"


class ListSource:
    def __init__(self, lines: list[str]) -> None:
        self.lines = lines

    def tail(self, lines: int) -> list[str]:
        return self.lines[-lines:]


async def sent_text(lines: list[str]) -> str:
    """O texto do quadro que o manipulador entrega ao transporte."""
    transport = FakeTransport()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), FakeClock())
    handle = agent_logs_handler(ListSource(lines), transport, envelopes, lambda: [TOKEN])
    command = Command(
        COMMAND_ID, "agent.logs.request.v1", {"requestId": REQUEST_ID, "lines": len(lines)}
    )

    result = await handle(command)

    assert result.status is ResultStatus.OK
    (sent,) = transport.sent
    body = sent["body"]
    assert isinstance(body, dict)
    text = body["text"]
    assert isinstance(text, str)
    return text


@pytest.mark.parametrize(
    ("line", "expected"),
    [
        ("tv 192.0.2.10 respondeu", f"tv {IP_MARK} respondeu"),
        ("conectado a 198.51.100.7:8001.", f"conectado a {IP_MARK}:8001."),
        ("ip:203.0.113.255, porta 80", f"ip:{IP_MARK}, porta 80"),
        ("rede 2001:db8::1 ativa", f"rede {IP_MARK} ativa"),
        (
            "rede 2001:0db8:0000:0000:0000:ff00:0042:8329 ativa",
            f"rede {IP_MARK} ativa",
        ),
        ("GET http://[2001:db8::1]:443/x", f"GET http://[{IP_MARK}]:443/x"),
        ("vizinho fe80::1ff:fe23:4567:890a%12 sumiu", f"vizinho {IP_MARK} sumiu"),
        ("host 2001:db8::7: inacessível", f"host {IP_MARK}: inacessível"),
        ("2001:db8::1:Connection refused", f"{IP_MARK}:Connection refused"),
        ("ipv6:2001:db8:1:2:3:4:5:6:Bad gateway", f"ipv6:{IP_MARK}:Bad gateway"),
        ("erro:2001:db8::7.", f"erro:{IP_MARK}."),
        ("par 2001:db8:1:2:3:4:5:6:443 caiu", f"par {IP_MARK}:443 caiu"),
        ("ipv6:2001:db8:1:2:3:4:5:6 ativo", f"ipv6:{IP_MARK} ativo"),
        ("ipv6:2001:db8:1:2:3:4:5:6:443", f"ipv6:{IP_MARK}:443"),
        ("remote:fe80::1 sumiu", f"remote:{IP_MARK} sumiu"),
        ("ipv6:2001:db8::1 ativo", f"ipv6:{IP_MARK} ativo"),
        ("source:2001:db8::1", f"source:{IP_MARK}"),
        ("origem ::ffff:192.0.2.10 recusada", f"origem {IP_MARK} recusada"),
        ("('2001:db8::', 80, 0, 0) e ::1", f"('{IP_MARK}', 80, 0, 0) e {IP_MARK}"),
    ],
)
async def test_ip_addresses_are_masked_in_the_sent_excerpt(line: str, expected: str) -> None:
    assert await sent_text([line]) == expected


@pytest.mark.parametrize(
    ("line", "expected"),
    [
        (
            r"falha em C:\Users\Fulano de Tal\notas.txt: acesso negado",
            f"falha em {PATH_MARK}: acesso negado",
        ),
        # A forma que o `repr` de um `OSError` grava no registro: barras dobradas.
        (
            r"FileNotFoundError: [Errno 2] No such file or directory: "
            r"'C:\\Users\\Fulano de Tal\\notas.txt'",
            f"FileNotFoundError: [Errno 2] No such file or directory: '{PATH_MARK}'",
        ),
        (
            r'  File "C:\Users\fulano\AppData\Local\UniOver\app\main.py", line 10, in run',
            f'  File "{PATH_MARK}", line 10, in run',
        ),
        (r"pasta c:/users/fulano/Documents", f"pasta {PATH_MARK}"),
        (r"abrindo file:///C:/Users/fulano/a.html", f"abrindo file:///{PATH_MARK}"),
        (r"pasta C:\Users\D'Avila\notas.txt", f"pasta {PATH_MARK}"),
        (r"""erro em "C:\\Users\\D'Avila\\notas.txt" agora""", f'erro em "{PATH_MARK}" agora'),
        (r"erro em 'C:\Users\D'Avila\notas.txt' agora", f"erro em '{PATH_MARK}' agora"),
        (r"erro em 'C:\Users\O' Connor\notes.txt' agora", f"erro em '{PATH_MARK}' agora"),
        (r"erro em 'C:\Users\O' Connor' agora", f"erro em '{PATH_MARK}' agora"),
        (r"pasta C:\Users\Fulano (casa), Jr\x", f"pasta {PATH_MARK}"),
        (r"de C:\Users\fulano para D:\Users\ciclano", f"de {PATH_MARK}{PATH_MARK}"),
        (r"rede \\servidor\Users\fulano\x.txt", f"rede {PATH_MARK}"),
        (r"rede \\servidor\c$\Users\fulano", f"rede {PATH_MARK}"),
        (r"longo \\?\C:\Users\fulano\x", f"longo {PATH_MARK}"),
        (
            r"C:\Users\fulano\x via 2001:db8:1:2:3:4:5:6",
            f"{PATH_MARK}{IP_MARK}",
        ),
        (r"antigo C:\Documents and Settings\fulano\x", f"antigo {PATH_MARK}"),
        (
            r"em \Device\HarddiskVolume3\Users\fulano\x",
            rf"em \Device\HarddiskVolume3{PATH_MARK}",
        ),
        ("git em /c/Users/fulano/projeto", f"git em {PATH_MARK}"),
        ("wsl em /mnt/c/Users/fulano/projeto", f"wsl em {PATH_MARK}"),
        ("pasta /home/fulano/arquivo", f"pasta {PATH_MARK}"),
        ("pasta '/Users/fulano de tal' vazia", f"pasta '{PATH_MARK}' vazia"),
    ],
)
async def test_user_profile_paths_are_masked_in_the_sent_excerpt(line: str, expected: str) -> None:
    assert await sent_text([line]) == expected


@pytest.mark.parametrize(
    ("line", "expected"),
    [
        ("conta fulano@example.com entrou", f"conta {EMAIL_MARK} entrou"),
        ("de <fulano.tal+casa@mail.example.org>.", f"de <{EMAIL_MARK}>."),
        ("usuário 'joão.d'avila@example.com' recusado", f"usuário '{EMAIL_MARK}' recusado"),
        ("email=fulano@example.com;", f"email={EMAIL_MARK};"),
        ("GET /convite?para=fulano%40example.com&x=1", f"GET /convite?para={EMAIL_MARK}&x=1"),
    ],
)
async def test_email_addresses_are_masked_in_the_sent_excerpt(line: str, expected: str) -> None:
    assert await sent_text([line]) == expected


@pytest.mark.parametrize(
    "line",
    [
        "2026-10-24 14:00:00,000 INFO uniover_agent: conectado",
        # O formato do `supervisor.log`, que vai no fim do mesmo trecho.
        "2026-10-24 03:17:39 INFO o agente reiniciou",
        "estado gravado em 2026-10-24T03:17:39.123Z",
        "tv aa:bb:cc:dd:ee:ff respondeu em 12 ms",
        "versão 0.79.1 no Windows 10.0.26300",
        'File "main.py:12:34" e std::abs, Foo::Bar',
        r"log em C:\UniOver\logs\agent.log",
        "GET https://uniover.example/home/painel e /api/users/7",
        "pacote uniover@0.79.1 instalado",
    ],
)
async def test_what_identifies_no_one_stays_in_the_sent_excerpt(line: str) -> None:
    assert await sent_text([line]) == line


async def test_secrets_and_personal_values_leave_the_same_excerpt() -> None:
    text = await sent_text(
        [
            f"Authorization: Bearer {TOKEN}",
            f"valor solto {TOKEN} de fulano@example.com",
            r"senha=abracadabra123 em C:\Users\fulano\x via 192.0.2.10 e 2001:db8::1",
            r"C:\Users\fulano token: abracadabra123",
        ]
    )

    assert text.splitlines() == [
        f"Authorization: {REDACTED}",
        f"valor solto {REDACTED} de {EMAIL_MARK}",
        f"senha={REDACTED} em {PATH_MARK}{IP_MARK}",
        f"{PATH_MARK}: {REDACTED}",
    ]


@pytest.mark.parametrize(
    ("length", "expected"),
    [
        (TEXT_LIMIT_CHARS - 1, "y" * (TEXT_LIMIT_CHARS - 1)),
        # A quebra de linha conta no teto, mesmo com uma linha só.
        (TEXT_LIMIT_CHARS, "[...] " + "y" * (TEXT_LIMIT_CHARS - 7)),
    ],
    ids=["largest-whole-line", "first-cut-line"],
)
async def test_the_character_limit_of_one_line_in_the_sent_excerpt(
    length: int, expected: str
) -> None:
    assert await sent_text(["y" * length]) == expected


@pytest.mark.parametrize(
    "piece",
    ["a", "'", "a'", ":", "1:", "1.", "a.", "a%", "a@a.", "C:\\Users\\", "\\", "\\a", "/", "x "],
)
async def test_a_huge_line_is_cleaned_without_stalling(piece: str) -> None:
    """A limpeza roda no laço de eventos: linha enorme não pode custar tempo quadrático."""
    huge = piece * (200_000 // len(piece))
    started = time.perf_counter()

    await sent_text([huge])

    assert time.perf_counter() - started < 5
