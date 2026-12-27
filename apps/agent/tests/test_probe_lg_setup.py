"""The LG setup probe, against a fake unit and a fake visitor on loopback (synthetic data only)."""

import argparse
import base64
import contextlib
import getpass
import http.client
import importlib.util
import json
import re
import socket
import ssl
import sys
import threading
import warnings
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

TOOL = Path(__file__).resolve().parents[1] / "tools" / "probe_lg_setup.py"
SERVER = "192-168-0-10.sslip.io"
MAKER = "common.lgthinq.com"
PASSWORD = "synthetic-pass-42"
ORDER = ["setDeviceInit", "getDeviceInfo", "setCertInfo", "setApInfo", "releaseDev"]


def load_tool() -> ModuleType:
    spec = importlib.util.spec_from_file_location("probe_lg_setup", TOOL)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["probe_lg_setup"] = module
    spec.loader.exec_module(module)
    return module


tool = load_tool()


class FakeUnit:
    """Answers one setup over TLS, as the description of the protocol says the unit does."""

    def __init__(self, context: ssl.SSLContext) -> None:
        self.context = context
        self.received: list[tuple[str, dict[str, Any]]] = []
        self.answers: dict[str, dict[str, Any]] = {}
        self.connections = 0
        self.closes_at = "releaseDev"
        self.listener = socket.create_server(("127.0.0.1", 0))
        self.port: int = self.listener.getsockname()[1]
        self.thread = threading.Thread(target=self._serve, daemon=True)
        self.thread.start()

    def _serve(self) -> None:
        try:
            raw, _ = self.listener.accept()
        except OSError:
            return  # closed by the fixture: nobody connected
        self.connections += 1
        with raw, self.context.wrap_socket(raw, server_side=True) as link:
            while data := link.recv(65536):
                message = json.loads(data)
                assert message["type"] == "request"
                command = message["cmd"]
                self.received.append((command, message.get("data", {})))
                if command == self.closes_at:
                    return
                answer = {
                    "type": "response",
                    "cmd": command,
                    "data": self.answers.get(command, {"result": "000"}),
                }
                # No delimiter: another message comes glued before, and the answer comes in halves.
                wire = b'{"type":"request","cmd":"ping"}' + json.dumps(answer).encode()
                link.sendall(wire[:50])
                link.sendall(wire[50:])

    def close(self) -> None:
        # On Linux only the shutdown wakes a pending accept; Windows refuses it and needs the close.
        with contextlib.suppress(OSError):
            self.listener.shutdown(socket.SHUT_RDWR)
        self.listener.close()
        self.thread.join(timeout=10)
        assert not self.thread.is_alive()

    @property
    def commands(self) -> list[str]:
        return [command for command, _ in self.received]


@pytest.fixture(scope="module")
def unit_context(tmp_path_factory: pytest.TempPathFactory) -> ssl.SSLContext:
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "fake unit")])
    now = datetime.now(UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(1)
        .not_valid_before(now - timedelta(days=1))
        .not_valid_after(now + timedelta(days=1))
        .sign(key, hashes.SHA256())
    )
    pem = tmp_path_factory.mktemp("unit") / "unit.pem"
    pem.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
        + certificate.public_bytes(serialization.Encoding.PEM)
    )
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(pem)
    return context


@pytest.fixture
def unit(unit_context: ssl.SSLContext) -> Iterator[FakeUnit]:
    fake = FakeUnit(unit_context)
    yield fake
    fake.close()


def run_setup(
    unit: FakeUnit, monkeypatch: pytest.MonkeyPatch, *, typed: str = "yes", password: str = PASSWORD
) -> int:
    monkeypatch.setattr("builtins.input", lambda prompt="": typed)
    monkeypatch.setattr(getpass, "getpass", lambda prompt="": password)
    code = tool.main(
        f"setup --server {SERVER} --ssid synthetic-net"
        f" --unit 127.0.0.1 --unit-port {unit.port}".split()
    )
    assert isinstance(code, int)
    return code


def assert_no_password(text: str) -> None:
    assert PASSWORD not in text
    assert base64.b64encode(PASSWORD.encode()).decode() not in text


