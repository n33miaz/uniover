"""Bordas do verificador de assinatura do APK do TV Livre: ZIP, blocos, listas e chaves."""

import hashlib
import io
import struct
import time
import zipfile
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa
from cryptography.x509.oid import NameOID

from uniover_agent.adapters import tv_livre_signer
from uniover_agent.adapters.tv_livre_signer import ApkSignerVerifier
from uniover_agent.ports.tv_livre import LauncherApkError

PSS_SHA256 = 0x0101
PSS_SHA512 = 0x0102
PKCS1_SHA256 = 0x0103
PKCS1_SHA512 = 0x0104
ECDSA_SHA256 = 0x0201
ECDSA_SHA512 = 0x0202
V2_ID = 0x7109871A
V3_ID = 0xF05368C0
MAGIC = b"APK Sig Block 42"
FOOTER = 24

_HASH: dict[int, type[hashes.SHA256] | type[hashes.SHA512]] = {
    PSS_SHA256: hashes.SHA256,
    PKCS1_SHA256: hashes.SHA256,
    ECDSA_SHA256: hashes.SHA256,
    PSS_SHA512: hashes.SHA512,
    PKCS1_SHA512: hashes.SHA512,
    ECDSA_SHA512: hashes.SHA512,
}


def u32(value: int) -> bytes:
    return struct.pack("<I", value)


def u64(value: int) -> bytes:
    return struct.pack("<Q", value)


def lp(value: bytes) -> bytes:
    return u32(len(value)) + value


def record(algorithm: int, value: bytes) -> bytes:
    return lp(u32(algorithm) + lp(value))


@pytest.fixture(scope="module")
def rsa_key() -> rsa.RSAPrivateKey:
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


@pytest.fixture(scope="module")
def ec_key() -> ec.EllipticCurvePrivateKey:
    return ec.generate_private_key(ec.SECP256R1())


def certificate(key: rsa.RSAPrivateKey | ec.EllipticCurvePrivateKey) -> bytes:
    now = datetime.now(UTC)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Teste borda")])
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=1))
        .not_valid_after(now + timedelta(days=1))
        .sign(key, hashes.SHA256())
    )
    return cert.public_bytes(serialization.Encoding.DER)


def spki(key: rsa.RSAPrivateKey | ec.EllipticCurvePrivateKey) -> bytes:
    return key.public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
    )


def sign(key: rsa.RSAPrivateKey | ec.EllipticCurvePrivateKey, algorithm: int, data: bytes) -> bytes:
    hash_algorithm = _HASH[algorithm]()
    if isinstance(key, ec.EllipticCurvePrivateKey):
        return key.sign(data, ec.ECDSA(hash_algorithm))
    if algorithm in {PSS_SHA256, PSS_SHA512}:
        pss = padding.PSS(mgf=padding.MGF1(hash_algorithm), salt_length=hash_algorithm.digest_size)
        return key.sign(data, pss, hash_algorithm)
    return key.sign(data, padding.PKCS1v15(), hash_algorithm)


def unsigned_parts() -> tuple[bytes, bytes, bytes]:
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        entry = zipfile.ZipInfo("classes.dex", date_time=(2026, 1, 1, 0, 0, 0))
        archive.writestr(entry, b"conteudo do launcher")
    data = output.getvalue()
    eocd = data.rfind(b"PK\x05\x06")
    central_offset = struct.unpack_from("<I", data, eocd + 16)[0]
    return data[:central_offset], data[central_offset:eocd], data[eocd:]


def content_digest(algorithm: int) -> bytes:
    before, central, eocd = unsigned_parts()
    hash_cls = _HASH[algorithm]
    chunks = []
    for section in (before, central, eocd):
        digest = hashes.Hash(hash_cls())
        digest.update(b"\xa5" + u32(len(section)) + section)
        chunks.append(digest.finalize())
    digest = hashes.Hash(hash_cls())
    digest.update(b"\x5a" + u32(len(chunks)) + b"".join(chunks))
    return digest.finalize()


