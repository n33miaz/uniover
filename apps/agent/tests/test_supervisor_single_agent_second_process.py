"""O executável do agente de verdade, num segundo processo, sai limpo com o código de "já roda"."""

import os
import subprocess
import sys
from pathlib import Path

from uniover_agent.adapters.installation import HOME_ENV
from uniover_agent.adapters.single_instance import ALREADY_RUNNING_MESSAGE, EXIT_ALREADY_RUNNING

from .test_single_instance_and_connection_trace import start_holder, stop


def test_a_second_agent_process_exits_cleanly_with_its_own_code(tmp_path: Path) -> None:
    """O executável de verdade, num processo à parte: com a trava de outro, sai com 5 e avisa."""
    base = tmp_path / "UniOver"
    holder = start_holder(base)
    try:
        second = subprocess.run(
            [
                sys.executable,
                "-c",
                "import sys; from uniover_agent.main import main; sys.exit(main(['run']))",
            ],
            env=os.environ | {HOME_ENV: str(base), "PYTHONIOENCODING": "utf-8"},
            capture_output=True,
            encoding="utf-8",
            check=False,
            timeout=120,
        )
    finally:
        stop(holder)
    assert second.returncode == EXIT_ALREADY_RUNNING, second.stderr
    assert ALREADY_RUNNING_MESSAGE in second.stderr
    assert "Traceback" not in second.stderr
    # Saiu antes de tocar em qualquer coisa do primeiro.
    assert not (base / "config").exists()
    assert not (base / "runtime" / "diagnostics.jsonl").exists()
