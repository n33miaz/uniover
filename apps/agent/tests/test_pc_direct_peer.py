"""The owner's answer on the PC belongs to the key that signed the direct channel offer."""

import asyncio
import base64
from collections.abc import AsyncIterator

import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, ed25519
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from uniover_agent.core.pc.devices import DeviceApprovals, DeviceDecision, session_code
from uniover_agent.core.pc.direct_types import DirectRefused
from uniover_agent.ports.pc_devices import ApprovalScope
from uniover_agent.ports.pc_direct import INPUT_CHANNEL

from .support_pc_direct import SESSION, TOKEN, Lab, settle
from .test_pc_devices import ANNOUNCED, Clockwork, Memory, Prompt
from .test_pc_devices import settle as settle_prompt
from .test_pc_screen_lifecycle import FakeScreen

DEVICE = "3fa9c10d7be2465a3fa9c10d7be2465a"
SCREEN = "0192f9aa-7b3a-7c2e-9d11-5a4b6c7d8e55"
OWN = "sha-256 AA:AA"
OTHER = "sha-256 BB:BB"


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


class Phone:
    """An app with its own key, signing as the browser does (P-256, r||s)."""

    def __init__(self) -> None:
        self.key = ec.generate_private_key(ec.SECP256R1())

    def proof(self, fingerprint: str) -> str:
        message = f"uniover-direct-peer|v1|{fingerprint}".encode()
        r, s = decode_dss_signature(self.key.sign(message, ec.ECDSA(hashes.SHA256())))
        spki = self.key.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
        return f"{b64url(spki)}.{b64url(r.to_bytes(32) + s.to_bytes(32))}"

    def offer(self, fingerprint: str = OWN) -> str:
        return sdp(fingerprint, self.proof(fingerprint))


def sdp(fingerprint: str, *proofs: str) -> str:
    lines = ["v=0", *(f"a=x-uniover-peer:{proof}" for proof in proofs)]
    lines += ["m=application 9 UDP/DTLS/SCTP webrtc-datachannel", f"a=fingerprint:{fingerprint}"]
    return "\r\n".join(lines) + "\r\n"


class Pc:
    """The direct channel service with the question on the PC turned on."""

    def __init__(self) -> None:
        self.prompt, self.memory, self.clock = Prompt(), Memory(), Clockwork()
        self.screen = FakeScreen()
        self.lab = Lab(screen_factory=lambda: self.screen)
        self.approvals = self.restart()

    def restart(self, *, ask_on_pc: bool = True) -> DeviceApprovals:
        approvals = DeviceApprovals(self.memory, self.prompt, now=self.clock, ask_on_pc=ask_on_pc)
        ANNOUNCED.clear()
        approvals.bind_api(
            answered=lambda: True,
            supports=lambda: True,
            announce=lambda device, state: ANNOUNCED.append((device, state)),
        )
        self.lab.service._devices = self.approvals = approvals
        return approvals

    async def open(self, offer: str, session: str = SESSION) -> str:
        """The code of the refusal, or `open`."""
        try:
            await self.lab.service.open(
                session, offer, TOKEN, 30, device_id=DEVICE, device_name="iPhone"
            )
        except DirectRefused as refused:
            return refused.code
        return "open"

    async def answer(self, *answers: bool) -> None:
        self.prompt.answers = list(answers)
        self.prompt.gate.set()
        await settle_prompt()
        self.prompt.gate.clear()

    async def approve(self, phone: Phone) -> None:
        assert await self.open(phone.offer(), "first") == "device_pending"
        await self.answer(True)
        assert await self.open(phone.offer(), "second") == "open"


@pytest.fixture
async def pc() -> AsyncIterator[Pc]:
    pc = Pc()
    try:
        yield pc
    finally:
        await pc.approvals.aclose()
        await pc.lab.aclose()


async def test_an_approved_device_id_does_not_admit_another_peer(pc: Pc) -> None:
    await pc.approve(Phone())
    peers = len(pc.lab.peers)

    assert await pc.open(Phone().offer(OTHER), "third") == "device_pending"

    assert len(pc.lab.peers) == peers  # nothing was negotiated
    assert pc.lab.service.session_id == "second"  # and the approved channel stays
    await settle_prompt()
    assert pc.prompt.asked == ["iPhone", "iPhone"]  # the owner decides about the new one


@pytest.mark.parametrize("kind", ["unsigned", "copied", "two_fingerprints", "two_proofs"])
async def test_an_offer_whose_peer_is_not_proven_is_refused(pc: Pc, kind: str) -> None:
    phone = Phone()
    await pc.approve(phone)
    proof = phone.proof(OWN)
    offers = {
        "unsigned": sdp(OWN),
        "copied": sdp(OTHER, proof),
        "two_fingerprints": sdp(OWN, proof) + f"a=fingerprint:{OTHER}\r\n",
        "two_proofs": sdp(OTHER, proof, Phone().proof(OTHER)),
    }

    assert await pc.open(offers[kind], "third") == "device_unknown"
    assert pc.lab.service.session_id == "second"
    assert len(pc.prompt.asked) == 1  # nobody is asked about a peer that proved nothing


