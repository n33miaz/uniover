"""Higienização do registro antes de sair do PC: nenhum segredo sai pela manutenção remota.

A higienização vem **antes** de qualquer corte por tamanho: um segredo partido ao meio pelo corte
não casaria mais com os padrões e escaparia.
"""

import ipaddress
import re
from collections.abc import Iterable
from typing import Final

REDACTED: Final = "[removido]"
# Alfabeto do código curto de pareamento (sem vogais nem caracteres ambíguos).
_USER_CODE_ALPHABET: Final = "BCDFGHJKLMNPQRSTVWXZ2-9"
_MIN_KNOWN_SECRET_LENGTH: Final = 8

# Sem `\b` antes do começo: um segredo colado a um caractere de palavra (`tok=xuo_dev_...`,
# `id_uo_prs_...`) também sai; mascarar um pouco a mais é o lado seguro.
_BEARER = re.compile(r"(?i)bearer\s+[A-Za-z0-9._~+/=-]+")
# O cabeçalho inteiro: o esquema (`Basic`, `Bearer`, `Token`) e o valor vão juntos.
_AUTHORIZATION = re.compile(r"(?i)(authorization|proxy-authorization)\b([\"']?\s*[:=]\s*).*")
_JWT = re.compile(r"eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*")
_DEVICE_TOKEN = re.compile(r"uo_(?:dev|prs|pre)_[A-Za-z0-9_-]+")
# Sem limite de palavra antes do nome do campo: `mypassword=...` e `xtoken=...` também saem.
_KEYED = re.compile(
    r"(?i)"
    r"((?:access|refresh|id|device|api|auth|bearer|session|client)[_-]?(?:token|key|secret|code)"
    r"|token|password|passwd|pwd|senha|secret|credential|passkey|codigo|user[_-]?code|pairing[_-]?code)"
    r"([\"']?\s*[:=]\s*)"
    r"(?!\[removido\])"
    r"(\"[^\"]*\"|'[^']*'|[^\s&,;\"'}\]]+)"
)
# Código curto de pareamento solto no texto (ABCD-EFGH).
_USER_CODE = re.compile(
    rf"(?<![A-Za-z0-9-])[{_USER_CODE_ALPHABET}]{{4}}-[{_USER_CODE_ALPHABET}]{{4}}(?![A-Za-z0-9-])"
)
# `deviceCode` do pareamento: 32 bytes em base64url, sem preenchimento (43 caracteres).
_DEVICE_CODE = re.compile(r"(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])")


def _keep_key(match: re.Match[str]) -> str:
    """Mantém o nome do campo e o separador; só o valor some."""
    return f"{match.group(1)}{match.group(2)}{REDACTED}"


def redact_line(line: str, secrets: Iterable[str] = ()) -> str:
    """Troca por `[removido]` o que parece segredo; os `secrets` conhecidos saem por igualdade."""
    # Primeiro os valores exatos que o agente conhece: valem mesmo sem nenhuma palavra-chave perto.
    for secret in secrets:
        if len(secret) >= _MIN_KNOWN_SECRET_LENGTH:
            line = line.replace(secret, REDACTED)
    line = _AUTHORIZATION.sub(_keep_key, line)
    line = _BEARER.sub(f"Bearer {REDACTED}", line)
    line = _JWT.sub(REDACTED, line)
    line = _DEVICE_TOKEN.sub(REDACTED, line)
    line = _KEYED.sub(_keep_key, line)
    line = _USER_CODE.sub(REDACTED, line)
    return _DEVICE_CODE.sub(REDACTED, line)


def redact(lines: Iterable[str], secrets: Iterable[str] = ()) -> list[str]:
    known = [secret for secret in secrets if secret]
    return [redact_line(line, known) for line in lines]


# --- Dados pessoais: do diagnóstico sai só o necessário para entender a falha ------------------

PATH_MARK: Final = "<caminho>"
IP_MARK: Final = "<ip>"
MAC_MARK: Final = "<mac>"
EMAIL_MARK: Final = "<email>"
NAME_MARK: Final = "<nome>"
_MIN_NAME_LENGTH: Final = 3

