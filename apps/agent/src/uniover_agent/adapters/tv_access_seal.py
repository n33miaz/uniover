"""The permission of a TV, sealed for one delivery (vectors in `contracts/tv/seal.v1.json`)."""

import re
from typing import Final

from cryptography.hazmat.primitives.asymmetric import ec

from uniover_agent.adapters.delivery_seal import DeliverySeal, Fields
from uniover_agent.core.tv.access import PhonePermission, phone_token_fits

PURPOSE: Final = "uniover-tv-access-v1"
# `fullmatch`: `$` would take a line break at the end.
_FIELDS: Final[Fields] = {
    "name": re.compile("UniOver Phone").fullmatch,
    "token": phone_token_fits,
    "device": re.compile("[0-9a-z-]{8,64}").fullmatch,
    "certificate": re.compile("[0-9a-f]{64}").fullmatch,
}


class SealKey(DeliverySeal):
    def __init__(
        self,
        agent_id: str,
        tv_id: str,
        transfer_id: str,
        private: ec.EllipticCurvePrivateKey | None = None,
    ) -> None:
        super().__init__(PURPOSE, (agent_id, tv_id, transfer_id), _FIELDS, private)

    def open(self, sealed: str) -> PhonePermission:
        return PhonePermission(**self.open_fields(sealed))