def signer_blob(  # noqa: PLR0913
    key: rsa.RSAPrivateKey | ec.EllipticCurvePrivateKey,
    *,
    algorithms: tuple[int, ...] = (PSS_SHA256,),
    digest_entries: list[tuple[int, bytes]] | None = None,
    signature_entries: list[tuple[int, bytes]] | None = None,
    certs: list[bytes] | None = None,
    v3: bool = False,
    outer_sdk: tuple[int, int] = (21, 35),
    inner_sdk: tuple[int, int] = (21, 35),
    declared: bytes | None = None,
    extra: bytes = b"",
    bad_signature: bool = False,
) -> bytes:
    if digest_entries is None:
        digest_entries = [(a, content_digest(a)) for a in algorithms]
    if certs is None:
        certs = [certificate(key)]
    signed = lp(b"".join(record(a, d) for a, d in digest_entries))
    signed += lp(b"".join(lp(c) for c in certs))
    if v3:
        signed += u32(inner_sdk[0]) + u32(inner_sdk[1])
    signed += lp(b"")
    if signature_entries is None:
        signature_entries = [(a, sign(key, a, signed)) for a in algorithms]
    if bad_signature:
        signature_entries = [(a, bytes([s[0] ^ 1]) + s[1:]) for a, s in signature_entries]
    blob = lp(signed)
    if v3:
        blob += u32(outer_sdk[0]) + u32(outer_sdk[1])
    blob += lp(b"".join(record(a, s) for a, s in signature_entries))
    blob += lp(spki(key) if declared is None else declared)
    return blob + extra


def block_value(signers: list[bytes]) -> bytes:
    return lp(b"".join(lp(s) for s in signers))


def pair(block_id: int, value: bytes) -> bytes:
    return u64(4 + len(value)) + u32(block_id) + value


def assemble(
    path: Path,
    pairs: list[bytes],
    *,
    head_size: int | None = None,
    footer_size: int | None = None,
    magic: bytes = MAGIC,
) -> None:
    before, central, eocd = unsigned_parts()
    pair_data = b"".join(pairs)
    size = len(pair_data) + FOOTER
    block = u64(size if head_size is None else head_size) + pair_data
    block += u64(size if footer_size is None else footer_size) + magic
    final_eocd = bytearray(eocd)
    struct.pack_into("<I", final_eocd, 16, len(before) + len(block))
    path.write_bytes(before + block + central + final_eocd)


def v2_apk(path: Path, signers: list[bytes], **kwargs: int | bytes | None) -> None:
    assemble(path, [pair(V2_ID, block_value(signers))], **kwargs)  # type: ignore[arg-type]


async def refuse_code(apk: Path, pin: str = "00" * 32) -> str:
    with pytest.raises(LauncherApkError) as raised:
        await ApkSignerVerifier(pinned=pin)(apk)
    return raised.value.code


def pin_of(key: rsa.RSAPrivateKey | ec.EllipticCurvePrivateKey, cert: bytes | None = None) -> str:
    return hashlib.sha256(cert or certificate(key)).hexdigest()