# Caminho do Windows (`C:\Users\fulano\...`), de rede (`\\servidor\pasta`) e de usuário em Unix. O
# caminho inteiro some: ele quase sempre leva o nome do usuário ou do PC.
# Pastas podem ter espaço no nome (`C:\Users\Jane Doe\...`): as pastas do caminho consomem palavras
# separadas por um espaço enquanto houver barra adiante, e o fim leva as palavras até a primeira
# que termina em extensão ou, sem extensão (`C:\Users\Jane Doe`), até o delimitador seguinte (`:`,
# `,`, `;`, parêntese, aspas) ou o fim da linha. Sem isso o caminho parava no primeiro espaço e o
# resto do nome do usuário seguia para a API; engolir um pouco de texto a mais é o lado seguro.
_SEGMENT = r"[^\\/\s\"'<>|*?:,;()]"
_PATH_TAIL = (
    rf"(?:{_SEGMENT}+(?: {_SEGMENT}+)*[\\/])*"
    rf"(?:{_SEGMENT}+?(?: {_SEGMENT}+)*?\.[A-Za-z0-9]{{1,8}}(?![A-Za-z0-9])"
    rf"|(?:{_SEGMENT}+(?: {_SEGMENT}+)*)?)"
)
_WINDOWS_PATH = re.compile(rf"(?<![A-Za-z0-9])[A-Za-z]:[\\/]{_PATH_TAIL}")
_NETWORK_PATH = re.compile(rf"\\\\{_SEGMENT}+[\\/]{_PATH_TAIL}|\\\\{_SEGMENT}+")
_UNIX_HOME = re.compile(rf"(?<![A-Za-z0-9_.-])/(?:home|Users|root)/{_PATH_TAIL}")
_IPV4 = re.compile(
    r"(?<![0-9.])(?:25[0-5]|2[0-4][0-9]|1?[0-9]{1,2})(?:\.(?:25[0-5]|2[0-4][0-9]|1?[0-9]{1,2})){3}(?![0-9])"
)
_IPV6 = re.compile(r"(?<![0-9A-Fa-f:])(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}(?![0-9A-Fa-f:])")
_MAC = re.compile(r"(?<![0-9A-Fa-f])[0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5}(?![0-9A-Fa-f])")
_EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")


def scrub_personal(text: str, names: Iterable[str] = ()) -> str:
    """Tira de `text` segredos, caminhos, endereços de rede, e-mails e os `names` conhecidos.

    `names` são o nome do usuário do Windows e o do computador, que o agente conhece e que podem
    aparecer soltos em mensagens de erro de bibliotecas. Serve ao que vai para a API: o registro
    local continua inteiro.
    """
    text = redact_line(text)
    text = _WINDOWS_PATH.sub(PATH_MARK, text)
    text = _NETWORK_PATH.sub(PATH_MARK, text)
    text = _UNIX_HOME.sub(PATH_MARK, text)
    text = _EMAIL.sub(EMAIL_MARK, text)
    text = _MAC.sub(MAC_MARK, text)
    text = _IPV4.sub(IP_MARK, text)
    text = _IPV6.sub(IP_MARK, text)
    for name in names:
        if len(name) >= _MIN_NAME_LENGTH:
            text = re.sub(rf"(?i)(?<![A-Za-z0-9]){re.escape(name)}(?![A-Za-z0-9])", NAME_MARK, text)
    return text


# --- Trecho do registro enviado à manutenção remota --------------------------------------------
# Além dos segredos, saem os caminhos de perfil de usuário, os e-mails e os endereços IP. O resto
# (horários, outros caminhos) fica, para o trecho continuar servindo ao diagnóstico.

