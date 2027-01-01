"""Com uma chave embutida, quem diz qual commit instalar é o manifesto assinado, e não o ramo."""

import base64
import hashlib
import json
import logging
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from tests.support_self_update import NEW as RELEASE
from tests.support_self_update import OLD, Installation, make_zip, repo_files
from uniover_agent.adapters import current_pointer
from uniover_agent.adapters import self_update as module
from uniover_agent.adapters.self_update import self_update
from uniover_agent.adapters.update_basics import UpdateResult, read_version

BRANCH_HEAD = "c" * 40
SIGNED_AT = 1_700_000_000
EXPIRES = SIGNED_AT + 90 * 86_400


def public_of(key: Ed25519PrivateKey) -> str:
    raw = key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return base64.b64encode(raw).decode("ascii")


class SignedPc:
    """Um PC com a versão 0.89.3, um Release assinado mais novo e o ramo já adiante dele."""

    def __init__(self, base: Path) -> None:
        self.key = Ed25519PrivateKey.generate()
        self.pc = Installation(base / "UniOver")
        self.source = self.pc.source
        self.install_version("0.89.3")
        self.archive = base / "release.zip"
        make_zip(self.archive, repo_files("nova"))
        self.branch_reads = 0

    def install_version(self, version: str) -> None:
        (self.source / "pyproject.toml").write_text(
            f'[project]\nname = "uniover-agent"\nversion = "{version}"\n', encoding="utf-8"
        )

    def fields(self, **changes: Any) -> dict[str, Any]:
        commit = changes.get("commit", RELEASE)
        return {
            "format": 1,
            "version": "0.90.0",
            "commit": commit,
            "archiveSha256": hashlib.sha256(self.archive.read_bytes()).hexdigest(),
            "archiveUrl": module.archive_url(commit),
            "sequence": SIGNED_AT,
            "expires": EXPIRES,
        } | changes

    def sign(self, fields: dict[str, Any], key: Ed25519PrivateKey | None = None) -> bytes:
        signature = (key or self.key).sign(module._manifest_message(fields))
        return json.dumps(
            fields | {"signature": base64.b64encode(signature).decode("ascii")}
        ).encode("ascii")

    def branch_head(self) -> str:
        self.branch_reads += 1
        return BRANCH_HEAD

    def download(self, sha: str, destination: Path) -> None:
        self.pc.downloads.append(sha)
        destination.write_bytes(self.archive.read_bytes())

    def update(
        self, manifest: bytes, *, now: float = SIGNED_AT + 60, **options: Any
    ) -> UpdateResult:
        return self_update(
            self.source,
            fetch_latest=self.branch_head,
            fetch_signed_manifest=lambda: manifest,
            download=self.download,
            run_sync=self.pc.run_sync,
            run_check=self.pc.run_check,
            verify_files=lambda archive, sha: True,
            free_bytes=lambda folder: 10**12,
            wall=lambda: now,
            **options,
        )


@pytest.fixture
def signed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> SignedPc:
    pc = SignedPc(tmp_path)
    monkeypatch.setattr(module, "MANIFEST_PUBLIC_KEYS", (public_of(pc.key),))
    monkeypatch.setattr(module, "files_reader", lambda: lambda sha: None)
    return pc


def test_the_release_of_the_manifest_is_installed_without_asking_for_the_branch(
    signed: SignedPc,
) -> None:
    result = signed.update(signed.sign(signed.fields()))
    assert result == UpdateResult(True, "agente atualizado")
    assert result.latest == RELEASE
    assert signed.pc.downloads == [RELEASE]
    assert read_version(signed.source) == RELEASE
    assert signed.branch_reads == 0
    assert module.accepted_sequence(signed.source) == (SIGNED_AT, RELEASE)


