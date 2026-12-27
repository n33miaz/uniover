"""A chave `adbkey` do usuário e as cópias dela na pasta de instalação (ver `adb_authorization`)."""

import hashlib
import logging
import os
import secrets
import shutil
from pathlib import Path
from typing import Final

from uniover_agent.adapters.tv_pairing import TvPairingError, prepare_private_dir

_log = logging.getLogger(__name__)

KEY_FILE: Final = "adbkey"
PUBLIC_KEY_FILE: Final = "adbkey.pub"
FINGERPRINT_LENGTH: Final = 16
_PEM_BEGIN: Final = b"-----BEGIN"
_PEM_END: Final = b"-----END"
KEY_VALID: Final = "valid"
KEY_BROKEN: Final = "broken"
KEY_UNKNOWN: Final = "unknown"
_BOM: Final = b"\xef\xbb\xbf"


def default_android_dir() -> Path:
    """A pasta `.android` do usuário, onde o `adb` guarda a chave."""
    return Path.home() / ".android"


def classify_key(data: bytes) -> str:
    """`valid` (PEM inteiro), `broken` (vazia ou truncada: começa e não termina) ou `unknown`.

    Só a `broken` pode ser posta de lado e substituída pela cópia. A `unknown` (outro formato, algo
    que este código não reconhece) é do usuário: não se toca nela nem se registra nada em nome dela.
    """
    text = data.lstrip(_BOM + b" \t\r\n")
    if not text.strip():
        return KEY_BROKEN
    if text.startswith(_PEM_BEGIN):
        return KEY_VALID if _PEM_END in text else KEY_BROKEN
    return KEY_UNKNOWN


def key_fingerprint(data: bytes) -> str | None:
    """Resumo curto de uma chave válida; `None` para vazia, truncada ou de formato desconhecido."""
    if classify_key(data) != KEY_VALID:
        return None
    return hashlib.sha256(data).hexdigest()[:FINGERPRINT_LENGTH]


class AdbKeys:
    """A chave do `adb` do usuário e as cópias guardadas na pasta de instalação."""

    def __init__(self, backup_dir: Path, android_dir: Path | None = None) -> None:
        self._backup = backup_dir
        self._android = android_dir if android_dir is not None else default_android_dir()

    @property
    def key_path(self) -> Path:
        return self._android / KEY_FILE

    def fingerprint(self) -> str | None:
        """Resumo da chave em uso, ou `None` se ela não existe ou não está inteira."""
        try:
            return key_fingerprint(self.key_path.read_bytes())
        except OSError:
            return None

    def backups(self) -> list[str]:
        """Resumos das cópias que conferem, da mais nova para a mais velha."""
        try:
            entries = [entry for entry in self._backup.iterdir() if entry.is_dir()]
        except OSError:
            return []
        entries.sort(key=_mtime, reverse=True)
        return [entry.name for entry in entries if self._backup_is_valid(entry.name)]

    def _backup_is_valid(self, fingerprint: str) -> bool:
        try:
            return (
                key_fingerprint((self._backup / fingerprint / KEY_FILE).read_bytes()) == fingerprint
            )
        except OSError:
            return False

    def restore_if_missing(self, prefer: str | None = None) -> bool:
        """Devolve uma cópia que confere se o `adbkey` sumiu ou está inválido.

        Prefere a cópia da chave registrada. Uma chave **válida** nunca é tocada; uma inválida
        (truncada) é posta de lado (`adbkey.invalido`) antes de a cópia voltar.
        """
        try:
            current = self.key_path.read_bytes() if self.key_path.exists() else b""
        except OSError:
            return False
        if classify_key(current) != KEY_BROKEN:
            return False  # válida, ou de um formato que não é nosso: não se toca
        candidates = self.backups()
        if not candidates:
            return False
        chosen = prefer if prefer in candidates else candidates[0]
        try:
            self._android.mkdir(parents=True, exist_ok=True)
            if self.key_path.exists():
                os.replace(self.key_path, self._android / (KEY_FILE + ".invalido"))
            for name in (KEY_FILE, PUBLIC_KEY_FILE):
                source = self._backup / chosen / name
                if source.is_file():
                    shutil.copyfile(source, self._android / name)
                elif name == PUBLIC_KEY_FILE:
                    # Cópia sem `.pub`: o que está ao lado era de outra chave (o `adb` deriva a
                    # pública da privada, mas outras ferramentas leriam a errada).
                    (self._android / name).unlink(missing_ok=True)
        except OSError as exc:
            _log.warning("não consegui devolver a chave do ADB guardada (%s)", type(exc).__name__)
            return False
        _log.info("a chave do ADB estava ausente ou inválida; a cópia %s foi devolvida", chosen[:8])
        return True

    def back_up(self, expected: str) -> bool:
        """Guarda a chave de agora em `<resumo>/`, só se ainda é a `expected` (sem troca no meio).

        Seguro com vários processos ao mesmo tempo: escreve numa pasta provisória **própria** (pid
        e sufixo aleatório), confere o resumo da cópia e só a põe no lugar se o destino não existe
        (`os.rename` não substitui pasta cheia). Cópia que confere nunca é apagada nem substituída;
        uma que não confere (truncada) é posta de lado, não apagada. `True` se esta chamada gravou.
        """
        if self.fingerprint() != expected or expected in self.backups():
            return False
        target = self._backup / expected
        unique = f"{os.getpid()}-{secrets.token_hex(4)}"
        scratch = self._backup / f".novo-{expected}-{unique}"
        try:
            if not self._backup.is_dir():
                prepare_private_dir(self._backup)
            scratch.mkdir()
            for name in (KEY_FILE, PUBLIC_KEY_FILE):
                source = self._android / name
                if source.is_file():
                    shutil.copyfile(source, scratch / name)
            if key_fingerprint((scratch / KEY_FILE).read_bytes()) != expected:
                shutil.rmtree(scratch, ignore_errors=True)
                return False  # a chave mudou durante a cópia
            if target.exists():
                if expected in self.backups():
                    shutil.rmtree(scratch, ignore_errors=True)
                    return False  # outro processo já guardou uma cópia que confere
                os.replace(target, self._backup / f".ruim-{expected}-{unique}")
            os.rename(scratch, target)
        except (OSError, TvPairingError) as exc:
            shutil.rmtree(scratch, ignore_errors=True)
            # Perder a corrida para outro processo não é falha: a cópia dele já confere.
            return False if expected in self.backups() else self._warn_backup(exc)
        return True

    @staticmethod
    def _warn_backup(exc: BaseException) -> bool:
        _log.warning("não consegui guardar a chave do ADB (%s)", type(exc).__name__)
        return False


def _mtime(path: Path) -> float:
    try:
        return path.stat().st_mtime
    except OSError:
        return 0.0
