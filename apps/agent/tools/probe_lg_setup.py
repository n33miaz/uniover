r"""Asks one LG unit (ThinQ2) if it goes to the server named in its setup, router untouched.

Run by hand; it is no part of the agent nor of its installer. `listen` stands where the server would
be and shows who arrives; `setup` gives the unit the name of that server and the home Wi-Fi.

Before starting:
  - The official app loses the unit until it is set again there.
  - The server is a public name, never an address and never `.local`. Nothing has to be bought:
    sslip.io answers a name with the address written in it, so 192-168-0-10.sslip.io leads to
    192.168.0.10 (nip.io does the same). Some routers drop public names that lead to a private
    address: `listen` looks the name up first and says so.
  - The unit reaches ports 443 and 8883 of the computer of `listen`: allow them in its firewall.

Run B, the server is a computer at home (here 192.168.0.10, in the home network):
  1. uv run python tools/probe_lg_setup.py listen --server 192-168-0-10.sslip.io
     Leave it open. It needs a second computer for step 3, or a cable for the home network and the
     Wi-Fi card for the unit.
  2. Put the unit in Wi-Fi setup mode (see its manual) and join its network, LGE_... or LG_Smart...
     The password is usually the last four characters of that name, typed twice.
  3. uv run python tools/probe_lg_setup.py setup --server 192-168-0-10.sslip.io --ssid HOME
     HOME is the 2.4 GHz network of the home, with WPA2. The password is asked without echo.
  4. Wait some minutes, then press Enter in `listen` and read its verdict.

Run A is the same with `listen` on a machine of yours on the internet and a name that leads to it
(203-0-113-5.sslip.io for 203.0.113.5). Run C is run A behind a router of yours that blocks
common.lgthinq.com. Start with run A: it decides if the others are worth doing.

On Linux, ports below 1024 need root. Some units accept no other ports than the usual two.
"""

import argparse
import base64
import getpass
import io
import ipaddress
import json
import re
import secrets
import select
import socket
import socketserver
import ssl
import sys
import threading
import warnings
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler
from typing import Any, Final, override
from urllib.parse import parse_qs, urlsplit

from cryptography import x509
from cryptography.exceptions import UnsupportedAlgorithm
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
from OpenSSL import SSL

HTTPS_PORT: Final = 443
MQTT_PORT: Final = 8883
UNIT_ADDRESS: Final = "192.168.120.254"
UNIT_PORT: Final = 5500
UNIT_TIMEOUT_SECONDS: Final = 30.0
VISITOR_TIMEOUT_SECONDS: Final = 30.0
MAX_MESSAGE_BYTES: Final = 64 * 1024
MAKER_DOMAIN: Final = "lgthinq.com"
CERTIFICATE_NAMES: Final = ("common-server", "aws-iot")
# Units are old and offer little: every cipher that OpenSSL still has by default is accepted.
CIPHERS: Final = "DEFAULT:@SECLEVEL=0"
PASSWORD_LENGTHS: Final = range(8, 64)

WARNING: Final = (
    "The official app will lose this unit until it is set again there.\n"
    "The unit will leave its present Wi-Fi and look for the server {server}."
)


class ProbeError(Exception):
    """The probe cannot go on; the message is for the person and never has what the unit said."""


class NoAnswerError(ProbeError):
    """The unit closed the connection or stayed silent."""


def server_name(value: str) -> str:
    """The name for the unit: an address and a `.local` name are not accepted by it."""
    name = value.strip().rstrip(".").lower()
    try:
        address = ipaddress.ip_address(name)
    except ValueError:
        pass
    else:
        hint = re.sub(r"[.:]", "-", str(address))
        raise argparse.ArgumentTypeError(f"give a name, not an address: {hint}.sslip.io")
    label = r"[a-z0-9]([a-z0-9-]*[a-z0-9])?"
    if not re.fullmatch(rf"({label}\.)+{label}", name) or name.endswith(".local"):
        raise argparse.ArgumentTypeError("give a public name, such as 192-168-0-10.sslip.io")
    return name


