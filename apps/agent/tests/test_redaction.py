"""Higienização do registro: nenhum segredo sai do PC pela manutenção remota."""

import pytest

from uniover_agent.core import redact, redact_line
from uniover_agent.core.redaction import REDACTED, redact_excerpt, scrub_personal

from .support import TOKEN

# 32 bytes em base64url sem preenchimento: o formato do `deviceCode` do pareamento.
DEVICE_CODE = "kJ3xQ2mP9vLw8RtYb5NcZaHd6EfUgS1oIpXqVn7MrAs"
JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.c2lnbmF0dXJlMTIzNDU2"


@pytest.mark.parametrize(
    ("line", "secret"),
    [
        ("GET /api com Authorization: Bearer abc.def-123_xyz", "abc.def-123_xyz"),
        ("headers={'Authorization': 'Basic dXNlcjpzZW5oYQ=='}", "dXNlcjpzZW5oYQ"),
        ("authorization=Token meu-segredo-qualquer", "meu-segredo-qualquer"),
        ("enviei bearer   AbCdEf.GhIjKl.MnOp", "AbCdEf.GhIjKl.MnOp"),
        (f"token expirou: {JWT}", JWT),
        (f"connect token={TOKEN}", TOKEN),
        (f'{{"deviceCode": "{DEVICE_CODE}", "pairingId": 7}}', DEVICE_CODE),
        (f"device_code={DEVICE_CODE}", DEVICE_CODE),
        (f"resposta cru {DEVICE_CODE} fim", DEVICE_CODE),
        ("access_token=zzz111zzz refresh_token: yyy222yyy", "zzz111zzz"),
        ("refresh_token: yyy222yyy", "yyy222yyy"),
        ('{"password":"senha-do-dono","user":"dono"}', "senha-do-dono"),
        ("senha=abracadabra123", "abracadabra123"),
        ("passwd: abracadabra123", "abracadabra123"),
        ("client_secret=shhh-nao-conte", "shhh-nao-conte"),
        ("abrindo https://uniover.example/aparelhos?codigo=BCDF-GH23 no navegador", "BCDF-GH23"),
        ("o código é BCDF-GH23, digite no site", "BCDF-GH23"),
        ("user_code=BCDF-GH23", "BCDF-GH23"),
    ],
)
def test_secrets_are_replaced(line: str, secret: str) -> None:
    result = redact_line(line)
    assert secret not in result
    assert REDACTED in result


def test_the_known_token_is_removed_even_without_a_keyword_next_to_it() -> None:
    line = f"valor solto {TOKEN} no meio"
    assert TOKEN not in redact_line(line, [TOKEN])
    assert redact_line(line, [TOKEN]) == f"valor solto {REDACTED} no meio"


def test_a_known_secret_that_is_too_short_to_be_one_is_ignored() -> None:
    # Um valor curtíssimo trocaria pedaços de palavras comuns por `[removido]`.
    assert redact_line("conexão aberta", ["ab"]) == "conexão aberta"


def test_a_known_secret_is_removed_from_eight_characters_and_not_before() -> None:
    line = "valor solto abcdefgh no meio"
    assert redact_line(line, ["abcdefg"]) == line
    assert redact_line(line, ["abcdefgh"]) == f"valor solto {REDACTED} no meio"


def test_the_field_name_stays_so_the_log_still_reads() -> None:
    assert redact_line("senha=abc123def") == f"senha={REDACTED}"
    assert redact_line('{"token": "abcdef123456"}') == f'{{"token": {REDACTED}}}'
    assert redact_line("Authorization: Bearer xyz") == f"Authorization: {REDACTED}"


def test_ordinary_lines_are_left_alone() -> None:
    lines = [
        "2026-10-24 14:00:00,000 INFO uniover_agent: conectado",
        "2026-10-24 14:00:01,000 WARNING uniover_agent.core.connection: conexão perdida (timeout)",
        "tv 192.168.0.20 respondeu em 12 ms; apps: 14; status=200 code=200",
        "agente pc-casa iniciando (api https://uniover.onrender.com)",
        "ABCD-EFGH-IJKL é só texto (as vogais não existem no alfabeto do código)",
    ]
    assert redact(lines) == lines


def test_every_line_is_cleaned_independently_and_in_order() -> None:
    lines = ["primeira", f"Authorization: Bearer {TOKEN}", "terceira"]
    assert redact(lines, [TOKEN]) == ["primeira", f"Authorization: {REDACTED}", "terceira"]


def test_the_cut_never_sees_an_unclean_line() -> None:
    # A higienização roda sobre a linha inteira; o corte vem depois (ver test_remote_care).
    long_line = "x" * 5000 + f" token={TOKEN}"
    assert TOKEN not in redact_line(long_line)


def test_redact_excerpt_masks_presence_token() -> None:
    presence_token = "uo_prs_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789_-AbCdE"
    assert len(presence_token) == 50
    result = redact_excerpt([f"presence ws error with {presence_token} in log"])
    assert result == [f"presence ws error with {REDACTED} in log"]


def test_a_bare_prelogon_credential_is_removed() -> None:
    credential = "uo_pre_" + "c" * 43
    line = f"valor {credential} fim"
    for result in (redact_line(line), scrub_personal(line)):
        assert result == f"valor {REDACTED} fim"


@pytest.mark.parametrize(
    "line",
    [
        "tok=xuo_dev_aBcDeFgHiJkLmNoPqRsTuVw",
        "id_uo_prs_aBcDeFgHiJkLmNoPqRsTuVw",
        f"jwt=x{JWT}",
        "sBearer abcdef0123456789",
        "xAuthorization: Basic YWxhZGRpbjpvcGVuc2VzYW1l",
    ],
)
def test_a_token_glued_to_a_preceding_character_is_still_removed(line: str) -> None:
    for result in (redact_line(line), scrub_personal(line)):
        assert "abcdef0123456789" not in result
        assert "aBcDeFgHiJkLmNoPqRsTuVw" not in result
        assert "YWxhZGRpbjpvcGVuc2VzYW1l" not in result
        assert "c2lnbmF0dXJlMTIzNDU2" not in result
        assert REDACTED in result


@pytest.mark.parametrize(
    "line",
    [
        "xtoken=hunter2secret",
        "mypassword=hunter2secret",
        "xsecret: hunter2secret",
        "1api_key=hunter2secret",
    ],
)
def test_a_keyed_value_glued_to_a_preceding_word_is_still_removed(line: str) -> None:
    for result in (redact_line(line), scrub_personal(line)):
        assert "hunter2secret" not in result
        assert REDACTED in result
