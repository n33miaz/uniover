"""The TV's certificate is compared before a saved token is sent to it.

Samsung TVs present a certificate no public authority vouches for, so neither its chain nor its
name is checked. What is checked is that it is the one seen when somebody allowed UniOver on the
TV. The comparison and the WebSocket share one connection: a check on a connection of its own would
say nothing about who answers the next one.
"""

import hashlib
import hmac
import socket
import ssl
from collections.abc import Callable

import websocket
from samsungtvws.exceptions import UnauthorizedError

from uniover_agent.adapters.tv_samsung_steps import OpenSteps


class SamsungCertificateMismatch(UnauthorizedError):  # noqa: N818
    """The TV that answered is not known to be the one the token belongs to; nothing was sent."""


def same_certificate(remembered: str | None, seen: str) -> bool:
    return remembered is not None and hmac.compare_digest(remembered.lower(), seen.lower())


def open_samsung_tls(
    host: str, port: int, timeout: float | None, steps: OpenSteps | None = None
) -> tuple[ssl.SSLSocket, str]:
    """The encrypted connection, with nothing sent on it, and the SHA-256 of the certificate."""
    steps = steps or OpenSteps()
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    with steps.measure("tcp"):
        raw = socket.create_connection((host, port), timeout)
    try:
        for option in websocket.DEFAULT_SOCKET_OPTION:
            raw.setsockopt(*option)
        with steps.measure("tls"):
            secure = context.wrap_socket(raw, server_hostname=host)
    except BaseException:
        raw.close()
        raise
    certificate = secure.getpeercert(binary_form=True)
    if not certificate:
        secure.close()
        raise SamsungCertificateMismatch
    return secure, hashlib.sha256(certificate).hexdigest()


class SamsungPin:
    """The certificate remembered for the TV driven now, shared by its session and its pairing."""

    def __init__(
        self, remembered: str | None = None, *, first_use: Callable[[str], None] | None = None
    ) -> None:
        self.remembered = remembered
        # The certificate of the last connection the TV accepted.
        self.accepted: str | None = None
        # Set only for a token saved before certificates were remembered: it records the first one.
        self._first_use = first_use

    def confirm(self) -> str | None:
        """Somebody allowed UniOver on the TV: from now on only that certificate gets the token."""
        self.remembered = self.accepted
        return self.accepted

    def allows(self, seen: str) -> bool:
        """May the token go to the TV that showed `seen`? Unknown means no."""
        if self.remembered is None and self._first_use is not None:
            # Recorded before the token leaves: a failure here sends nothing.
            self._first_use(seen)
            self.remembered = seen
        return same_certificate(self.remembered, seen)
