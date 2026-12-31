"""Rodízio do registro que não perde linhas quando o arquivo está preso.

No Windows um arquivo aberto por outro descritor (outro processo, a leitura do fim do registro, o
antivírus) não pode ser renomeado, e o `RotatingFileHandler` da biblioteca descarta então cada
registro. Aqui o rodízio que falha segue gravando no mesmo arquivo e volta a tentar depois; se o
arquivo chegar ao teto, o conteúdo é copiado para `.1` e o arquivo é esvaziado no lugar, o que não
exige renomear.
"""

import contextlib
import logging
import os
import shutil
import time
from logging.handlers import RotatingFileHandler
from typing import Final

RETRY_SECONDS: Final = 60.0
# Teto de um arquivo que não se deixa renomear, em múltiplos do limite do rodízio.
HARD_LIMIT_FACTOR: Final = 4


class ResilientRotatingFileHandler(RotatingFileHandler):
    _retry_at = 0.0

    def shouldRollover(self, record: logging.LogRecord) -> bool:  # noqa: N802 - nome da biblioteca
        if not super().shouldRollover(record):
            return False
        return time.monotonic() >= self._retry_at or self._over_hard_limit()

    def doRollover(self) -> None:  # noqa: N802 - nome da biblioteca
        if self.stream:
            self.stream.close()
            self.stream = None
        try:
            rotated = self._rotate()
        except OSError:
            rotated = False
        if not rotated:
            self._retry_at = time.monotonic() + RETRY_SECONDS
            if self._over_hard_limit():
                self._copy_and_empty()
        self.stream = self._open()

    def _over_hard_limit(self) -> bool:
        try:
            return os.path.getsize(self.baseFilename) >= self.maxBytes * HARD_LIMIT_FACTOR
        except OSError:
            return False

    def _rotate(self) -> bool:
        # O arquivo atual sai primeiro, para um nome à parte: se estiver preso, as cópias antigas
        # ficam como estavam.
        pending = f"{self.baseFilename}.rotating"
        if os.path.exists(pending) and not self._store(pending):
            return False
        os.replace(self.baseFilename, pending)
        self._store(pending)
        return True

    def _shift_backups(self) -> None:
        for index in range(self.backupCount - 1, 0, -1):
            source = f"{self.baseFilename}.{index}"
            if os.path.exists(source):
                os.replace(source, f"{self.baseFilename}.{index + 1}")

    def _store(self, pending: str) -> bool:
        """Põe `pending` como a cópia `.1`; `False` se uma cópia estiver presa."""
        try:
            self._shift_backups()
            os.replace(pending, f"{self.baseFilename}.1")
        except OSError:
            return False
        return True

    def _copy_and_empty(self) -> None:
        with contextlib.suppress(OSError):
            self._shift_backups()
        with contextlib.suppress(OSError):
            shutil.copyfile(self.baseFilename, f"{self.baseFilename}.1")
        # Sem a cópia (disco cheio), perde-se o mais antigo, não o que ainda vai ser registrado.
        with contextlib.suppress(OSError), open(self.baseFilename, "w", encoding="utf-8"):
            pass
