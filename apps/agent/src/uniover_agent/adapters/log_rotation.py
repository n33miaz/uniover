"""Rodízio do registro que não perde linhas quando o arquivo está preso.

No Windows um arquivo aberto por outro descritor (outro processo, a leitura do fim do registro, o
antivírus) não pode ser renomeado, e o `RotatingFileHandler` da biblioteca descarta então cada
registro. Aqui o rodízio que falha segue gravando no mesmo arquivo e volta a tentar depois; se o
arquivo chegar ao teto, o conteúdo é copiado para `.1` e o arquivo é esvaziado no lugar, o que não
exige renomear. Sem uma cópia completa o arquivo não é esvaziado: a gravação segue e a cópia é
tentada de novo. Só no teto absoluto ele é esvaziado sem cópia, para não encher o disco.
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
# With no complete copy, the file is emptied only at this size, so it never grows without bound.
ABSOLUTE_LIMIT_FACTOR: Final = 2 * HARD_LIMIT_FACTOR


class ResilientRotatingFileHandler(RotatingFileHandler):
    _retry_at = 0.0
    _copy_failed = False

    def shouldRollover(self, record: logging.LogRecord) -> bool:  # noqa: N802 - nome da biblioteca
        if not super().shouldRollover(record):
            return False
        if time.monotonic() >= self._retry_at:
            return True
        # After a failed copy, only the absolute ceiling does not wait for the next attempt.
        factor = ABSOLUTE_LIMIT_FACTOR if self._copy_failed else HARD_LIMIT_FACTOR
        return self._reached(factor)

    def doRollover(self) -> None:  # noqa: N802 - nome da biblioteca
        if self.stream:
            self.stream.close()
            self.stream = None
        try:
            rotated = self._rotate()
        except OSError:
            rotated = False
        if rotated:
            self._copy_failed = False
        else:
            self._retry_at = time.monotonic() + RETRY_SECONDS
            if self._reached(HARD_LIMIT_FACTOR):
                self._copy_failed = not self._copy()
                if not self._copy_failed or self._reached(ABSOLUTE_LIMIT_FACTOR):
                    self._empty()
        self.stream = self._open()

    def _reached(self, factor: int) -> bool:
        try:
            return os.path.getsize(self.baseFilename) >= self.maxBytes * factor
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

    def _copy(self) -> bool:
        """Copies the file to `.1`; `False` leaves the former `.1` untouched."""
        # A name apart first: a copy cut in the middle must not take the place of a good `.1`.
        partial = f"{self.baseFilename}.copying"
        try:
            shutil.copyfile(self.baseFilename, partial)
            with contextlib.suppress(OSError):
                self._shift_backups()
            os.replace(partial, f"{self.baseFilename}.1")
        except OSError:
            with contextlib.suppress(OSError):
                os.remove(partial)
            return False
        return True

    def _empty(self) -> None:
        with contextlib.suppress(OSError), open(self.baseFilename, "w", encoding="utf-8"):
            pass