def test_the_default_target_never_reads_the_channel_head(
    signed: SignedPc, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(channel: str) -> str:
        raise AssertionError("o ramo do canal não é consultado")

    monkeypatch.setattr(module, "latest_commit", refuse)
    manifest = signed.sign(signed.fields(commit=OLD))
    result = self_update(signed.source, fetch_signed_manifest=lambda: manifest)
    assert result.outcome == "up_to_date"


def test_the_installed_commit_is_up_to_date(signed: SignedPc) -> None:
    result = signed.update(signed.sign(signed.fields(commit=OLD)))
    assert (result.outcome, result.latest) == ("up_to_date", OLD)
    assert signed.pc.downloads == []
    assert signed.branch_reads == 0


@pytest.mark.parametrize("installed", ["0.90.0", "0.90.1", "0.100.0", "1.0.0"])
@pytest.mark.parametrize("staged", [False, True])
def test_a_release_that_is_not_newer_keeps_the_installed_version(
    installed: str, staged: bool, signed: SignedPc
) -> None:
    signed.install_version(installed)
    result = signed.update(signed.sign(signed.fields()), staged=staged)
    # O estado compara `latest` com o instalado: o PC adiante do Release está em dia.
    assert (result.outcome, result.latest) == ("up_to_date", OLD)
    assert signed.pc.downloads == []
    assert module.accepted_sequence(signed.source) is None


def test_versions_are_compared_as_numbers(signed: SignedPc) -> None:
    signed.install_version("0.9.10")
    assert signed.update(signed.sign(signed.fields(version="0.10.0"))).updated


def test_a_newer_manifest_does_not_go_back_from_a_newer_version(signed: SignedPc) -> None:
    earlier = module.SignedManifest("0.89.0", "d" * 40, "0" * 64, "u", SIGNED_AT - 1)
    module.record_manifest_sequence(signed.source, earlier)
    signed.install_version("0.90.0")
    result = signed.update(signed.sign(signed.fields()))
    assert result.outcome == "up_to_date"
    assert signed.pc.downloads == []


def test_an_unreadable_installed_version_receives_the_release(signed: SignedPc) -> None:
    (signed.source / "pyproject.toml").write_text("[project\n", encoding="utf-8")
    assert signed.update(signed.sign(signed.fields())).updated


def test_a_lower_sequence_is_refused(signed: SignedPc) -> None:
    accepted = module.SignedManifest("0.89.3", OLD, "0" * 64, "u", SIGNED_AT + 1)
    module.record_manifest_sequence(signed.source, accepted)
    result = signed.update(signed.sign(signed.fields()))
    assert result.rejected
    assert "rebaixamento" in result.message
    assert signed.pc.downloads == []


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("version", "9.0.0"),
        ("commit", BRANCH_HEAD),
        ("archiveSha256", "3" * 64),
        ("sequence", SIGNED_AT + 5),
        ("expires", EXPIRES + 5),
    ],
)
def test_a_changed_field_is_refused_by_the_signature(
    field: str, value: str | int, signed: SignedPc
) -> None:
    document = json.loads(signed.sign(signed.fields()))
    document[field] = value
    result = signed.update(json.dumps(document).encode("ascii"))
    assert result.rejected
    assert "assinatura do manifesto não confere" in result.message
    assert signed.pc.downloads == []


def test_another_key_is_refused(signed: SignedPc) -> None:
    result = signed.update(signed.sign(signed.fields(), Ed25519PrivateKey.generate()))
    assert result.rejected
    assert "assinatura do manifesto não confere" in result.message
    assert signed.pc.downloads == []


@pytest.mark.parametrize("signature", ["não é base64", "AAA", ""])
def test_a_malformed_signature_is_refused(signature: str, signed: SignedPc) -> None:
    document = json.loads(signed.sign(signed.fields())) | {"signature": signature}
    result = signed.update(json.dumps(document).encode("ascii"))
    assert result.rejected
    assert signed.pc.downloads == []


@pytest.mark.parametrize("expires", ["1700000000", 1.5, True, None, 0])
def test_an_expiry_that_is_not_a_positive_integer_is_refused(
    expires: object, signed: SignedPc
) -> None:
    result = signed.update(signed.sign(signed.fields(expires=expires)))
    assert result.rejected
    assert "formato inválido" in result.message