def test_setup_sends_the_commands_in_order_with_both_servers(
    unit: FakeUnit,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    unit.answers["getDeviceInfo"] = {"modelName": "RAC_TEST", "modemVer": "v1", "errorCode": "nb"}
    caplog.set_level(0)
    assert run_setup(unit, monkeypatch) == 0
    assert unit.commands == ORDER
    sent = dict(unit.received)
    assert sent["setDeviceInit"]["set"] == "true"
    assert sent["getDeviceInfo"]["apiServer"] == f"https://{SERVER}:443"
    assert sent["getDeviceInfo"]["mqttServer"] == f"ssl://{SERVER}:8883"
    serialization.load_pem_public_key(sent["getDeviceInfo"]["publicKey"].encode())
    assert len(sent["setCertInfo"]["otp"]) == 48
    assert sent["setCertInfo"]["svcphase"] == "OP"
    assert base64.b64decode(sent["setApInfo"]["ssid"]) == b"synthetic-net"
    assert base64.b64decode(sent["setApInfo"]["password"]) == PASSWORD.encode()
    output = capsys.readouterr()
    assert "RAC_TEST" in output.out
    assert output.out.splitlines()[-1].startswith("Verdict: ")
    assert_no_password(output.out + output.err + caplog.text)


@pytest.mark.parametrize("refused", ORDER)
def test_a_refusal_ends_the_setup(
    refused: str,
    unit: FakeUnit,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    unit.closes_at = ""
    # A unit that repeats what it received must not bring the password to the screen.
    echo = base64.b64encode(PASSWORD.encode()).decode()
    unit.answers[refused] = {"result": echo, "password": PASSWORD}
    assert run_setup(unit, monkeypatch) == 1
    assert unit.commands == ORDER[: ORDER.index(refused) + 1]
    output = capsys.readouterr()
    assert refused in output.out.splitlines()[-1]
    assert_no_password(output.out + output.err)


def test_a_connection_closed_in_the_middle_ends_the_setup(
    unit: FakeUnit, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    unit.closes_at = "setApInfo"
    assert run_setup(unit, monkeypatch) == 1
    assert unit.commands == ORDER[:4]
    output = capsys.readouterr()
    assert "setApInfo" in output.out.splitlines()[-1]
    assert_no_password(output.out + output.err)


@pytest.mark.parametrize("typed", ["", "y", "no", "yes please"])
def test_nothing_is_sent_without_the_yes(
    typed: str,
    unit: FakeUnit,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    assert run_setup(unit, monkeypatch, typed=typed) == 2
    assert unit.connections == 0
    assert unit.received == []
    assert "official app" in capsys.readouterr().out


def test_leaving_the_question_sends_nothing(
    unit: FakeUnit, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def leave(prompt: str = "") -> str:
        raise KeyboardInterrupt

    monkeypatch.setattr("builtins.input", leave)
    options = f"--server {SERVER} --ssid n --unit 127.0.0.1 --unit-port {unit.port}"
    assert tool.main(["setup", *options.split()]) == 2
    assert unit.connections == 0
    assert capsys.readouterr().out.splitlines()[-1].startswith("Verdict: ")


def test_a_password_of_a_wrong_size_is_refused_without_showing_it(
    unit: FakeUnit, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    assert run_setup(unit, monkeypatch, password="qzx") == 2
    assert unit.connections == 0
    output = capsys.readouterr()
    assert "qzx" not in output.out + output.err


def test_a_terminal_that_would_echo_the_password_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def echoing(prompt: str = "") -> str:
        warnings.warn("echo", getpass.GetPassWarning, stacklevel=1)
        return PASSWORD

    monkeypatch.setattr(getpass, "getpass", echoing)
    with pytest.raises(tool.ProbeError, match="echo"):
        tool.ask_password()


def test_the_password_is_not_an_argument(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit):
        tool.main(["setup", "--server", SERVER, "--ssid", "n", "--password", "x"])
    assert "--password" in capsys.readouterr().err


@pytest.mark.parametrize("value", ["192.168.0.10", "::1", "server.local", "server", "a b.example"])
def test_the_server_has_to_be_a_public_name(value: str) -> None:
    with pytest.raises(argparse.ArgumentTypeError):
        tool.server_name(value)


def test_an_address_is_answered_with_the_name_that_leads_to_it() -> None:
    with pytest.raises(argparse.ArgumentTypeError, match=re.escape(SERVER)):
        tool.server_name("192.168.0.10")
    assert tool.server_name("Probe.Example.COM.") == "probe.example.com"


# --- listen ---


def visitor_context() -> ssl.SSLContext:
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    return context


def ask(port: int, name: str | None, method: str, path: str, body: str = "") -> tuple[int, Any]:
    with (
        socket.create_connection(("127.0.0.1", port)) as raw,
        visitor_context().wrap_socket(raw, server_hostname=name) as link,
    ):
        connection = http.client.HTTPConnection(name or "127.0.0.1", port)
        connection.sock = link
        connection.request(method, path, body or None)
        response = connection.getresponse()
        return response.status, json.loads(response.read() or b"null")


def knock(port: int, name: str | None) -> None:
    """Opens TLS and waits for the other side to close, as it has nothing to say there."""
    with (
        socket.create_connection(("127.0.0.1", port)) as raw,
        visitor_context().wrap_socket(raw, server_hostname=name) as link,
    ):
        assert link.recv(1) == b""


def signing_request(key: rsa.RSAPrivateKey | None = None) -> str:
    key = key or rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "body-marker")])
    request = x509.CertificateSigningRequestBuilder().subject_name(subject)
    return request.sign(key, hashes.SHA256()).public_bytes(serialization.Encoding.PEM).decode()


def run_listen(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    visit: Callable[[int, int], None],
) -> str:
    """Runs `listen` on free ports; `visit` happens while it waits for Enter."""
    before = ""

    def wait_for_enter(prompt: str = "") -> str:
        nonlocal before
        before = capsys.readouterr().out
        ports = re.search(r"ports (\d+) .* and (\d+) ", before)
        assert ports is not None
        visit(int(ports[1]), int(ports[2]))
        return ""

    monkeypatch.setattr("builtins.input", wait_for_enter)
    monkeypatch.setattr(tool, "resolve", lambda name: ["127.0.0.1"])
    assert tool.main(["listen", "--server", SERVER, "--https-port", "0", "--mqtt-port", "0"]) == 0
    output = capsys.readouterr()
    return before + output.out + output.err


def test_listen_answers_the_setup_and_prints_names_and_paths_but_no_body(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    csr = signing_request(key)

    def visit(https: int, mqtt: int) -> None:
        status, route = ask(https, SERVER, "GET", "/route")
        assert status == 200
        assert route["resultCode"] == "0000"
        assert route["result"] == {
            "apiServer": f"https://{SERVER}:{https}",
            "mqttServer": f"ssl://{SERVER}:{mqtt}",
        }
        _, names = ask(https, SERVER, "GET", "/route/certificate")
        assert names["result"] == ["common-server", "aws-iot"]
        _, trusted = ask(https, SERVER, "GET", "/route/certificate?name=aws-iot")
        authority = x509.load_pem_x509_certificate(trusted["result"]["certificatePem"].encode())
        _, signed = ask(https, SERVER, "POST", "/device/unit-1/certificate", csr)
        own = x509.load_pem_x509_certificate(signed["result"]["certificatePem"].encode())
        own.verify_directly_issued_by(authority)
        assert own.public_key() == key.public_key()
        # What the unit was told to trust opens the message port, with the name checked.
        strict = ssl.create_default_context(cadata=trusted["result"]["certificatePem"])
        strict.minimum_version = ssl.TLSVersion.TLSv1_2
        with (
            socket.create_connection(("127.0.0.1", mqtt)) as raw,
            strict.wrap_socket(raw, server_hostname=SERVER) as link,
        ):
            assert link.recv(1) == b""

    output = run_listen(monkeypatch, capsys, visit)
    wanted = [
        f"{SERVER} GET /route",
        f"{SERVER} GET /route/certificate",
        f"{SERVER} GET /route/certificate?name=aws-iot",
        f"{SERVER} POST /device/unit-1/certificate",
    ]
    lines = [line for line in output.splitlines() if f"{SERVER} " in line and line[0] == "#"]
    assert [line.split("name ")[1] for line in lines[:4]] == wanted
    assert "CERTIFICATE REQUEST" not in output
    assert "body-marker" not in output
    verdict = output.splitlines()[-1]
    assert verdict.startswith("Verdict: ")
    assert "the lead is proven" in verdict


def test_listen_refuses_other_questions_and_survives_a_bad_body(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def visit(https: int, mqtt: int) -> None:
        assert ask(https, SERVER, "GET", "/other")[0] == 404
        assert ask(https, SERVER, "POST", "/device/u/certificate", "secret-body")[0] == 400

    output = run_listen(monkeypatch, capsys, visit)
    assert "GET /other" in output
    assert "secret-body" not in output
    assert "not proven" in output.splitlines()[-1]


def test_a_visitor_that_refuses_the_certificate_is_still_shown(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    shown = threading.Event()
    say = tool.Journal.said

    def said(journal: Any, visit: Any, text: str) -> None:
        say(journal, visit, text)
        if "TLS did not complete" in text:
            shown.set()

    monkeypatch.setattr(tool.Journal, "said", said)

    def visit(https: int, mqtt: int) -> None:
        distrustful = ssl.create_default_context()
        distrustful.minimum_version = ssl.TLSVersion.TLSv1_2
        with (
            socket.create_connection(("127.0.0.1", mqtt)) as raw,
            pytest.raises(ssl.SSLCertVerificationError),
        ):
            distrustful.wrap_socket(raw, server_hostname=SERVER)
        assert shown.wait(10)

    output = run_listen(monkeypatch, capsys, visit)
    assert len([line for line in output.splitlines() if "connected to" in line]) == 1
    assert "(TLS did not complete: refused or abandoned)" in output
    verdict = output.splitlines()[-1]
    assert "the unit reached nothing here" in verdict
    assert f"TLS was refused or abandoned at {SERVER}:" in verdict


def test_a_unit_that_gives_no_name_is_counted_on_both_ports(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def visit(https: int, mqtt: int) -> None:
        assert ask(https, None, "GET", "/route")[0] == 200  # its Host is the address
        knock(mqtt, None)

    verdict = run_listen(monkeypatch, capsys, visit).splitlines()[-1]
    assert re.search(r"reached \(no name\):\d+, \(no name\):\d+; ", verdict)
    assert "the lead is proven" in verdict


@pytest.mark.parametrize(
    ("value", "name"),
    [
        ("192.0.2.1", ""),
        ("192.0.2.1:443", ""),
        ("[2001:db8::1]:443", ""),
        ("Probe.Example.COM.:443", "probe.example.com"),
    ],
)
def test_an_address_is_not_a_name(value: str, name: str) -> None:
    assert tool.clean_name(value) == name


@pytest.mark.parametrize("silent_at", ["handshake", "request", "body"])
def test_a_silent_visitor_is_let_go(
    silent_at: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(tool.Handler, "timeout", 1.0)
    context = visitor_context()

    def visit(https: int, mqtt: int) -> None:
        with socket.create_connection(("127.0.0.1", https), timeout=10) as raw:
            if silent_at == "handshake":
                assert raw.recv(1) == b""
                return
            with context.wrap_socket(raw, server_hostname=SERVER) as link:
                if silent_at == "body":
                    head = "POST /device/u/certificate HTTP/1.1\r\nContent-Length: 9\r\n\r\n"
                    link.sendall(head.encode())
                    assert link.recv(12) == b"HTTP/1.1 400"
                while link.recv(4096):
                    pass

    output = run_listen(monkeypatch, capsys, visit)
    assert ("TLS did not complete" in output) == (silent_at == "handshake")
    assert "Traceback" not in output


def test_the_visits_are_changed_and_read_under_the_lock(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    journals: list[Any] = []
    touched: list[tuple[str, bool]] = []

    class WatchedJournal(tool.Journal):  # type: ignore[misc, name-defined]
        def __init__(self) -> None:
            super().__init__()
            journals.append(self)

    class WatchedVisit(tool.Visit):  # type: ignore[misc, name-defined]
        def __getattribute__(self, field: str) -> Any:
            if field in ("name", "paths", "tls_completed"):
                touched.append((field, journals[0]._lock.locked()))
            return super().__getattribute__(field)

        def __setattr__(self, field: str, value: Any) -> None:
            touched.append((field, journals[0]._lock.locked()))
            super().__setattr__(field, value)

    monkeypatch.setattr(tool, "Journal", WatchedJournal)
    monkeypatch.setattr(tool, "Visit", WatchedVisit)
    run_listen(monkeypatch, capsys, lambda https, mqtt: ask(https, None, "GET", "/route") and None)
    assert {"name", "paths"} <= {field for field, _ in touched}
    assert [field for field, locked in touched if not locked] == []


def test_the_path_and_the_query_are_read_as_a_url(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def visit(https: int, mqtt: int) -> None:
        certificate = "/route/certificate"
        assert ask(https, SERVER, "GET", f"{certificate}?name=aws%2Diot")[0] == 200
        assert ask(https, SERVER, "GET", f"{certificate}?v=1&name=aws-iot")[0] == 200
        assert ask(https, SERVER, "GET", f"{certificate}?aws-iot")[0] == 404
        assert ask(https, SERVER, "POST", "/device/u/certificate?v=1", signing_request())[0] == 200
        assert ask(https, SERVER, "GET", "x://[")[0] == 400

    assert "Traceback" not in run_listen(monkeypatch, capsys, visit)


def test_a_request_with_an_unknown_algorithm_is_refused(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    lines = signing_request().splitlines()
    der = base64.b64decode("".join(lines[1:-1]))
    # The identifier of RSA keys becomes one that no library knows.
    rsa_key = bytes.fromhex("2a864886f70d010101")
    assert der.count(rsa_key) == 1
    body = base64.encodebytes(der.replace(rsa_key, bytes.fromhex("2a864886f70d01017f"))).decode()
    unknown = f"{lines[0]}\n{body}{lines[-1]}\n"

    def visit(https: int, mqtt: int) -> None:
        assert ask(https, SERVER, "POST", "/device/u/certificate", unknown)[0] == 400

    assert "Traceback" not in run_listen(monkeypatch, capsys, visit)


def visit_of(
    port: int, name: str, *paths: str, address: str = "192.0.2.1", tls_completed: bool = True
) -> Any:
    visit = tool.Visit(number=1, port=port, address=address, name=name, paths=list(paths))
    visit.tls_completed = tls_completed
    return visit


@pytest.mark.parametrize(
    ("visits", "said", "unsaid"),
    [
        ([], "reached nothing", "is proven"),
        ([visit_of(443, SERVER, "/route")], "not proven", "is proven"),
        ([visit_of(8883, SERVER)], "not proven", "is proven"),
        ([visit_of(443, SERVER), visit_of(8883, SERVER)], "is proven", "not proven"),
        # The message port may be opened without a name, by the address that asked for the server.
        ([visit_of(443, SERVER), visit_of(8883, "")], "is proven", "not proven"),
        # A public machine is scanned by strangers: they are not the unit.
        (
            [visit_of(443, "", "/", address="198.51.100.7"), visit_of(8883, "", address="::2")],
            "reached nothing",
            "is proven",
        ),
        # A unit that refuses the certificate cannot use this server.
        (
            [visit_of(443, SERVER), visit_of(8883, SERVER, tls_completed=False)],
            "not proven",
            "is proven",
        ),
        ([visit_of(443, MAKER, tls_completed=False)], "redirect", "is proven"),
        # The name of the maker leads here: something redirects it, so the run proves nothing.
        (
            [visit_of(443, MAKER, "/route"), visit_of(443, SERVER), visit_of(8883, SERVER)],
            "redirect",
            "is proven",
        ),
    ],
)
def test_the_verdict(visits: list[Any], said: str, unsaid: str) -> None:
    verdict = tool.listen_verdict(visits, SERVER, 443, 8883)
    assert said in verdict
    assert unsaid not in verdict
    assert "\n" not in verdict


def test_connections_left_out_of_the_verdict_are_counted() -> None:
    verdict = tool.listen_verdict([visit_of(8883, "")], SERVER, 443, 8883)
    assert "1 connection" in verdict


def test_a_refused_visit_of_the_unit_is_not_of_another_address() -> None:
    visits = [visit_of(443, SERVER), visit_of(8883, "", tls_completed=False)]
    verdict = tool.listen_verdict(visits, SERVER, 443, 8883)
    assert "TLS was refused or abandoned at (no name):8883" in verdict
    assert "8883 had no completed visit" in verdict
    assert "other addresses" not in verdict


def test_listen_stops_when_the_name_has_no_answer(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(tool, "resolve", lambda name: [])
    assert tool.main(["listen", "--server", SERVER]) == 2
    assert SERVER in capsys.readouterr().err


def test_the_help_shows_run_b(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit):
        tool.main(["--help"])
    assert SERVER in capsys.readouterr().out