def server_urls(server: str, https_port: int, mqtt_port: int) -> dict[str, str]:
    return {
        "apiServer": f"https://{server}:{https_port}",
        "mqttServer": f"ssl://{server}:{mqtt_port}",
    }


def pem(certificate: x509.Certificate) -> str:
    return certificate.public_bytes(serialization.Encoding.PEM).decode()


# --- setup ---


class UnitLink:
    """The connection to the unit: JSON messages one after the other, with no delimiter."""

    def __init__(self, address: str, port: int) -> None:
        # The unit has a certificate of its own that nothing can check.
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.options |= ssl.OP_LEGACY_SERVER_CONNECT
        context.set_ciphers(CIPHERS)
        raw = socket.create_connection((address, port), timeout=UNIT_TIMEOUT_SECONDS)
        self._socket = context.wrap_socket(raw)
        self._pending = b""

    def close(self) -> None:
        self._socket.close()

    def ask(self, command: str, data: dict[str, str]) -> dict[str, Any]:
        """Sends one command and waits for its answer; a refusal is an error."""
        message = {"type": "request", "cmd": command, "data": data}
        try:
            self._socket.sendall(json.dumps(message).encode())
        except OSError:
            raise ProbeError(f"the connection was lost while sending {command}") from None
        while True:
            answer = self._next_message(command)
            if answer.get("type") == "response" and answer.get("cmd") == command:
                break
        received = answer.get("data")
        fields = received if isinstance(received, dict) else {}
        # `000` is success, and an answer without `result` too. What came is not shown: a unit may
        # repeat what it was sent, with the password in it.
        if fields.get("result") not in (None, "", "000"):
            raise ProbeError(f"the unit refused {command}")
        return fields

    def _next_message(self, command: str) -> dict[str, Any]:
        while True:
            try:
                text = self._pending.decode().lstrip()
                message, end = json.JSONDecoder().raw_decode(text)
            except ValueError:
                pass  # still incomplete
            else:
                self._pending = text[end:].encode()
                return message if isinstance(message, dict) else {}
            if len(self._pending) > MAX_MESSAGE_BYTES:
                raise ProbeError(f"the answer to {command} is not of this protocol")
            try:
                chunk = self._socket.recv(4096)
            except OSError:
                chunk = b""
            if not chunk:
                raise NoAnswerError(f"the unit gave no answer to {command}")
            self._pending += chunk


def ask_password() -> str:
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        try:
            password = getpass.getpass("Password of the home Wi-Fi (not shown): ")
        except getpass.GetPassWarning:
            raise ProbeError("this terminal would echo the password; use another one") from None
    if len(password.encode()) not in PASSWORD_LENGTHS:
        raise ProbeError("a WPA2 password has 8 to 63 characters")
    return password


def configure_unit(link: UnitLink, urls: dict[str, str], ssid: str, password: str) -> None:
    def base64_text(value: str) -> str:
        return base64.b64encode(value.encode()).decode()

    # The unit only uses this key to hide a value from whoever reads its answer; nothing reads it.
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048).public_key()
    public_key = key.public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    ).decode()
    # Without it the unit closes the connection after each command.
    stay = {"constantConnect": "Y"}
    steps: tuple[tuple[str, dict[str, str]], ...] = (
        ("setDeviceInit", {"set": "true"}),
        ("getDeviceInfo", {"publicKey": public_key, **urls}),
        ("setCertInfo", {"otp": secrets.token_hex(24), "svccode": "SVC202", "svcphase": "OP"}),
        (
            "setApInfo",
            {
                "format": "B64",
                "ssid": base64_text(ssid),
                "security": "WPA2_PSK",
                "cipher": "AES",
                "password": base64_text(password),
            },
        ),
    )
    for command, data in steps:
        answer = link.ask(command, data | stay)
        print(f"{command}: accepted")
        if command == "getDeviceInfo":
            # Before the password is sent, so these two cannot repeat it.
            print(f"  model {answer.get('modelName')!r}, module {answer.get('modemVer')!r}")
    try:
        link.ask("releaseDev", {})
    except NoAnswerError:
        print("releaseDev: sent; the unit left without an answer, as expected")
    else:
        print("releaseDev: accepted")


