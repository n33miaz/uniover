"""Second signature (ML-DSA-65) of the update manifest: signer, release file and agent check."""

import argparse
import base64
import contextlib
import json
import re
import subprocess
from collections.abc import Callable
from contextlib import AbstractContextManager
from pathlib import Path
from typing import Any

import httpx
import pytest
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
from cryptography.hazmat.primitives.asymmetric.mldsa import MLDSA65PrivateKey

from tests.support_self_update import NEW as RELEASE
from tests.test_self_update_signed_target import SignedPc
from tests.test_sign_agent_manifest import AGENT, COMMIT, load_tool, verify
from uniover_agent.adapters import self_update as module
from uniover_agent.adapters.self_update import SelfUpdateError, UpdateRejected, read_manifest
from uniover_agent.adapters.update_basics import DRILL_ENV

tool = load_tool()


def seed_text(key: Ed25519PrivateKey | MLDSA65PrivateKey) -> str:
    return base64.b64encode(key.private_bytes_raw()).decode("ascii")


class Publisher:
    """Signs a release with new keys, as the publication job does."""

    def __init__(self, folder: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        self.key = Ed25519PrivateKey.generate()
        self.key_pq = MLDSA65PrivateKey.generate()
        self.public = tool.public_text(self.key)
        self.public_pq = tool.public_text(self.key_pq)
        self.manifest = folder / module.MANIFEST_NAME
        self.signature_pq = folder / module.MANIFEST_SIGNATURE_PQ_NAME
        self.patch = monkeypatch

    def sign(self, secret_pq: str | None = None) -> int:
        self.patch.setenv("AGENT_SIGNING_KEY", seed_text(self.key))
        self.patch.setenv(
            "AGENT_SIGNING_KEY_PQ", seed_text(self.key_pq) if secret_pq is None else secret_pq
        )
        args = tool.parser().parse_args(
            [
                "sign",
                "--version=1.2.3",
                f"--commit={COMMIT}",
                f"--archive-sha256={'b' * 64}",
                f"--archive-url={module.archive_url(COMMIT)}",
                "--sequence=1",
                f"--output={self.manifest}",
            ]
        )
        code = int(tool.sign(args))
        self.patch.delenv("AGENT_SIGNING_KEY")
        self.patch.delenv("AGENT_SIGNING_KEY_PQ")
        return code

    def embed(self, *, pq: bool = True) -> None:
        self.patch.setattr(module, "MANIFEST_PUBLIC_KEYS", (self.public,))
        self.patch.setattr(module, "MANIFEST_PUBLIC_KEYS_PQ", (self.public_pq,) if pq else ())


@pytest.fixture
def publisher(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Publisher:
    return Publisher(tmp_path, monkeypatch)


def read_manifest_0_90_0(data: bytes, public_keys: tuple[str, ...]) -> dict[str, Any]:
    """`read_manifest` of version 0.90.0 up to the signature, frozen: it runs on installed PCs."""
    document = json.loads(data.decode("utf-8"))
    if not isinstance(document, dict):
        raise UpdateRejected("o manifesto assinado não é um objeto")
    if set(document) != {
        "format",
        "version",
        "commit",
        "archiveSha256",
        "archiveUrl",
        "sequence",
        "expires",
        "signature",
    }:
        raise UpdateRejected("o manifesto assinado tem campos inesperados")
    signature = document.pop("signature")
    message = json.dumps(document, ensure_ascii=True, separators=(",", ":"), sort_keys=True)
    for encoded_key in public_keys:
        try:
            Ed25519PublicKey.from_public_bytes(base64.b64decode(encoded_key, validate=True)).verify(
                base64.b64decode(signature, validate=True), message.encode("ascii")
            )
        except ValueError, InvalidSignature:
            continue
        return document
    raise UpdateRejected("a assinatura do manifesto não confere")


def test_version_0_90_0_refuses_an_extra_field_and_reads_the_manifest_with_a_separate_file(
    publisher: Publisher,
) -> None:
    assert publisher.sign() == 0
    data = publisher.manifest.read_bytes()
    assert read_manifest_0_90_0(data, (publisher.public,))["commit"] == COMMIT
    extended = json.dumps(json.loads(data) | {"signaturePq": "x"}).encode("ascii")
    with pytest.raises(UpdateRejected, match="campos inesperados"):
        read_manifest_0_90_0(extended, (publisher.public,))


def test_both_signatures_cover_the_same_bytes(publisher: Publisher) -> None:
    assert publisher.sign() == 0
    fields = json.loads(publisher.manifest.read_bytes())
    signature = base64.b64decode(fields.pop("signature"))
    message = module._manifest_message(fields)
    publisher.key.public_key().verify(signature, message)
    publisher.key_pq.public_key().verify(
        base64.b64decode(publisher.signature_pq.read_bytes()), message
    )


def test_without_the_second_secret_the_release_is_signed_as_before(publisher: Publisher) -> None:
    assert publisher.sign() == 0
    both = publisher.manifest.read_bytes()
    publisher.signature_pq.unlink()
    # GitHub passes a missing secret as an empty variable.
    assert publisher.sign(secret_pq="") == 0
    assert publisher.manifest.read_bytes() == both
    assert not publisher.signature_pq.exists()


def test_an_invalid_second_secret_signs_nothing_and_is_not_shown(
    publisher: Publisher, capsys: pytest.CaptureFixture[str]
) -> None:
    assert publisher.sign(secret_pq="bm90LWEtc2VlZA==") == 2
    assert not publisher.manifest.exists()
    assert "bm90LWEtc2VlZA==" not in "".join(capsys.readouterr())


def test_the_embedded_list_is_empty() -> None:
    # A key enters this list only in a release after one that carried both signatures (ADR 0018).
    assert module.MANIFEST_PUBLIC_KEYS_PQ == ()


def test_with_the_empty_list_the_second_signature_is_ignored(publisher: Publisher) -> None:
    publisher.sign()
    publisher.embed(pq=False)
    data = publisher.manifest.read_bytes()
    assert read_manifest(data, COMMIT) == read_manifest(data, COMMIT, b"wrong")


def wrong_signatures(publisher: Publisher) -> dict[str, bytes | None]:
    good = publisher.signature_pq.read_bytes()
    message = b"another message"
    return {
        "missing": None,
        "empty": b"",
        "not base64": b"\xff!",
        "truncated": base64.b64encode(base64.b64decode(good)[:-1]),
        "other message": base64.b64encode(publisher.key_pq.sign(message)),
        "other key": base64.b64encode(MLDSA65PrivateKey.generate().sign(message)),
        "ed25519": json.loads(publisher.manifest.read_bytes())["signature"].encode("ascii"),
    }


def test_with_a_key_embedded_both_signatures_are_required(publisher: Publisher) -> None:
    publisher.sign()
    publisher.embed()
    data = publisher.manifest.read_bytes()
    good = publisher.signature_pq.read_bytes()
    assert read_manifest(data, COMMIT, good).commit == COMMIT
    for name, wrong in wrong_signatures(publisher).items():
        with pytest.raises(UpdateRejected, match="pós-quântica"):
            read_manifest(data, COMMIT, wrong)
            pytest.fail(name)
    # The Ed25519 signature stays required next to a valid second one.
    document = json.loads(data) | {"signature": base64.b64encode(b"0" * 64).decode("ascii")}
    with pytest.raises(UpdateRejected, match="assinatura do manifesto não confere"):
        read_manifest(json.dumps(document).encode("ascii"), COMMIT, good)


def test_any_key_of_the_list_is_accepted_during_a_rotation(
    publisher: Publisher, monkeypatch: pytest.MonkeyPatch
) -> None:
    publisher.sign()
    publisher.embed()
    other = tool.public_text(MLDSA65PrivateKey.generate())
    monkeypatch.setattr(module, "MANIFEST_PUBLIC_KEYS_PQ", ("invalid", other, publisher.public_pq))
    good = publisher.signature_pq.read_bytes()
    assert read_manifest(publisher.manifest.read_bytes(), COMMIT, good).commit == COMMIT


def test_a_second_key_alone_never_opens_the_unsigned_path(
    publisher: Publisher, monkeypatch: pytest.MonkeyPatch
) -> None:
    publisher.sign()
    publisher.embed()
    monkeypatch.setattr(module, "MANIFEST_PUBLIC_KEYS", ())
    assert module.signature_required()
    with pytest.raises(UpdateRejected):
        read_manifest(publisher.manifest.read_bytes(), COMMIT, publisher.signature_pq.read_bytes())


def unavailable() -> bytes:
    raise SelfUpdateError("HTTPStatusError")


def not_expected() -> bytes:
    raise AssertionError("the second signature is not fetched without an embedded key")


@pytest.mark.parametrize("ed25519", [True, False], ids=["with ed25519 key", "without keys"])
def test_the_update_with_the_empty_list_never_asks_for_the_second_signature(
    ed25519: bool, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    pc = SignedPc(tmp_path)
    monkeypatch.setattr(module, "files_reader", lambda: lambda sha: None)
    monkeypatch.setattr(
        module, "MANIFEST_PUBLIC_KEYS", (tool.public_text(pc.key),) if ed25519 else ()
    )
    monkeypatch.setattr(pc, "branch_head", lambda: RELEASE)
    assert pc.update(pc.sign(pc.fields()), fetch_signature_pq=not_expected).updated
    assert len(pc.pc.downloads) == 1


def test_the_update_with_a_key_embedded_needs_both_signatures(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    pc = SignedPc(tmp_path)
    key_pq = MLDSA65PrivateKey.generate()
    monkeypatch.setattr(module, "files_reader", lambda: lambda sha: None)
    monkeypatch.setattr(module, "MANIFEST_PUBLIC_KEYS", (tool.public_text(pc.key),))
    monkeypatch.setattr(module, "MANIFEST_PUBLIC_KEYS_PQ", (tool.public_text(key_pq),))
    manifest = pc.sign(pc.fields())
    assert not pc.update(manifest, fetch_signature_pq=unavailable).updated
    assert pc.update(manifest, fetch_signature_pq=lambda: b"wrong").rejected
    assert pc.pc.downloads == []
    signature = base64.b64encode(key_pq.sign(module._manifest_message(pc.fields())))
    assert pc.update(manifest, fetch_signature_pq=lambda: signature).updated
    assert pc.pc.downloads == [RELEASE]


def test_the_second_signature_comes_from_the_same_release(monkeypatch: pytest.MonkeyPatch) -> None:
    assert (
        module.MANIFEST_SIGNATURE_PQ_URL.rsplit("/", 1)[0] == module.MANIFEST_URL.rsplit("/", 1)[0]
    )
    monkeypatch.setenv(DRILL_ENV, "1")
    monkeypatch.setenv(module.DRILL_SOURCE_ENV, "http://127.0.0.1:5555")
    assert module.manifest_signature_pq_url() == "http://127.0.0.1:5555/manifest-pq"


def test_a_release_without_the_second_file_is_reported_as_a_failed_download(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    asked: list[str] = []

    def answer(method: str, url: str, **options: Any) -> AbstractContextManager[httpx.Response]:
        asked.append(url)
        found = url == module.MANIFEST_URL
        return contextlib.nullcontext(
            httpx.Response(200 if found else 404, content=b"x", request=httpx.Request(method, url))
        )

    monkeypatch.setattr(httpx, "stream", answer)
    assert module.fetch_manifest() == b"x"
    with pytest.raises(SelfUpdateError, match=r"pós-quântica do manifesto \(HTTPStatusError\)"):
        module.fetch_manifest_signature_pq()
    assert asked == [module.MANIFEST_URL, module.MANIFEST_SIGNATURE_PQ_URL]


@pytest.mark.parametrize(
    ("embedded", "embedded_pq", "secret", "secret_pq", "action", "text"),
    [
        ((), (), None, None, "ok", ""),
        (("a",), (), "a", None, "ok", ""),
        ((), (), "a", "pq", "ok", "pq"),
        ((), (), None, "pq", "ok", "sozinho não assina"),
        (("a",), ("pq",), "a", "pq", "ok", ""),
        (("a",), ("pq",), "a", None, "fail", "não está cadastrado"),
        (("a",), ("pq",), "a", "other", "fail", "não está embutida"),
        ((), ("pq",), "a", "pq", "fail", "exige as duas"),
    ],
)
def test_a_release_that_would_lock_the_agents_out_fails(  # noqa: PLR0913, PLR0917 - one column per input
    embedded: tuple[str, ...],
    embedded_pq: tuple[str, ...],
    secret: str | None,
    secret_pq: str | None,
    action: str,
    text: str,
) -> None:
    result = tool.decide_activation_pq(embedded, embedded_pq, secret, secret_pq)
    assert result[0] == action
    assert text in result[1]
    assert bool(result[1]) == bool(text)


def test_the_activation_command_stops_a_release_without_the_second_secret(
    publisher: Publisher, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    publisher.embed()
    monkeypatch.setenv("AGENT_SIGNING_KEY", seed_text(publisher.key))
    monkeypatch.setenv("AGENT_SIGNING_KEY_PQ", "")
    assert tool.activation() == 1
    assert "AGENT_SIGNING_KEY_PQ" in capsys.readouterr().err
    monkeypatch.setenv("AGENT_SIGNING_KEY_PQ", "invalid")
    assert tool.activation() == 2
    monkeypatch.setenv("AGENT_SIGNING_KEY_PQ", seed_text(publisher.key_pq))
    capsys.readouterr()
    assert tool.activation() == 0
    assert capsys.readouterr().out == "sign\n"


def test_a_public_release_is_checked_with_both_signatures(publisher: Publisher) -> None:
    publisher.sign()
    publisher.embed()
    assert verify(publisher.manifest) == 0
    publisher.signature_pq.unlink()
    assert verify(publisher.manifest) == 1
    publisher.embed(pq=False)
    assert verify(publisher.manifest) == 0


def key_args(*extra: str) -> argparse.Namespace:
    args: argparse.Namespace = tool.parser().parse_args(["generate-key", *extra])
    return args


class FakeGh:
    def __init__(self, existing: str = "", *, list_code: int = 0, set_code: int = 0) -> None:
        self.existing, self.codes = existing, {"list": list_code, "set": set_code}
        self.calls: list[list[str]] = []
        self.stored = ""

    def __call__(
        self, command: list[str], *, input: str = "", **options: Any
    ) -> subprocess.CompletedProcess[str]:
        self.calls.append(command)
        self.stored = input or self.stored
        return subprocess.CompletedProcess(command, self.codes[command[2]], self.existing, None)


@pytest.mark.parametrize(
    ("algorithm", "secret", "read"),
    [
        ("ed25519", "AGENT_SIGNING_KEY", tool.encoded_private_key),
        ("ml-dsa-65", "AGENT_SIGNING_KEY_PQ", tool.encoded_private_key_pq),
    ],
)
def test_a_new_private_key_only_goes_to_the_secret(
    algorithm: str, secret: str, read: Callable[[str], Any], capsys: pytest.CaptureFixture[str]
) -> None:
    gh = FakeGh()
    assert tool.generate_key(key_args("--algorithm", algorithm), run=gh) == 0
    output = "".join(capsys.readouterr())
    assert gh.calls[-1][:4] == ["gh", "secret", "set", secret]
    assert gh.calls[-1][gh.calls[-1].index("--env") + 1] == "production"
    assert tool.public_text(read(gh.stored)) in output
    assert gh.stored not in output
    assert all(gh.stored not in part for call in gh.calls for part in call)


@pytest.mark.parametrize(
    "gh",
    [FakeGh("OTHER\nAGENT_SIGNING_KEY_PQ\n"), FakeGh(list_code=1), FakeGh(set_code=1)],
    ids=["existing", "list fails", "set fails"],
)
def test_an_existing_or_failed_secret_is_reported_without_the_key(
    gh: FakeGh, capsys: pytest.CaptureFixture[str]
) -> None:
    assert tool.generate_key(key_args("--algorithm", "ml-dsa-65"), run=gh) != 0
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "erro:" in captured.err
    assert not gh.stored or gh.stored not in captured.err
    assert bool(gh.stored) == (gh.codes["set"] == 1)


@pytest.mark.parametrize("name", ["AGENT_SIGNING_KEY_PQ", "agent_signing_key_pq"])
def test_an_existing_secret_is_never_replaced_under_another_case(name: str) -> None:
    gh = FakeGh("Agent_Signing_Key_PQ\n")
    args = key_args("--algorithm", "ml-dsa-65", "--name", name)
    assert tool.generate_key(args, run=gh) == 1
    assert [call[2] for call in gh.calls] == ["list"]


def test_a_secret_name_is_stored_in_upper_case() -> None:
    gh = FakeGh()
    assert tool.generate_key(key_args("--name", "agent_signing_key_2"), run=gh) == 0
    assert gh.calls[-1][:4] == ["gh", "secret", "set", "AGENT_SIGNING_KEY_2"]


@pytest.mark.parametrize("name", ["1KEY", "A-KEY", "A KEY", "--env", "KEY\n"])
def test_an_invalid_secret_name_never_reaches_gh(
    name: str, capsys: pytest.CaptureFixture[str]
) -> None:
    gh = FakeGh()
    args = key_args()
    args.name = name
    assert tool.generate_key(args, run=gh) == 2
    assert gh.calls == []
    assert "erro:" in capsys.readouterr().err


def test_a_rotation_stores_the_new_key_under_another_name() -> None:
    gh = FakeGh("AGENT_SIGNING_KEY_PQ\n")
    args = key_args("--algorithm", "ml-dsa-65", "--name", "AGENT_SIGNING_KEY_PQ_2")
    assert tool.generate_key(args, run=gh) == 0
    assert gh.calls[-1][:4] == ["gh", "secret", "set", "AGENT_SIGNING_KEY_PQ_2"]


def test_the_workflow_signs_and_attaches_the_second_file() -> None:
    workflow = (AGENT.parent.parent / ".github/workflows/deploy.yml").read_text(encoding="utf-8")
    job = re.split(r"\n  publish:\n", workflow.split("\n  sign_agent_manifest:\n")[1])[0]
    assert "AGENT_SIGNING_KEY_PQ: ${{ secrets.AGENT_SIGNING_KEY_PQ }}" in job
    assert "for name in uniover-agent-manifest.mldsa65 uniover-agent-manifest.json" in job
    assert module.MANIFEST_SIGNATURE_PQ_NAME == str(
        Path(module.MANIFEST_NAME).with_suffix(tool.PQ_SUFFIX)
    )
