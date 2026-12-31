"""Windows scratch benchmark. Run python -m tests.measure_signin NEW_DIRECTORY from apps/agent.

The first run uses a new source copy without application bytecode. The warm run reuses it.
Both use their own environment, a real launcher/supervisor/uv and a loopback API.
The clock origin substitutes for sign-in. Neither run evicts the Windows filesystem cache.
"""

import argparse
import asyncio
import hashlib
import json
import os
import shutil
import subprocess
import time
import uuid
from datetime import UTC, datetime
from pathlib import Path

from websockets.asyncio.server import ServerConnection, serve

from .support_job import ProcessJob
from .test_supervisor_guardrails import POWERSHELL

SOURCE = Path(__file__).resolve().parents[1]
UV = shutil.which("uv") or "uv"
STORE = """from keyring.backend import KeyringBackend
class Store(KeyringBackend):
    priority = 1
    def get_password(self, service, name):
        return "loopback-fixture"
    def set_password(self, service, name, value):
        pass
    def delete_password(self, service, name):
        pass
"""


def install(root: Path, source: Path = SOURCE) -> Path:
    root.mkdir(parents=True, exist_ok=False)
    base = root / "local" / "UniOver"
    app = base / "app"
    (app / "tools").mkdir(parents=True)
    shutil.copytree(source / "src", app / "src", ignore=shutil.ignore_patterns("__pycache__"))
    for name in ("pyproject.toml", "uv.lock", "README.md"):
        shutil.copyfile(source / name, app / name)
    shutil.copyfile(source / "tools/run-agent.ps1", app / "tools/run-agent.ps1")
    shutil.copyfile(source / "tools/launcher.ps1", base / "launcher.ps1")
    version = "a" * 40
    (app / ".version").write_text(version, encoding="ascii")
    runtime = base / "runtime"
    env = runtime / "venv"
    subprocess.run(  # noqa: S603 - fixed arguments, scratch folder
        [UV, "sync", "--project", str(app), "--no-dev", "--frozen", "--compile-bytecode"],
        env=os.environ | {"UV_PROJECT_ENVIRONMENT": str(env)},
        check=True,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    (env / "Lib/site-packages/benchmark_store.py").write_text(STORE, encoding="ascii")
    digest = hashlib.sha256((app / "uv.lock").read_bytes()).hexdigest().upper()
    (runtime / "env-ready.txt").write_text(f"{version}|{env}|{digest}", encoding="utf-8")
    return base


async def measure(base: Path, label: str) -> None:
    hello = asyncio.Event()

    async def receive(connection: ServerConnection) -> None:
        if json.loads(await connection.recv())["type"] == "agent.hello.v1":
            hello.set()
        await connection.wait_closed()

    async with serve(receive, "127.0.0.1", 0) as server:
        port = server.sockets[0].getsockname()[1]
        log = base / "logs/supervisor.log"
        offset = log.stat().st_size if log.exists() else 0
        env = {k: v for k, v in os.environ.items() if not k.startswith(("UNIOVER_", "PYTHON"))}
        root = base.parent.parent
        env.update(
            LOCALAPPDATA=str(base.parent),
            APPDATA=str(root / "roaming"),
            TMP=str(root),
            TEMP=str(root),
            UV_OFFLINE="1",
            UV_CACHE_DIR=str(root / "uv-cache"),
            UNIOVER_AGENT_ID=f"bench-{uuid.uuid4().hex[:12]}",
            UNIOVER_API_URL=f"http://127.0.0.1:{port}",
            UNIOVER_ALLOW_INSECURE="1",
            PYTHON_KEYRING_BACKEND="benchmark_store.Store",
            UNIOVER_BEACON_DISABLED="1",
            UNIOVER_PC_CONTROL="0",
            UNIOVER_SELF_CARE="0",
            UNIOVER_SUPERVISOR_LAP_SECONDS="120",
            UNIOVER_SUPERVISOR_LOGON_AT=datetime.now(UTC).isoformat(),
        )
        start = time.monotonic()
        child = subprocess.Popen(  # noqa: ASYNC220, S603 - scratch launcher in a private job
            [
                str(POWERSHELL),
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(base / "launcher.ps1"),
            ],
            env=env,
            cwd=root,
            creationflags=subprocess.CREATE_NO_WINDOW,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        job = ProcessJob(child.pid)
        try:
            (root / "launcher.pid").write_text(str(child.pid), encoding="ascii")
            async with asyncio.timeout(90):
                await hello.wait()
                received = time.monotonic() - start
                while True:
                    with log.open("rb") as stream:
                        stream.seek(offset)
                        lines = stream.read().decode("utf-8", errors="replace").splitlines()
                    line = next((s for s in lines if "partida: " in s), None)
                    if line:
                        print(f"{label} hello_s={received:.3f} {line.split('partida: ')[1]}")
                        break
                    await asyncio.sleep(0.1)
        finally:
            job.end()
            child.wait(timeout=10)


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--source", type=Path, default=SOURCE, help="another apps/agent to compare")
    chosen = parser.parse_args()
    base = install(chosen.directory.resolve(), chosen.source.resolve())
    for label in ("fresh_source", "warm"):
        await measure(base, label)


if __name__ == "__main__":
    asyncio.run(main())
