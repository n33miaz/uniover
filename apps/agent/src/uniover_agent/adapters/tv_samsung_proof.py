"""One connection that proves on a Samsung TV the permission it gave to the phone (ADR 0062).

The TV is checked before the token leaves: the id by its REST, and the certificate on the very
connection that carries the token. Nothing here tries again, and nothing the TV says is logged.
"""

import asyncio
import contextlib
import logging
import ssl
from typing import Any, Final, NamedTuple

from samsungtvws.exceptions import UnauthorizedError

from uniover_agent.adapters.tv_discovery import samsung_identity
from uniover_agent.adapters.tv_samsung import (
    SAMSUNG_PORT,
    SAMSUNG_TIMEOUT_SECONDS,
    fetch_samsung_info,
    power_mode_from_info,
)
from uniover_agent.adapters.tv_samsung_pin import SamsungCertificateMismatch, SamsungPin
from uniover_agent.adapters.tv_samsung_ws import _SamsungTvWs
from uniover_agent.core.tv.access import (
    FAILED,
    OK,
    PHONE_PERMISSION_REFUSED,
    PhonePermission,
    phone_token_fits,
)
from uniover_agent.core.tv.locator import TvIdentity, TvKnown, normalize_id
from uniover_agent.core.tv.pairing import TV_UNREACHABLE_CODE
from uniover_agent.core.tv.permission import TV_STANDBY_CODE
from uniover_agent.core.tv.question_target import TV_NOT_SELECTED

_log = logging.getLogger(__name__)

# The whole opening; each of its steps has the time of the socket.
PROOF_SECONDS: Final = 11.0
CLOSE_SECONDS: Final = 3.0


class Proof(NamedTuple):
    code: str
    # Both only when the TV answered about the token.
    identity: TvIdentity | None = None
    token: str | None = None

    def __repr__(self) -> str:
        return f"Proof({self.code})"


class _ProofWs(_SamsungTvWs):
    # The token may be on its way: from here on, "nothing was sent" is no longer true.
    written = False

    def _checked_socket(self, pin: SamsungPin) -> ssl.SSLSocket:
        secure = super()._checked_socket(pin)
        # In this order, and the opposite one in `give_up`: a token never leaves after an answer
        # that says it did not.
        self.written = True
        if self._abandoned:
            secure.close()
            raise ConnectionAbortedError
        return secure

    def give_up(self) -> bool:
        """Nothing more is written; was the token already on its way?"""
        self._abandoned = True
        return self.written

    def _websocket_event(self, event: str, response: dict[str, Any]) -> None:
        """What the TV says may carry the token: the library would log it."""

    def _check_for_token(self, response: dict[str, Any]) -> None:
        data = response.get("data")
        token = data.get("token") if isinstance(data, dict) else None
        if phone_token_fits(token):
            self.token = token


def _unfit(info: dict[str, Any] | None, permission: PhonePermission, known: TvKnown) -> str | None:
    """Why the token may not go to what answers at the address; `None` when it may."""
    if info is None:
        return TV_UNREACHABLE_CODE
    identity = samsung_identity(info)
    if (
        identity is None
        or normalize_id(permission.device) not in map(normalize_id, identity.ids)
        or known.conflicts(identity)
    ):
        return TV_NOT_SELECTED
    return TV_STANDBY_CODE if power_mode_from_info(info) is not None else None


async def prove_phone_permission(host: str, permission: PhonePermission, known: TvKnown) -> Proof:
    """Run with the session closed. `known` is the TV this PC is configured to drive."""
    info = await fetch_samsung_info(host)
    if (code := _unfit(info, permission, known)) is not None:
        return Proof(code)
    identity = samsung_identity(info)
    client = _ProofWs(
        host,
        token=permission.token,
        port=SAMSUNG_PORT,
        timeout=SAMSUNG_TIMEOUT_SECONDS,
        name=permission.name,
    )
    client.pin = SamsungPin(permission.certificate)
    try:
        async with asyncio.timeout(PROOF_SECONDS):
            await asyncio.to_thread(client.open)
        return Proof(OK, identity, client.token)
    except SamsungCertificateMismatch:
        return Proof(TV_NOT_SELECTED)
    except UnauthorizedError:
        return Proof(PHONE_PERMISSION_REFUSED, identity, permission.token)
    except Exception as exc:
        sent = client.give_up()
        _log.info("a TV não confirmou a permissão do celular (%s)", type(exc).__name__)
        return Proof(FAILED if sent else TV_UNREACHABLE_CODE)
    finally:
        client.give_up()
        with contextlib.suppress(Exception):
            await asyncio.wait_for(asyncio.to_thread(client.close), CLOSE_SECONDS)
