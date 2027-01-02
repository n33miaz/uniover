"""The key of a robot vacuum, sealed for one delivery: `contracts/vacuum/seal.v1.json`."""

from typing import Final

from cryptography.hazmat.primitives.asymmetric import ec

from uniover_agent.adapters.delivery_seal import DeliverySeal, Fields
from uniover_agent.ports.vacuum import VacuumRobot

PURPOSE: Final = "uniover-vacuum-key-v1"
# Any text that is not empty: the robot itself says if it serves, before it is kept.
_FIELDS: Final[Fields] = dict.fromkeys(("key", "device", "product", "version", "address"), bool)


class SealKey(DeliverySeal):
    def __init__(
        self,
        agent_id: str,
        robot_id: str,
        transfer_id: str,
        private: ec.EllipticCurvePrivateKey | None = None,
    ) -> None:
        super().__init__(PURPOSE, (agent_id, robot_id, transfer_id), _FIELDS, private)

    def open(self, sealed: str) -> VacuumRobot:
        return VacuumRobot(**self.open_fields(sealed))
