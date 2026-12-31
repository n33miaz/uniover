"""O que a bandeja e a partida do `run` não carregam (a lista fica só aqui) e como conferir."""

import json
import os
import subprocess
import sys
from pathlib import Path

# O que só a conexão, a TV, o cofre e a atualização usam.
NOT_IN_TRAY = (
    "httpx",
    "cryptography",
    "keyring",
    "zeroconf",
    "samsungtvws",
    "androidtvremote2",
    "websockets",
    "aiortc",
    "requests",
    "jsonschema",
    "referencing",
    "uniover_agent.adapters.self_update",
    "uniover_agent.care_setup",
    "uniover_agent.composition.connection",
    "uniover_agent.composition.maintenance",
    "uniover_agent.composition.pairing",
    "uniover_agent.composition.pc",
    "uniover_agent.composition.tv",
    "uniover_agent.contracts.envelope",
    "uniover_agent.contracts.registry",
    "uniover_agent.core.connection",
    "uniover_agent.core.envelope_gate",
    "uniover_agent.core.pc.direct",
    "uniover_agent.core.tv.cleanup",
    "uniover_agent.core.tv.session",
    # O ícone de reserva: só quando o host visual não abre.
    "PIL",
    "pystray",
    "uniover_agent.adapters.tray_icon",
)

# O que só alguns comandos do `run` usam: WebRTC (aquecido depois do primeiro `hello`), imagem
# (foto da TV Livre), QR do pareamento, procura de TV por mDNS e todos os modelos de uma vez.
NOT_AT_RUN_START = (
    "PIL",
    "aiortc",
    "pystray",
    "segno",
    "uniover_agent.adapters.tray",
    "uniover_agent.contracts.registry",
    "uniover_agent.contracts.tv_cleanup_result_v1",
    "uniover_agent.contracts.tv_livre_photo_v1",
    "zeroconf",
)


def loaded_modules(script: str, tmp_path: Path) -> set[str]:
    """Os módulos que `script` lista (JSON na última linha) num interpretador novo."""
    env = {
        **os.environ,
        "LOCALAPPDATA": str(tmp_path / "localappdata"),
        "UNIOVER_HOME": str(tmp_path / "home"),
        "UNIOVER_CONFIG_FILE": str(tmp_path / "agent.toml"),
        "UNIOVER_UPDATE_DRILL": "1",
        # O que é lido abaixo: sem isto o Windows escreve na página de códigos dele.
        "PYTHONIOENCODING": "utf-8",
    }
    env.pop("UNIOVER_TRAY_NATIVE", None)
    done = subprocess.run(  # noqa: S603 - o próprio interpretador dos testes
        [sys.executable, "-c", script],
        capture_output=True,
        text=True,
        encoding="utf-8",
        env=env,
        cwd=tmp_path,
        timeout=120,
        check=False,
    )
    assert done.returncode == 0, done.stderr[-2000:]
    loaded: list[str] = json.loads(done.stdout.strip().splitlines()[-1])
    return set(loaded)