def test_the_unsigned_zip_does_not_depend_on_the_clock(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(time, "time", lambda: 1_000_000_000.0)
    first = unsigned_parts()
    monkeypatch.setattr(time, "time", lambda: 1_000_000_002.0)

    assert unsigned_parts() == first


# --- algoritmos aceitos -------------------------------------------------------------------------


async def test_ecdsa_and_sha512_algorithms_are_accepted(
    tmp_path: Path, ec_key: ec.EllipticCurvePrivateKey, rsa_key: rsa.RSAPrivateKey
) -> None:
    cert_ec = certificate(ec_key)
    apk = tmp_path / "ec.apk"
    v2_apk(
        apk,
        [signer_blob(ec_key, algorithms=(ECDSA_SHA256, ECDSA_SHA512), certs=[cert_ec])],
    )
    await ApkSignerVerifier(pinned=pin_of(ec_key, cert_ec).upper())(apk)

    cert_rsa = certificate(rsa_key)
    rsa_apk = tmp_path / "rsa.apk"
    v2_apk(
        rsa_apk,
        [signer_blob(rsa_key, algorithms=(PSS_SHA512, PKCS1_SHA512), certs=[cert_rsa])],
    )
    await ApkSignerVerifier(pinned=pin_of(rsa_key, cert_rsa))(rsa_apk)


async def test_a_tampered_ecdsa_signature_is_refused(
    tmp_path: Path, ec_key: ec.EllipticCurvePrivateKey
) -> None:
    apk = tmp_path / "ec.apk"
    v2_apk(apk, [signer_blob(ec_key, algorithms=(ECDSA_SHA256,), bad_signature=True)])

    assert await refuse_code(apk) == "apk_signature_invalid"


async def test_a_tampered_rsa_signature_is_refused(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey
) -> None:
    apk = tmp_path / "rsa.apk"
    v2_apk(apk, [signer_blob(rsa_key, bad_signature=True)])

    assert await refuse_code(apk) == "apk_signature_invalid"


async def test_an_rsa_algorithm_with_an_ec_key_is_refused(
    tmp_path: Path, ec_key: ec.EllipticCurvePrivateKey
) -> None:
    apk = tmp_path / "mixed.apk"
    digest = [(PSS_SHA256, content_digest(PSS_SHA256))]
    v2_apk(
        apk,
        [signer_blob(ec_key, digest_entries=digest, signature_entries=[(PSS_SHA256, b"x" * 64)])],
    )

    assert await refuse_code(apk) == "apk_signature_invalid"


async def test_an_ecdsa_algorithm_with_an_rsa_key_is_refused(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey
) -> None:
    apk = tmp_path / "mixed.apk"
    digest = [(ECDSA_SHA256, content_digest(ECDSA_SHA256))]
    v2_apk(
        apk,
        [
            signer_blob(
                rsa_key, digest_entries=digest, signature_entries=[(ECDSA_SHA256, b"x" * 64)]
            )
        ],
    )

    assert await refuse_code(apk) == "apk_signature_invalid"


# --- arquivo e ZIP ------------------------------------------------------------------------------


async def test_a_missing_file_is_reported_as_unavailable(tmp_path: Path) -> None:
    assert await refuse_code(tmp_path / "nao-existe.apk") == "apk_unavailable"


@pytest.mark.parametrize("size", [0, 21])
async def test_a_file_shorter_than_an_end_of_directory_record_is_refused(
    tmp_path: Path, size: int
) -> None:
    apk = tmp_path / "curto.apk"
    apk.write_bytes(b"\x00" * size)

    assert await refuse_code(apk) == "apk_signature_invalid"


async def test_a_file_without_an_end_of_directory_record_is_refused(tmp_path: Path) -> None:
    apk = tmp_path / "lixo.apk"
    apk.write_bytes(b"\x01" * 200)

    assert await refuse_code(apk) == "apk_signature_invalid"


async def test_an_end_record_whose_comment_length_does_not_reach_the_end_is_refused(
    tmp_path: Path,
) -> None:
    apk = tmp_path / "comentario.apk"
    eocd = bytearray(b"PK\x05\x06" + b"\x00" * 16 + struct.pack("<H", 5))
    apk.write_bytes(bytes(b"\x00" * 30) + bytes(eocd))

    assert await refuse_code(apk) == "apk_signature_invalid"


def _patched_eocd(path: Path, *, offset: int | None = None, length: int | None = None) -> None:
    before, central, eocd = unsigned_parts()
    data = bytearray(before + central + eocd)
    base = len(before) + len(central)
    if offset is not None:
        struct.pack_into("<I", data, base + 16, offset)
    if length is not None:
        struct.pack_into("<I", data, base + 12, length)
    path.write_bytes(bytes(data))


@pytest.mark.parametrize(
    ("offset", "length", "message"),
    [
        (0xFFFFFFFF, None, "ZIP64"),
        (None, 0xFFFFFFFF, "ZIP64"),
        (4, None, "diretório"),
        (None, 1, "diretório"),
    ],
    ids=["zip64-offset", "zip64-size", "offset-before-footer", "size-mismatch"],
)
async def test_an_inconsistent_central_directory_is_refused(
    tmp_path: Path, offset: int | None, length: int | None, message: str
) -> None:
    apk = tmp_path / "zip.apk"
    _patched_eocd(apk, offset=offset, length=length)

    with pytest.raises(LauncherApkError) as raised:
        await ApkSignerVerifier(pinned="00" * 32)(apk)

    assert raised.value.code == "apk_signature_invalid"
    assert message in raised.value.message


async def test_a_zip_without_the_signing_block_footer_is_reported_as_missing(
    tmp_path: Path,
) -> None:
    before, central, eocd = unsigned_parts()
    apk = tmp_path / "sem-bloco.apk"
    # O primeiro campo é lido como rodapé: preenche 24 bytes antes do diretório sem a assinatura.
    padded = before + b"\x00" * FOOTER
    final_eocd = bytearray(eocd)
    struct.pack_into("<I", final_eocd, 16, len(padded))
    apk.write_bytes(padded + central + final_eocd)

    assert await refuse_code(apk) == "apk_signature_missing"


# --- tamanho e estrutura do bloco ---------------------------------------------------------------


@pytest.mark.parametrize("footer_size", [0, FOOTER - 1, 1024 * 1024 + 1])
async def test_a_signing_block_with_an_out_of_range_size_is_refused(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey, footer_size: int
) -> None:
    apk = tmp_path / "tamanho.apk"
    v2_apk(apk, [signer_blob(rsa_key)], footer_size=footer_size)

    assert await refuse_code(apk) == "apk_signature_invalid"


async def test_a_signing_block_larger_than_the_file_before_the_directory_is_refused(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey
) -> None:
    apk = tmp_path / "grande.apk"
    v2_apk(apk, [signer_blob(rsa_key)], footer_size=900_000)

    assert await refuse_code(apk) == "apk_signature_invalid"


async def test_a_signing_block_whose_two_sizes_differ_is_refused(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey
) -> None:
    apk = tmp_path / "tamanhos.apk"
    v2_apk(apk, [signer_blob(rsa_key)], head_size=1)

    assert await refuse_code(apk) == "apk_signature_invalid"


async def test_a_wrong_magic_is_reported_as_a_missing_signature(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey
) -> None:
    apk = tmp_path / "magic.apk"
    v2_apk(apk, [signer_blob(rsa_key)], magic=b"APK Sig Block 43")

    assert await refuse_code(apk) == "apk_signature_missing"


async def test_too_many_pairs_are_refused(tmp_path: Path) -> None:
    apk = tmp_path / "pares.apk"
    assemble(apk, [pair(0x1000 + i, b"") for i in range(33)])

    assert await refuse_code(apk) == "apk_signature_invalid"


async def test_a_limit_of_pairs_without_a_v2_block_is_reported_as_missing(tmp_path: Path) -> None:
    apk = tmp_path / "pares-ok.apk"
    assemble(apk, [pair(0x1000 + i, b"") for i in range(32)])

    assert await refuse_code(apk) == "apk_signature_missing"


@pytest.mark.parametrize(
    "raw_pair",
    [u64(3) + b"abc", u64(100) + u32(V2_ID) + b"curto", b"\x01\x02\x03"],
    ids=["smaller-than-id", "larger-than-block", "truncated-length"],
)
async def test_a_malformed_pair_is_refused(tmp_path: Path, raw_pair: bytes) -> None:
    apk = tmp_path / "par.apk"
    assemble(apk, [raw_pair])

    assert await refuse_code(apk) == "apk_signature_invalid"


async def test_a_repeated_block_id_is_refused(tmp_path: Path, rsa_key: rsa.RSAPrivateKey) -> None:
    apk = tmp_path / "repetido.apk"
    value = block_value([signer_blob(rsa_key)])
    assemble(apk, [pair(V2_ID, value), pair(V2_ID, value)])

    assert await refuse_code(apk) == "apk_signature_invalid"


async def test_a_v3_block_alone_does_not_replace_the_required_v2_block(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey
) -> None:
    apk = tmp_path / "so-v3.apk"
    assemble(apk, [pair(V3_ID, block_value([signer_blob(rsa_key, v3=True)]))])

    assert await refuse_code(apk) == "apk_signature_missing"


# --- lista de assinantes ------------------------------------------------------------------------


async def test_a_v2_block_without_signers_is_refused(tmp_path: Path) -> None:
    apk = tmp_path / "vazio.apk"
    v2_apk(apk, [])

    assert await refuse_code(apk) == "apk_signature_invalid"


async def test_a_v2_block_with_bytes_after_the_signer_sequence_is_refused(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey
) -> None:
    apk = tmp_path / "sobra.apk"
    assemble(apk, [pair(V2_ID, block_value([signer_blob(rsa_key)]) + b"\x00")])

    assert await refuse_code(apk) == "apk_signature_invalid"


async def test_too_many_signers_are_refused(tmp_path: Path, rsa_key: rsa.RSAPrivateKey) -> None:
    apk = tmp_path / "assinantes.apk"
    v2_apk(apk, [signer_blob(rsa_key)] * 9)

    assert await refuse_code(apk) == "apk_signature_invalid"


async def test_a_second_signer_with_an_invalid_signature_is_refused(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey
) -> None:
    apk = tmp_path / "segundo.apk"
    cert = certificate(rsa_key)
    v2_apk(
        apk,
        [
            signer_blob(rsa_key, certs=[cert]),
            signer_blob(rsa_key, certs=[cert], bad_signature=True),
        ],
    )

    assert await refuse_code(apk, pin_of(rsa_key, cert)) == "apk_signature_invalid"


async def test_a_valid_v3_signer_after_a_valid_v2_signer_is_accepted(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey
) -> None:
    apk = tmp_path / "v2-v3.apk"
    cert = certificate(rsa_key)
    assemble(
        apk,
        [
            pair(V2_ID, block_value([signer_blob(rsa_key, certs=[cert])])),
            pair(V3_ID, block_value([signer_blob(rsa_key, certs=[cert], v3=True)])),
        ],
    )

    await ApkSignerVerifier(pinned=pin_of(rsa_key, cert))(apk)


async def test_an_invalid_v3_signer_is_refused_even_with_a_valid_v2_signer(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey
) -> None:
    apk = tmp_path / "v3-ruim.apk"
    cert = certificate(rsa_key)
    assemble(
        apk,
        [
            pair(V2_ID, block_value([signer_blob(rsa_key, certs=[cert])])),
            pair(
                V3_ID,
                block_value([signer_blob(rsa_key, certs=[cert], v3=True, bad_signature=True)]),
            ),
        ],
    )

    assert await refuse_code(apk, pin_of(rsa_key, cert)) == "apk_signature_invalid"


# --- campos do assinante ------------------------------------------------------------------------


async def test_the_inner_v3_sdk_range_must_equal_the_outer_one(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey
) -> None:
    apk = tmp_path / "sdk.apk"
    cert = certificate(rsa_key)
    v3_signer = signer_blob(rsa_key, certs=[cert], v3=True, inner_sdk=(22, 35))
    assemble(
        apk,
        [
            pair(V2_ID, block_value([signer_blob(rsa_key, certs=[cert])])),
            pair(V3_ID, block_value([v3_signer])),
        ],
    )

    assert await refuse_code(apk, pin_of(rsa_key, cert)) == "apk_signature_invalid"


async def test_bytes_after_the_public_key_are_refused(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey
) -> None:
    apk = tmp_path / "extra.apk"
    v2_apk(apk, [signer_blob(rsa_key, extra=b"\x00")])

    assert await refuse_code(apk) == "apk_signature_invalid"


async def test_a_signer_without_certificates_is_refused(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey
) -> None:
    apk = tmp_path / "sem-cert.apk"
    v2_apk(apk, [signer_blob(rsa_key, certs=[])])

    assert await refuse_code(apk) == "apk_signature_invalid"


async def test_a_certificate_that_is_not_der_is_refused(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey
) -> None:
    apk = tmp_path / "cert-ruim.apk"
    v2_apk(apk, [signer_blob(rsa_key, certs=[b"isto nao e um certificado"])])

    assert await refuse_code(apk) == "apk_signature_invalid"


async def test_more_than_four_certificates_are_refused(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey
) -> None:
    apk = tmp_path / "certs.apk"
    cert = certificate(rsa_key)
    v2_apk(apk, [signer_blob(rsa_key, certs=[cert] * 5)])

    assert await refuse_code(apk, pin_of(rsa_key, cert)) == "apk_signature_invalid"


@pytest.mark.parametrize("kind", ["signature", "digest"])
async def test_a_repeated_algorithm_in_a_list_is_refused(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey, kind: str
) -> None:
    apk = tmp_path / "duplicado.apk"
    digest = content_digest(PSS_SHA256)
    entries = [(PSS_SHA256, digest)] * 2
    if kind == "digest":
        blob = signer_blob(rsa_key, digest_entries=entries, signature_entries=[(PSS_SHA256, b"s")])
    else:
        blob = signer_blob(rsa_key, signature_entries=[(PSS_SHA256, b"s")] * 2)
    v2_apk(apk, [blob])

    assert await refuse_code(apk) == "apk_signature_invalid"


@pytest.mark.parametrize("kind", ["signature", "digest"])
async def test_more_than_eight_entries_in_a_list_are_refused(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey, kind: str
) -> None:
    apk = tmp_path / "muitos.apk"
    many = [(0x7000 + i, b"x") for i in range(9)]
    if kind == "digest":
        blob = signer_blob(rsa_key, digest_entries=many, signature_entries=many[:1])
    else:
        blob = signer_blob(rsa_key, signature_entries=many)
    v2_apk(apk, [blob])

    assert await refuse_code(apk) == "apk_signature_invalid"


async def test_an_oversized_digest_is_refused(tmp_path: Path, rsa_key: rsa.RSAPrivateKey) -> None:
    apk = tmp_path / "digest-grande.apk"
    big = [(PSS_SHA256, b"d" * 129)]
    v2_apk(apk, [signer_blob(rsa_key, digest_entries=big)])

    assert await refuse_code(apk) == "apk_signature_invalid"


async def test_a_record_with_bytes_after_its_value_is_refused(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey
) -> None:
    apk = tmp_path / "registro.apk"
    digest = content_digest(PSS_SHA256)
    # registro: algoritmo, valor com tamanho e um byte a mais
    raw = lp(u32(PSS_SHA256) + lp(digest) + b"\x00")
    cert = certificate(rsa_key)
    signed = lp(raw) + lp(lp(cert)) + lp(b"")
    blob = lp(signed) + lp(record(PSS_SHA256, b"s")) + lp(spki(rsa_key))
    v2_apk(apk, [blob])

    assert await refuse_code(apk) == "apk_signature_invalid"


async def test_more_than_sixteen_attributes_are_refused(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey
) -> None:
    apk = tmp_path / "atributos.apk"
    cert = certificate(rsa_key)
    attributes = b"".join(lp(u32(0x1000 + i)) for i in range(17))
    signed = lp(record(PSS_SHA256, content_digest(PSS_SHA256)))
    signed += lp(lp(cert)) + lp(attributes)
    signature = sign(rsa_key, PSS_SHA256, signed)
    blob = lp(signed) + lp(record(PSS_SHA256, signature)) + lp(spki(rsa_key))
    v2_apk(apk, [blob])

    assert await refuse_code(apk, pin_of(rsa_key, cert)) == "apk_signature_invalid"


async def test_an_attribute_shorter_than_its_id_is_refused(
    tmp_path: Path, rsa_key: rsa.RSAPrivateKey
) -> None:
    apk = tmp_path / "atributo.apk"
    cert = certificate(rsa_key)
    signed = lp(record(PSS_SHA256, content_digest(PSS_SHA256)))
    signed += lp(lp(cert)) + lp(lp(b"\x01\x02"))
    blob = lp(signed) + lp(record(PSS_SHA256, b"s")) + lp(spki(rsa_key))
    v2_apk(apk, [blob])

    assert await refuse_code(apk, pin_of(rsa_key, cert)) == "apk_signature_invalid"


# --- leitores internos --------------------------------------------------------------------------


def test_reading_past_the_end_of_a_file_is_reported_as_truncated() -> None:
    with pytest.raises(tv_livre_signer._InvalidApkSignatureError) as raised:
        tv_livre_signer._read_exact(io.BytesIO(b"abc"), 1, 10, "curto")

    assert raised.value.code == "apk_signature_invalid"


def test_a_file_cut_during_the_digest_is_reported() -> None:
    with pytest.raises(tv_livre_signer._InvalidApkSignatureError) as raised:
        list(tv_livre_signer._section_chunks(io.BytesIO(b"abc"), 0, 10))

    assert raised.value.code == "apk_signature_invalid"


@pytest.mark.parametrize("offset", [-1, 7, 100])
@pytest.mark.parametrize("name", ["_u16_at", "_u32_at", "_u64_at"])
def test_fixed_width_readers_refuse_out_of_range_offsets(name: str, offset: int) -> None:
    reader = getattr(tv_livre_signer, name)
    width = {"_u16_at": 2, "_u32_at": 4, "_u64_at": 8}[name]
    data = b"\0" * 8
    if offset + width <= len(data) and offset >= 0:
        assert reader(data, offset, "fora") == 0
        return
    with pytest.raises(tv_livre_signer._InvalidApkSignatureError):
        reader(data, offset, "fora")


def test_the_reader_refuses_negative_lengths() -> None:
    with pytest.raises(tv_livre_signer._InvalidApkSignatureError):
        tv_livre_signer._Reader(b"abc").take(-1)