# Raiz de um perfil: com letra de unidade, em compartilhamento de rede, em caminho de dispositivo
# (`\Device\...\Users`), no formato do Git Bash e do WSL, ou no estilo Unix. A barra pode vir
# repetida: o `repr` de um erro de arquivo a dobra.
_PROFILE_ROOT = (
    r"(?:(?<![A-Za-z0-9])[A-Za-z]:[\\/]+(?i:users|documents and settings)"
    r"|(?<!\\)\\{2,}(?:[^\\/\s\"'<>|]+[\\/]+){1,3}?(?i:users)"
    r"|(?<!\\)\\+(?i:users)"
    r"|(?<![A-Za-z0-9_.-])(?:/mnt)?/[A-Za-z]/(?i:users)"
    r"|(?<![A-Za-z0-9_./-])/+(?:home|Users|root))[\\/]+"
)
# O nome do perfil e os arquivos podem ter espaço, apóstrofo, vírgula e parênteses. Entre aspas
# simples, usa a última aspa que pode fechar o caminho, pois até um apóstrofo seguido de espaço
# pode fazer parte do nome. Sem fechamento reconhecível, mascara até o fim da linha. Fora de
# aspas simples, para em aspas duplas, `:`, no próximo caminho com unidade ou no fim da linha.
_PROFILE_PATH = re.compile(
    rf"(?<='){_PROFILE_ROOT}(?:[^\r\n]*(?='(?![\w\\/]))|[^\r\n]*)"
    rf"|(?:{_PROFILE_ROOT})(?:(?![A-Za-z]:[\\/])[^\"<>|*?:\r\n])*"
)
# Aceita nome acentuado, apóstrofo e `%40` (endereço dentro de uma URL). A aspa que abre fica.
_EXCERPT_EMAIL = re.compile(
    r"(?<![\w.%+'-])('*)[\w.%+-][\w.%+'-]*(?:@|%40)(?:[\w-]+\.)+[^\W\d_][\w-]*[^\W_]"
)
# Só o candidato: quem decide é o `ipaddress`, para horário e MAC não passarem por endereço.
_IPV6_CANDIDATE = re.compile(r"[0-9A-Fa-f:.]+(?:%\w+)?")
_MIN_IPV6_COLONS: Final = 2


def _is_word(char: str) -> bool:
    return char.isalnum() or char == "_"


def _is_ipv6(text: str) -> bool:
    try:
        ipaddress.IPv6Address(text)
    except ValueError:
        return False
    return True


def _find_ipv6(text: str, after: str) -> str | None:
    """O endereço no começo do candidato, sem a porta ou a mensagem que vier colada."""
    # Pedaço de palavra (`std::abs`) não é endereço.
    if (not _is_word(after) or text.endswith(":")) and _is_ipv6(text):
        return text
    # O último campo pode ser uma porta ou o começo de uma mensagem como `:Connection`.
    address, _, suffix = text.rpartition(":")
    return address if suffix.isalnum() and _is_ipv6(address) else None


def _mask_ipv6(match: re.Match[str]) -> str:
    found = match.group(0)
    address = found.partition("%")[0]
    if address.count(":") < _MIN_IPV6_COLONS:
        return found
    # A pontuação em volta (`erro:`, ponto final, `:` antes da mensagem) não é do endereço.
    start = 1 if address.startswith(":") and not address.startswith("::") else 0
    core = address[start:].rstrip(".")
    if core.endswith(":") and not core.endswith("::"):
        core = core[:-1]
    line = match.string
    before = line[match.start() - 1 : match.start()] if start == 0 else ""
    after = line[match.end() : match.end() + 1]
    # Um rótulo que termina em a-f ou algarismo (`remote:`, `ipv6:`) gruda a última letra no
    # candidato, que pode até valer como endereço: o que vem depois do rótulo tem preferência.
    label, _, unlabelled = core.partition(":")
    target = _find_ipv6(unlabelled, after) if label and _is_word(before) else None
    if target:
        start, before = start + len(label) + 1, ""
    else:
        target = _find_ipv6(core, after)
    # Pedaço de palavra (`std::abs`) não é endereço.
    if target is None or (_is_word(before) and not target.startswith(":")):
        return found
    return f"{address[:start]}{IP_MARK}{address[start + len(target) :]}"


def _mask_excerpt_line(line: str) -> str:
    # IPv6 sai primeiro: o caminho para em `:` e levaria só o começo de um endereço que viesse
    # depois dele. E antes do IPv4, para `::ffff:192.0.2.1` sair inteiro.
    line = _IPV6_CANDIDATE.sub(_mask_ipv6, line)
    line = _PROFILE_PATH.sub(PATH_MARK, line)
    line = _EXCERPT_EMAIL.sub(rf"\1{EMAIL_MARK}", line)
    return _IPV4.sub(IP_MARK, line)


def redact_excerpt(lines: Iterable[str], secrets: Iterable[str] = ()) -> list[str]:
    """As linhas como podem ir para a API: sem segredos, perfis de usuário, e-mails e IPs.

    Os segredos saem primeiro, sobre a linha original: um caminho mascarado antes poderia levar a
    palavra que identifica o segredo. O registro local continua inteiro.
    """
    return [_mask_excerpt_line(line) for line in redact(lines, secrets)]