@pytest.mark.parametrize(
    "proof",
    ["", ".", "AAAA.AAAA", "ação.x", "A.B.C", "=" * 8, "A" * 122 + "." + "A" * 86],
)
async def test_a_malformed_proof_is_refused_without_an_error(pc: Pc, proof: str) -> None:
    assert await pc.open(sdp(OWN, proof)) == "device_unknown"


async def test_a_key_of_another_kind_proves_nothing(pc: Pc) -> None:
    signer = ed25519.Ed25519PrivateKey.generate()
    spki = signer.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
    signature = signer.sign(f"uniover-direct-peer|v1|{OWN}".encode())

    assert await pc.open(sdp(OWN, f"{b64url(spki)}.{b64url(signature)}")) == "device_unknown"


async def test_a_proof_made_by_the_browser_is_understood(pc: Pc) -> None:
    # Made with WebCrypto over the fingerprint in `OWN`, as `peer-proof.ts` does.
    key = (
        "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEXEXlIAHlkvqR3JN5I82fv0Xw-WoF23-f"
        "yVXuRd8--Koy35bFod1BPyfFjif0UV8YrNpQmQOT1SN7qNSk7UcPyw"
    )
    signature = (
        "3VpgGystHsS03K3PhScKaugrBEWU94414shnPEbgbU9P-s0GAPJZNoOJGcrJBh0723KLlCN0RED2SQJmL0IzpA"
    )

    assert await pc.open(sdp(OWN, f"{key}.{signature}")) == "device_pending"
    assert await pc.open(sdp(OTHER, f"{key}.{signature}")) == "device_unknown"


async def test_the_live_screen_needs_the_approved_key_too(pc: Pc) -> None:
    phone = Phone()
    await pc.approve(phone)
    pc.lab.peer.phone(INPUT_CHANNEL, {"k": "auth", "tok": TOKEN})
    await settle()

    async def screen(offer: str) -> str:
        try:
            await pc.lab.service.open(
                SCREEN,
                offer,
                TOKEN,
                15,
                scopes=["screen"],
                parent_session_id="second",
                device_id=DEVICE,
            )
        except DirectRefused as refused:
            return refused.code
        return "open"

    assert await screen(phone.offer(OTHER)) == "device_pending"
    await pc.answer(True)
    assert await screen(sdp(OWN)) == "device_unknown"
    assert await screen(Phone().offer()) == "device_pending"
    assert pc.screen.offers == []
    await pc.answer(False)


async def test_the_answer_survives_a_restart_and_a_new_connection_of_the_same_key(pc: Pc) -> None:
    phone = Phone()
    await pc.approve(phone)
    pc.restart()

    assert await pc.open(phone.offer(OTHER), "third") == "open"
    assert len(pc.prompt.asked) == 1


async def test_one_answer_covers_the_channel_and_the_commands_through_the_api(pc: Pc) -> None:
    await pc.approve(Phone())

    assert pc.approvals.check(DEVICE, "iPhone") is DeviceDecision.APPROVED
    assert pc.approvals.approved_name(DEVICE) == "iPhone"
    assert pc.approvals.check(DEVICE, "iPhone", ApprovalScope.SCREEN) is DeviceDecision.PENDING
    assert ANNOUNCED == [(DEVICE, "pending"), (DEVICE, "approved")]


async def test_an_approval_given_without_a_key_asks_once_about_the_channel(pc: Pc) -> None:
    phone = Phone()
    pc.approvals.check(DEVICE, "iPhone")
    await pc.answer(True)
    ANNOUNCED.clear()

    assert await pc.open(phone.offer()) == "device_pending"
    # The device keeps its commands through the API while the question is open.
    assert pc.approvals.check(DEVICE, "iPhone") is DeviceDecision.APPROVED
    assert ANNOUNCED == []
    await pc.answer(True)

    assert await pc.open(phone.offer()) == "open"
    assert pc.prompt.codes[0] == session_code(DEVICE)
    assert pc.prompt.codes[1] != pc.prompt.codes[0]


async def test_a_refusal_holds_for_the_device_until_it_expires(pc: Pc) -> None:
    phone = Phone()
    assert await pc.open(phone.offer()) == "device_pending"
    await pc.answer(False)

    assert await pc.open(phone.offer()) == "device_denied"
    assert await pc.open(Phone().offer()) == "device_denied"
    assert pc.approvals.check(DEVICE, "iPhone") is DeviceDecision.DENIED
    assert len(pc.prompt.asked) == 1

    pc.clock.now += 3601
    assert await pc.open(phone.offer()) == "device_pending"


async def test_with_the_question_off_the_installation_permission_still_admits_the_offer(
    pc: Pc,
) -> None:
    pc.restart(ask_on_pc=False)

    assert await pc.open(sdp(OWN)) == "open"
    assert pc.prompt.asked == []


async def test_two_offers_at_once_open_one_question(pc: Pc) -> None:
    phone = Phone()
    codes = await asyncio.gather(pc.open(phone.offer(), "a"), pc.open(phone.offer(OTHER), "b"))
    await settle_prompt()

    assert set(codes) == {"device_pending"}
    assert len(pc.prompt.asked) == 1
