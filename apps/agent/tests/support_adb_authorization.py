"""Bordas e erros do módulo `adb_authorization` que os testes do canal ADB não exercitam.

Aqui só entram unidades puras (sem `adb` falso, sem rede): classificação de chave, leitura
defensiva do arquivo de estado, cópias de chave, e cada ramo das perguntas de identidade da TV.
"""

import json
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.adb_authorization import (
    GRANTED,
    KEY_FILE,
    STATE_FILE,
    AdbAuthorization,
    AdbKeys,
    key_fingerprint,
)

ENDPOINT = "192.168.1.6:5555"
OTHER_ENDPOINT = "192.168.1.9:5555"
MAC = "aa:bb:cc:dd:ee:01"
OTHER_MAC = "aa:bb:cc:dd:ee:02"


def pem(body: str = "abc") -> bytes:
    """Uma chave PEM inteira (conteúdo de mentira, só o formato importa)."""
    return f"-----BEGIN PRIVATE KEY-----\n{body}\n-----END PRIVATE KEY-----\n".encode()


class Setup:
    """Pastas isoladas e uma fábrica de `AdbAuthorization` sobre elas."""

    def __init__(self, root: Path) -> None:
        self.android = root / "android"
        self.backup = root / "backup"
        self.state = root / "state"
        self.android.mkdir()
        self.clock = 1000.0
        self.keys = AdbKeys(self.backup, self.android)

    def write_key(self, data: bytes) -> str | None:
        (self.android / KEY_FILE).write_bytes(data)
        return key_fingerprint(data)

    def auth(self, endpoint: str = ENDPOINT) -> AdbAuthorization:
        return AdbAuthorization(self.state, self.keys, endpoint, wall_clock=lambda: self.clock)

    def write_state(self, **fields: Any) -> None:
        self.state.mkdir(exist_ok=True)
        (self.state / STATE_FILE).write_text(json.dumps(fields), encoding="utf-8")


def make_setup(root: Path) -> Setup:
    return Setup(root)


@pytest.fixture
def setup(tmp_path: Path) -> Setup:
    return make_setup(tmp_path)


def granted_record(setup: Setup, **overrides: Any) -> AdbAuthorization:
    """Uma permissão `granted` gravada para a chave de agora, neste endereço, com MAC anotado."""
    fingerprint = setup.write_key(pem())
    fields: dict[str, Any] = {
        "state": GRANTED,
        "fingerprint": fingerprint,
        "endpoint": ENDPOINT,
        "mac": MAC,
    }
    fields.update(overrides)
    setup.write_state(**fields)
    return setup.auth()