def setup(options: argparse.Namespace) -> int:
    print(WARNING.format(server=options.server))
    if input("Type yes to go on: ").strip().lower() != "yes":
        print("Verdict: nothing was sent, and the unit is as it was.")
        return 2
    password = ask_password()
    urls = server_urls(options.server, options.https_port, options.mqtt_port)
    try:
        link = UnitLink(options.unit, options.unit_port)
        try:
            configure_unit(link, urls, options.ssid, password)
        finally:
            link.close()
    except (ProbeError, OSError) as error:
        print(
            f"Verdict: the setup did not end ({error}), nothing was sent after that, and it says "
            "nothing about runs A, B and C; put the unit in setup mode again and repeat."
        )
        return 1
    print(
        f"Verdict: the unit accepted the setup with {urls['apiServer']} and {urls['mqttServer']}; "
        "if it goes there, which is what runs A, B and C ask, is in the verdict of `listen`."
    )
    return 0


# --- listen ---


@dataclass
class Visit:
    """One connection that arrived, from its first moment."""

    number: int
    port: int
    address: str
    name: str = ""
    paths: list[str] = field(default_factory=list)
    tls_completed: bool = False


class Identity:
    """An authority and the certificate of the server, made for this run and never on disk."""

    def __init__(self, server: str) -> None:
        self._key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        self._issuer = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "LG setup probe")])
        self.authority = self._sign(self._issuer, self._key.public_key(), authority=True)
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        # The common name holds at most 64 characters; the name that counts is the alternative one.
        subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "LG setup probe server")])
        certificate = self._sign(subject, key.public_key(), server=server)
        # The `ssl` module only reads a key from a file; pyOpenSSL takes it from memory.
        self.context = SSL.Context(SSL.TLS_SERVER_METHOD)
        self.context.set_min_proto_version(SSL.TLS1_2_VERSION)
        self.context.set_cipher_list(CIPHERS.encode())
        self.context.use_certificate(certificate)
        self.context.use_privatekey(key)

    def _sign(
        self, subject: x509.Name, key: Any, *, authority: bool = False, server: str = ""
    ) -> x509.Certificate:
        builder = (
            x509.CertificateBuilder()
            .subject_name(subject)
            .issuer_name(self._issuer)
            .public_key(key)
            .serial_number(x509.random_serial_number())
            # A unit just set up may not know the date yet.
            .not_valid_before(datetime(2000, 1, 1, tzinfo=UTC))
            .not_valid_after(datetime.now(UTC) + timedelta(days=30))
            .add_extension(x509.BasicConstraints(ca=authority, path_length=None), critical=True)
            .add_extension(x509.SubjectKeyIdentifier.from_public_key(key), critical=False)
            .add_extension(
                x509.AuthorityKeyIdentifier.from_issuer_public_key(self._key.public_key()),
                critical=False,
            )
            .add_extension(
                x509.KeyUsage(
                    digital_signature=not authority,
                    content_commitment=False,
                    key_encipherment=not authority,
                    data_encipherment=False,
                    key_agreement=False,
                    key_cert_sign=authority,
                    crl_sign=authority,
                    encipher_only=False,
                    decipher_only=False,
                ),
                critical=True,
            )
        )
        if server:
            names = x509.SubjectAlternativeName([x509.DNSName(server)])
            builder = builder.add_extension(names, critical=False)
        return builder.sign(self._key, hashes.SHA256())

    def certify(self, request: bytes) -> x509.Certificate:
        """The certificate that the unit asks for; ValueError when the request cannot be used."""
        try:
            asked = x509.load_pem_x509_csr(request)
            return self._sign(asked.subject, asked.public_key())
        except UnsupportedAlgorithm as error:
            raise ValueError("the request has an unknown algorithm") from error


