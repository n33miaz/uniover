"""A hung test ends the run with its own name after the limit instead of hanging it."""

import os
import subprocess
import sys
import textwrap
from pathlib import Path

AGENT_DIR = Path(__file__).resolve().parent.parent


def test_hung_test_fails_with_its_name(tmp_path: Path) -> None:
    (tmp_path / "test_sleeper.py").write_text(
        textwrap.dedent(
            """
            import time

            def test_sleeps_past_the_limit():
                time.sleep(60)
            """
        ),
        encoding="utf-8",
    )
    (tmp_path / "pytest.ini").write_text("[pytest]\n", encoding="utf-8")
    env = {**os.environ, "UNIOVER_TEST_TIMEOUT": "1", "PYTHONPATH": str(AGENT_DIR / "src")}
    result = subprocess.run(  # noqa: S603 - fixed argv, no untrusted input
        [
            sys.executable,
            "-m",
            "pytest",
            "-p",
            "tests.conftest",
            "-p",
            "no:cacheprovider",
            "-c",
            str(tmp_path / "pytest.ini"),
            "--rootdir",
            str(tmp_path),
            str(tmp_path / "test_sleeper.py"),
        ],
        check=False,
        cwd=AGENT_DIR,
        env=env,
        capture_output=True,
        text=True,
        timeout=180,
    )
    output = result.stdout + result.stderr
    assert result.returncode != 0
    assert "test_sleeps_past_the_limit" in output
    assert "timed out after 1s" in output
