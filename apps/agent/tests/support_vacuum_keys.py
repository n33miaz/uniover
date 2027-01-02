"""The phone and the robot of a delivery, faked. Every value here is invented."""

import json
from pathlib import Path
from typing import Final

from .support_tv_access import seal as seal_text

SEAL_FILE: Final = Path(__file__).resolve().parents[3] / "contracts" / "vacuum" / "seal.v1.json"
PURPOSE: Final = "uniover-vacuum-key-v1"
AGENT: Final = "pc-casa"
ROBOT: Final = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e01"
OTHER_ROBOT: Final = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e03"
FIRST: Final = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e02"
SECOND: Final = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e04"
CONTENT: Final = {
    "key": "Made-Up+Key#0001",
    "device": "madeupdevice00000001",
    "product": "madeupproduct",
    "version": "3.3",
    "address": "192.0.2.50",
}


def seal(  # noqa: PLR0913 - one for each authenticated value
    public_key: str,
    content: str | None = None,
    *,
    purpose: str = PURPOSE,
    agent: str = AGENT,
    robot: str = ROBOT,
    transfer: str = FIRST,
) -> str:
    """What the app does with the key of a robot."""
    text = json.dumps(CONTENT) if content is None else content
    return seal_text(public_key, text, purpose=purpose, agent=agent, tv=robot, transfer=transfer)