class Journal:
    """The visits in the order they arrived, each one printed as it happens."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._visits: list[Visit] = []

    def arrived(self, port: int, address: str) -> Visit:
        with self._lock:
            visit = Visit(len(self._visits) + 1, port, address)
            self._visits.append(visit)
            print(f"#{visit.number} {address} connected to {port}", flush=True)
        return visit

    def opened(self, visit: Visit, name: str, *, tls_completed: bool) -> None:
        with self._lock:
            visit.name = name
            visit.tls_completed = tls_completed

    def asked(self, visit: Visit, host: str, path: str) -> None:
        with self._lock:
            # Small clients may leave the name out of TLS and give it only here.
            visit.name = visit.name or host
            visit.paths.append(path)

    def verdict(self, server: str, https_port: int, mqtt_port: int) -> str:
        with self._lock:
            return listen_verdict(self._visits, server, https_port, mqtt_port)

    def said(self, visit: Visit, text: str) -> None:
        # A stranger chooses the name and the path: nothing in them may command the terminal.
        plain = "".join(c if c.isascii() and c.isprintable() else "?" for c in text)
        with self._lock:
            print(f"#{visit.number} {visit.port} name {visit.name or '(none)'} {plain}", flush=True)


def wait_for_visitor[T](connection: SSL.Connection, step: Callable[[], T]) -> T:
    """Does one step of TLS; TimeoutError when the visitor stays silent.

    pyOpenSSL does not wait on a socket with a time limit: it says what it needs and returns.
    """
    while True:
        try:
            return step()
        except SSL.WantReadError:
            ready = select.select([connection.fileno()], [], [], connection.gettimeout())
        except SSL.WantWriteError:
            ready = select.select([], [connection.fileno()], [], connection.gettimeout())
        if not any(ready):
            raise TimeoutError("the visitor stayed silent")


class TlsStream(io.RawIOBase):
    """What `BaseHTTPRequestHandler` needs of a file, over a pyOpenSSL connection."""

    def __init__(self, connection: SSL.Connection) -> None:
        self._connection = connection

    @override
    def readable(self) -> bool:
        return True

    @override
    def writable(self) -> bool:
        return True

    @override
    def readinto(self, buffer: Any) -> int:
        try:
            return wait_for_visitor(self._connection, lambda: self._connection.recv_into(buffer))
        except SSL.Error, OSError:
            return 0  # closed, cleanly or not, or silent: there is no more to read

    @override
    def write(self, data: Any) -> int:
        try:
            return wait_for_visitor(self._connection, lambda: self._connection.send(data))
        except SSL.Error:
            raise ConnectionError("the visitor left") from None


class Handler(BaseHTTPRequestHandler):
    """One visitor: its name on both ports; on the HTTPS one, also its questions."""

    protocol_version = "HTTP/1.1"
    timeout = VISITOR_TIMEOUT_SECONDS
    server: Listener

    @override
    def setup(self) -> None:
        port = self.server.server_address[1]
        self.visit = self.server.journal.arrived(port, self.client_address[0])
        self.request.settimeout(self.timeout)
        connection = SSL.Connection(self.server.identity.context, self.request)
        connection.set_accept_state()
        try:
            wait_for_visitor(connection, connection.do_handshake)
            self.tls_completed = True
        except SSL.Error, OSError:
            self.tls_completed = False
        name = clean_name((connection.get_servername() or b"").decode("latin-1"))
        self.server.journal.opened(self.visit, name, tls_completed=self.tls_completed)
        stream = TlsStream(connection)
        self.rfile = io.BufferedReader(stream)
        self.wfile = io.BufferedWriter(stream)

    @override
    def handle(self) -> None:
        if not self.tls_completed:
            text = "(TLS did not complete: refused or abandoned)"
            self.server.journal.said(self.visit, text)
        elif self.server.urls is None:
            self.server.journal.said(self.visit, "(TLS completed)")
        else:
            super().handle()

    @override
    def parse_request(self) -> bool:
        if not super().parse_request():
            return False
        try:
            self.url = urlsplit(self.path)
        except ValueError:
            self.close_connection = True
            self._answer(400, None)
            return False
        host = clean_name(self.headers.get("Host", ""))
        self.server.journal.asked(self.visit, host, self.url.path)
        self.server.journal.said(self.visit, f"{self.command} {self.path}")
        return True

    def do_GET(self) -> None:
        names = parse_qs(self.url.query).get("name", [])
        if self.url.path == "/route":
            self._answer(200, self.server.urls)
        elif self.url.path != "/route/certificate":
            self._answer(404, None)
        elif not self.url.query:
            self._answer(200, CERTIFICATE_NAMES)
        elif len(names) == 1 and names[0] in CERTIFICATE_NAMES:
            self._answer(200, {"certificatePem": pem(self.server.identity.authority)})
        else:
            self._answer(404, None)

    def do_POST(self) -> None:
        length = self.headers.get("Content-Length", "")
        if not re.fullmatch(r"\d{1,6}", length) or int(length) > MAX_MESSAGE_BYTES:
            self.close_connection = True
            self._answer(400, None)
            return
        body = self.rfile.read(int(length))
        if not re.fullmatch(r"/device/[^/]+/certificate", self.url.path):
            self._answer(404, None)
            return
        try:
            certificate = self.server.identity.certify(body)
        except ValueError:
            self._answer(400, None)
            return
        self._answer(200, {"certificatePem": pem(certificate)})

    def _answer(self, status: int, result: object) -> None:
        code = "0000" if status == 200 else str(status)  # noqa: PLR2004 - HTTP OK
        body = json.dumps({"resultCode": code, "result": result}).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    @override
    def log_message(self, format: str, *args: Any) -> None:
        """The journal already printed what matters."""


class Listener(socketserver.ThreadingTCPServer):
    daemon_threads = True
    # On Windows this option would let two programs share the port, and one would steal the visits.
    allow_reuse_address = sys.platform != "win32"

    def __init__(self, port: int, identity: Identity, journal: Journal) -> None:
        super().__init__(("", port), Handler)
        self.identity = identity
        self.journal = journal
        self.urls: dict[str, str] | None = None  # only the HTTPS port has questions to answer

    @override
    def handle_error(self, request: Any, client_address: Any) -> None:
        """A visitor that leaves in the middle was already printed when it arrived."""
        if not isinstance(sys.exception(), OSError):
            super().handle_error(request, client_address)


def clean_name(value: str) -> str:
    """The name without port nor final dot; empty when it is not a name, as an address is not."""
    name = value.split(":", maxsplit=1)[0].rstrip(".").lower()
    try:
        ipaddress.ip_address(name)
    except ValueError:
        return name if re.fullmatch(r"[a-z0-9._-]{1,253}", name) else ""
    return ""


def of_the_maker(name: str) -> bool:
    return name == MAKER_DOMAIN or name.endswith(f".{MAKER_DOMAIN}")


def listen_verdict(visits: Sequence[Visit], server: str, https_port: int, mqtt_port: int) -> str:
    """One line. Only the addresses that asked for a name or a path of the setup are the unit.

    A visit without TLS proves nothing about the server and is only told, except the one that asked
    for the name of the maker: the redirect brought it here all the same.
    """

    def is_of_the_setup(visit: Visit) -> bool:
        asked = any(path.startswith(("/route", "/device/")) for path in visit.paths)
        return visit.name == server or of_the_maker(visit.name) or asked

    def places(some: Sequence[Visit]) -> str:
        return ", ".join(dict.fromkeys(f"{v.name or '(no name)'}:{v.port}" for v in some))

    unit = {visit.address for visit in visits if is_of_the_setup(visit)}
    of_the_unit = [visit for visit in visits if visit.address in unit]
    counted = [visit for visit in of_the_unit if visit.tls_completed]
    refused = [visit for visit in of_the_unit if not visit.tls_completed]
    ports = {visit.port for visit in counted if visit.name in (server, "")}
    where = f"the unit reached {places(counted) or 'nothing here'}"
    if refused:
        where += f", and TLS was refused or abandoned at {places(refused)}"
    if any(of_the_maker(visit.name) for visit in of_the_unit):
        meaning = (
            "the name of the maker leads here, so something redirects it and runs A, B and C do "
            "not count; remove the redirect and repeat"
        )
    elif {https_port, mqtt_port} <= ports:
        meaning = (
            "in run A, the lead is proven; in run B, a computer at home can be the server; "
            "in run C, the name of the maker is not needed"
        )
    else:
        missing = " and ".join(str(p) for p in (https_port, mqtt_port) if p not in ports)
        meaning = (
            f"{missing} had no completed visit; in run A, the lead is not proven; if A passed, "
            "in run B a computer at home cannot be the server, and in run C the name of the maker "
            "is needed"
        )
    strangers = len(visits) - len(of_the_unit)
    left_out = f" ({strangers} connection(s) of other addresses left out)" if strangers else ""
    return f"Verdict: {where}{left_out}; {meaning}."


def resolve(name: str) -> list[str]:
    try:
        found = socket.getaddrinfo(name, None, socket.AF_INET, socket.SOCK_STREAM)
    except socket.gaierror:
        return []
    return sorted({str(entry[4][0]) for entry in found})


def belongs_to_this_computer(address: str) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        try:
            probe.bind((address, 0))
        except OSError:
            return False
    return True


def check_name(server: str) -> None:
    """Says where the name leads, as the DNS of this computer answers it."""
    addresses = resolve(server)
    if not addresses:
        raise ProbeError(
            f"{server} has no answer in the DNS of this computer. If it leads to a private "
            "address, the router may drop such answers, and the unit would not find it either"
        )
    for address in addresses:
        private = ipaddress.ip_address(address).is_private
        print(f"{server} leads to {address}: {'run B' if private else 'run A or C'}")
        if private and not belongs_to_this_computer(address):
            print(f"  Attention: {address} is not an address of this computer")


def listen(options: argparse.Namespace) -> int:
    check_name(options.server)
    identity, journal = Identity(options.server), Journal()
    with (
        Listener(options.https_port, identity, journal) as https,
        Listener(options.mqtt_port, identity, journal) as mqtt,
    ):
        https_port, mqtt_port = https.server_address[1], mqtt.server_address[1]
        https.urls = server_urls(options.server, https_port, mqtt_port)
        for listener in (https, mqtt):
            threading.Thread(target=listener.serve_forever, daemon=True).start()
        print(f"Listening on ports {https_port} (HTTPS) and {mqtt_port} (messages).", flush=True)
        try:
            input("Press Enter to stop and read the verdict.\n")
        except EOFError, KeyboardInterrupt:
            print()
        for listener in (https, mqtt):
            listener.shutdown()
    print(journal.verdict(options.server, https_port, mqtt_port))
    return 0


def parse(arguments: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    commands = parser.add_subparsers(required=True)
    shared = argparse.ArgumentParser(add_help=False)
    shared.add_argument("--server", type=server_name, required=True, help="public name")
    shared.add_argument("--https-port", type=int, default=HTTPS_PORT)
    shared.add_argument("--mqtt-port", type=int, default=MQTT_PORT)
    listening = commands.add_parser("listen", parents=[shared], help="show who arrives")
    listening.set_defaults(run=listen)
    setting = commands.add_parser("setup", parents=[shared], help="set the unit up")
    setting.add_argument("--ssid", required=True, help="name of the home Wi-Fi (WPA2, 2.4 GHz)")
    setting.add_argument("--unit", default=UNIT_ADDRESS, help="address of the unit in its network")
    setting.add_argument("--unit-port", type=int, default=UNIT_PORT)
    setting.set_defaults(run=setup)
    return parser.parse_args(arguments)


def main(arguments: Sequence[str] | None = None) -> int:
    options = parse(arguments)
    try:
        return int(options.run(options))
    except EOFError, KeyboardInterrupt:
        print("\nVerdict: stopped before the end; it says nothing about runs A, B and C.")
        return 2
    except (ProbeError, OSError) as error:
        print(f"probe_lg_setup: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
