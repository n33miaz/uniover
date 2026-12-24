import { TestBed } from '@angular/core/testing';
import { Observable, of } from 'rxjs';
import { DEVICE_KEYS, StoredDeviceKey, WebCryptoDeviceKeys } from '../auth/device-keys';
import { DirectSignaling } from './direct-channel';
import { PcHttp } from './pc-http';
import { withPeerProof } from './peer-proof';

const FINGERPRINT = 'sha-256 AA:BB:CC';
const OFFER = [
  'v=0',
  's=-',
  'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
  `a=fingerprint:${FINGERPRINT}`,
  'a=setup:actpass',
  '',
].join('\r\n');

async function deviceKeys(): Promise<WebCryptoDeviceKeys> {
  let stored: StoredDeviceKey | null = null;
  const keys = new WebCryptoDeviceKeys({
    read: () => Promise.resolve(stored),
    write: (key) => {
      stored = key;
      return Promise.resolve();
    },
  });
  await (await keys.create())!.commit();
  return keys;
}

function bytes(text: string): Uint8Array<ArrayBuffer> {
  const plain = text.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(plain), (char) => char.charCodeAt(0));
}

/** The proof in the offer, checked as the agent checks it. */
async function proves(sdp: string, fingerprint: string): Promise<boolean> {
  const proof = /^a=x-uniover-peer:([\w-]+)\.([\w-]+)$/m.exec(sdp);
  if (!proof) return false;
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
  const key = await crypto.subtle.importKey('spki', bytes(proof[1]), algorithm, false, ['verify']);
  return crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    bytes(proof[2]),
    new TextEncoder().encode(`uniover-direct-peer|v1|${fingerprint}`),
  );
}

describe('the peer proof of a direct channel offer', () => {
  afterEach(() => vi.useRealTimers());

  it('sends every offer signed by the device key, for the control and for the live screen', async () => {
    const offer = vi.fn<(payload: Record<string, unknown>) => Observable<unknown>>(() =>
      of({ sessionId: 's1', sdp: 'ANSWER', token: 'T' }),
    );
    TestBed.configureTestingModule({
      providers: [
        { provide: PcHttp, useValue: { offer } },
        { provide: DEVICE_KEYS, useValue: await deviceKeys() },
      ],
    });
    const signaling = TestBed.inject(DirectSignaling);

    await signaling.offer(OFFER);
    await signaling.offer(OFFER, { scopes: ['screen'], tvId: null, parentSessionId: 's1' });

    for (const [payload] of offer.mock.calls) {
      const sdp = String(payload['sdp']);
      expect(await proves(sdp, FINGERPRINT)).toBe(true);
      expect(await proves(sdp, 'sha-256 DD:EE:FF')).toBe(false);
    }
    expect(offer).toHaveBeenCalledTimes(2);
  });

  it('adds one session line and changes nothing else in the offer', async () => {
    const signed = await withPeerProof(OFFER, await deviceKeys());

    const lines = signed.split('\r\n');
    const at = lines.findIndex((line) => line.startsWith('a=x-uniover-peer:'));
    expect(at).toBe(2);
    expect(lines.filter((_, index) => index !== at).join('\r\n')).toBe(OFFER);
  });

  it.each([
    ['there is no key', () => Promise.resolve(null)],
    ['the storage failed', () => Promise.reject(new Error('server lost'))],
  ])('sends the offer as it is when %s', async (_, prove) => {
    expect(await withPeerProof(OFFER, { prove })).toBe(OFFER);
  });

  it('does not hold the channel for a storage that never answers', async () => {
    vi.useFakeTimers();
    const pending = withPeerProof(OFFER, { prove: () => new Promise(() => undefined) });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await pending).toBe(OFFER);
  });

  it('signs nothing for an offer without a fingerprint', async () => {
    const prove = vi.fn();
    expect(await withPeerProof('v=0\r\nm=application\r\n', { prove })).not.toContain('x-uniover');
    expect(prove).not.toHaveBeenCalled();
  });
});
