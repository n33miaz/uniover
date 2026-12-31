"""The key exchange that the agent offers to the API, against a real TLS server on loopback."""

import asyncio
import datetime
import socket
import ssl
import threading
from collections.abc import Iterator
from contextlib import contextmanager

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
from OpenSSL import SSL

from uniover_agent.adapters.ssl_contexts import SslContexts

HYBRID = "X25519MLKEM768"
CLASSICAL = "X25519"
TIMEOUT_SECONDS = 10


def _certificate() -> tuple[ec.EllipticCurvePrivateKey, x509.Certificate]:
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "localhost")])
    now = datetime.datetime.now(datetime.UTC)
    usage = x509.KeyUsage(
        digital_signature=True,
        key_cert_sign=True,
        content_commitment=False,
        key_encipherment=False,
        data_encipherment=False,
        key_agreement=False,
        crl_sign=False,
        encipher_only=False,
        decipher_only=False,
    )
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(days=1))
        .not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .add_extension(usage, critical=True)
        .add_extension(x509.SubjectAlternativeName([x509.DNSName("localhost")]), critical=False)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .sign(key, hashes.SHA256())
    )
    return key, certificate


@contextmanager
def _server(group: str) -> Iterator[tuple[int, str]]:
    """Answers one connection with the name of the negotiated group, and accepts only `group`."""
    key, certificate = _certificate()
    context = SSL.Context(SSL.TLS_SERVER_METHOD)
    context.use_privatekey(key)
    context.use_certificate(certificate)
    # The `ssl` module cannot choose a hybrid group before Python 3.15.
    accepted = SSL._lib.SSL_CTX_set1_curves_list(  # type: ignore[attr-defined]
        context._context, group.encode()
    )
    assert accepted == 1, f"the test server does not know {group}"

    listener = socket.create_server(("127.0.0.1", 0))
    listener.settimeout(TIMEOUT_SECONDS)

    def answer() -> None:
        try:
            raw, _ = listener.accept()
        except OSError:
            return
        with raw:
            connection = SSL.Connection(context, raw)
            connection.set_accept_state()
            try:
                connection.do_handshake()
                connection.sendall((connection.get_group_name() or "unknown").encode())
                connection.shutdown()
            except SSL.Error:
                return  # The client sees the refusal, and it is the client that the test checks.

    thread = threading.Thread(target=answer, daemon=True)
    thread.start()
    try:
        pem = certificate.public_bytes(serialization.Encoding.PEM).decode()
        yield listener.getsockname()[1], pem
    finally:
        listener.close()
        thread.join(TIMEOUT_SECONDS)


async def _negotiated(context: ssl.SSLContext, port: int) -> str:
    async with asyncio.timeout(TIMEOUT_SECONDS):
        reader, writer = await asyncio.open_connection(
            "127.0.0.1", port, ssl=context, server_hostname="localhost"
        )
        try:
            return (await reader.read()).decode()
        finally:
            writer.close()


@pytest.mark.parametrize("group", [HYBRID, CLASSICAL])
async def test_agent_reaches_a_server_that_accepts_only_this_group(group: str) -> None:
    context = await SslContexts().verified()
    with _server(group) as (port, authority):
        context.load_verify_locations(cadata=authority)
        # OpenSSL changed the letter case of the classical names between versions.
        assert (await _negotiated(context, port)).upper() == group


async def test_hybrid_only_server_refuses_a_classical_client() -> None:
    """Without this, the hybrid case above could pass against a server that accepts anything."""
    context = await SslContexts().verified()
    context.set_ecdh_curve(CLASSICAL)
    with _server(HYBRID) as (port, authority):
        context.load_verify_locations(cadata=authority)
        with pytest.raises(ssl.SSLError, match="HANDSHAKE_FAILURE"):
            await _negotiated(context, port)
