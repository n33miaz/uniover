"""Comandos fixos do TV Livre no shell da TV e a leitura das saídas deles."""

import re
from typing import Final

PACKAGE: Final = "br.uniover.launcher"
HOME_COMPONENT: Final = f"{PACKAGE}/.HomeActivity"
SLEEP_COMPONENT: Final = f"{PACKAGE}/.SleepActivity"
FILES_DIR: Final = f"/sdcard/Android/data/{PACKAGE}/files"

_COMPONENT: Final = re.compile(
    r"[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+/\.?[A-Za-z0-9_.$]+"
)
_VERSION_NAME: Final = re.compile(r"versionName=(\S{1,40})")
_DIGITS: Final = re.compile(r"\d{1,3}")
_PID: Final = re.compile(r"\d+")
_OWNER_OF_COMPONENT: Final = re.compile(r"([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+)/")
_HOME_ROLE_HOLDER: Final = re.compile(
    r"name=android\.app\.role\.HOME\s+holders=([A-Za-z][A-Za-z0-9_.]+)"
)
_LAUNCHER_LEVEL: Final = re.compile(r'result=\d+, data="level=(\d{1,2})"')
# O app da frente: o pacote da atividade retomada (`ActivityRecord{hash u0 pacote/.Atividade t12}`).
_RESUMED_PACKAGE: Final = re.compile(
    r"ResumedActivity[:=]\s*ActivityRecord\{\S+ u\d+ "
    r"([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+)/"
)
_FOREGROUND: Final = 'dumpsys activity activities | grep -E "ResumedActivity"'
_MAIN: Final = "-a android.intent.action.MAIN"
_HOME_CATEGORY: Final = "-c android.intent.category.HOME"
_RESOLVE_HOME: Final = f"cmd package resolve-activity --brief {_MAIN} {_HOME_CATEGORY}"
_QUERY_HOME: Final = f"cmd package query-activities --brief {_MAIN} {_HOME_CATEGORY}"
_OPEN_LAUNCHER: Final = f"am start -n {HOME_COMPONENT}"
_BROADCAST: Final = (
    f"am broadcast -n {PACKAGE}/.ConfigReceiver -a {PACKAGE}.action.APPLY_CONFIG --es config_b64 "
)
_QUERY_LEVEL: Final = f"am broadcast -n {PACKAGE}/.ConfigReceiver -a {PACKAGE}.action.QUERY"
SLEEP_MINUTES_EXTRA: Final = f"{PACKAGE}.extra.MAX_MINUTES"


def _package_of(component: str) -> str:
    return component.split("/", 1)[0]


def _components(text: str) -> list[str]:
    """Os componentes `pacote/Atividade` de uma saída, na ordem e sem repetir."""
    found: list[str] = []
    for line in text.splitlines():
        candidate = line.strip()
        if _COMPONENT.fullmatch(candidate) and candidate not in found:
            found.append(candidate)
    return found