def test_a_manifest_without_expiry_is_refused(signed: SignedPc) -> None:
    fields = signed.fields()
    del fields["expires"]
    result = signed.update(signed.sign(fields))
    assert result.rejected
    assert "campos inesperados" in result.message


@pytest.mark.parametrize("version", ["0.90", "0.90.0-rc1", "teste", "00.90.0"])
def test_a_version_that_cannot_be_compared_is_refused(version: str, signed: SignedPc) -> None:
    result = signed.update(signed.sign(signed.fields(version=version)))
    assert result.rejected
    assert "formato inválido" in result.message


def test_an_expired_manifest_installs_and_warns_once(
    signed: SignedPc, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.WARNING):
        result = signed.update(signed.sign(signed.fields()), now=EXPIRES + 1)
    assert result.updated
    assert "passou da validade" in result.message
    assert read_version(signed.source) == RELEASE
    assert len([r for r in caplog.records if "passou da validade" in r.message]) == 1


def test_every_result_of_an_expired_manifest_says_so(signed: SignedPc) -> None:
    def offline(sha: str, destination: Path) -> None:
        raise module.SelfUpdateError("sem rede")

    late = EXPIRES + 1
    manifest = signed.sign(signed.fields())
    current = signed.update(signed.sign(signed.fields(commit=OLD)), now=late)
    signed.download = offline  # type: ignore[method-assign]
    failed = signed.update(manifest, now=late)
    assert (current.outcome, failed.outcome) == ("up_to_date", "failed")
    assert "passou da validade" in current.message
    assert "sem rede" in failed.message
    assert "passou da validade" in failed.message


@pytest.mark.parametrize("now", [0.0, EXPIRES - 1, EXPIRES])
def test_a_clock_before_the_expiry_does_not_warn(now: float, signed: SignedPc) -> None:
    result = signed.update(signed.sign(signed.fields()), now=now)
    assert result.updated
    assert "validade" not in result.message


def test_a_blocked_commit_stays_blocked(signed: SignedPc) -> None:
    blocked = signed.pc.base / "runtime" / module.BLOCKED_VERSIONS_FILE
    blocked.parent.mkdir(exist_ok=True)
    blocked.write_text(RELEASE + "\n", encoding="utf-8")
    result = signed.update(signed.sign(signed.fields()))
    assert (result.outcome, result.blocked) == ("blocked", RELEASE)
    assert signed.pc.downloads == []


def test_the_release_can_be_prepared_beside_the_running_version(signed: SignedPc) -> None:
    make_zip(
        signed.archive,
        repo_files("nova") | {f"uniover-{RELEASE}/apps/agent/tools/run-agent.ps1": "# novo"},
    )

    def run_sync(source: Path) -> None:
        # Uma versão só conta como preparada com o ambiente dela no lugar.
        scripts = module.candidate_env(source) / "Scripts"
        scripts.mkdir(parents=True)
        (scripts / "python.exe").write_bytes(b"")

    signed.pc.run_sync = run_sync  # type: ignore[method-assign]
    manifest = signed.sign(signed.fields())
    assert signed.update(manifest, staged=True).outcome == "prepared"
    # A segunda checagem encontra a versão pronta e não baixa de novo.
    assert signed.update(manifest, staged=True).outcome == "prepared"
    assert signed.pc.downloads == [RELEASE]
    prepared = current_pointer.read_prepared(signed.pc.base)
    assert prepared is not None
    assert prepared.sha == RELEASE


def test_without_a_key_the_channel_is_followed(
    signed: SignedPc, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(module, "MANIFEST_PUBLIC_KEYS", ())
    make_zip(signed.archive, repo_files("ramo"), comment=BRANCH_HEAD)
    result = signed.update(b"not read")
    assert result == UpdateResult(True, "agente atualizado")
    assert signed.branch_reads == 1
    assert signed.pc.downloads == [BRANCH_HEAD]
