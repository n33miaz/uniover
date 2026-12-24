import type { DeviceKeys } from '../auth/device-keys';

/** The same text as in the agent (`peer_proof.py`): the label keeps the signature from serving another purpose. */
const MESSAGE_PREFIX = 'uniover-direct-peer|v1|';
const PROOF_ATTRIBUTE = 'a=x-uniover-peer:';
const FINGERPRINT = /^a=fingerprint:(.+)$/m;

/** WebKit may leave a storage request unanswered after a suspension: the channel does not wait for it. */
const PROOF_TIMEOUT_MS = 1_000;

/** Is there a connection to sign for? Without a DTLS fingerprint the offer names no peer. */
export function namesPeer(sdp: string): boolean {
  return FINGERPRINT.test(sdp);
}

/**
 * The offer with the proof of who opens the channel: the device key signs its DTLS fingerprint, so the PC can tell the
 * device the owner allowed from any other peer. Without a key (or if it does not answer) the offer goes unsigned: a PC
 * that asks its owner about new devices refuses it, and the control goes on through the cloud.
 */
export async function withPeerProof(sdp: string, keys: Pick<DeviceKeys, 'prove'>): Promise<string> {
  const fingerprint = FINGERPRINT.exec(sdp)?.[1]?.trim();
  if (!fingerprint) return sdp;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), PROOF_TIMEOUT_MS);
  });
  const proof = await Promise.race([
    keys.prove(`${MESSAGE_PREFIX}${fingerprint}`).catch(() => null),
    late,
  ]).finally(() => clearTimeout(timer));
  if (!proof) return sdp;
  return sdp.replace(/^m=/m, `${PROOF_ATTRIBUTE}${proof.publicKey}.${proof.signature}\r\nm=`);
}
