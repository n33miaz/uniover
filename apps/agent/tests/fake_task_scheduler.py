"""Pytest plugin: PowerShell answers from a fake Task Scheduler, so nothing real is registered.

The first registration succeeds and then the client times out, which is how a test gets
interrupted right after Windows has accepted the task.
"""

import json
import os
import re
import subprocess
from pathlib import Path
from typing import Any


def pytest_configure() -> None:
    state = Path(os.environ["UNIOVER_FAKE_SCHEDULER"])
    tasks: dict[str, str] = {}
    registrations: list[str] = []
    real_run = subprocess.run

    def run(args: Any, *rest: Any, **kwargs: Any) -> Any:
        if Path(str(args[0])).name.lower() != "powershell.exe":
            return real_run(args, *rest, **kwargs)
        command = str(args[-1])
        match = re.search(r"-TaskName (?:'([^']+)'|\$env:UNIOVER_TEST_TASK)", command)
        name = (match[1] or kwargs["env"]["UNIOVER_TEST_TASK"]) if match else ""
        registering = re.search(r"\bRegister-ScheduledTask", command) is not None
        if registering:
            tasks[name] = command
            registrations.append(command)
        elif "Unregister-ScheduledTask" in command:
            tasks.pop(name, None)
        state.write_text(
            json.dumps({"left": sorted(tasks), "registrations": registrations}), encoding="utf-8"
        )
        if registering and len(registrations) == 1:
            raise subprocess.TimeoutExpired(args, 120)
        answer = "present" if name in tasks else "absent"
        return subprocess.CompletedProcess(args, 0, answer, "")

    subprocess.run = run
