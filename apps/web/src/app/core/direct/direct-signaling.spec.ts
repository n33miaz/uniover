import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { of, throwError, type Observable } from 'rxjs';
import { DEVICE_KEYS } from '../auth/device-keys';
import {
  DirectSignaling,
  GATHER_SETTLE_MS,
  GATHER_TIMEOUT_MS,
  PC_RTC_FACTORY,
  gatherDirectIce,
  type DirectOfferRequest,
} from './direct-signaling';
import { PcHttp } from './pc-http';

const ANSWER = { sessionId: 's1', sdp: 'ANSWER', token: 'T' };

function setup(answer: Observable<unknown>) {
  const http = { offer: vi.fn(() => answer), session: vi.fn(() => answer) };
  TestBed.configureTestingModule({
    providers: [
      { provide: PcHttp, useValue: http },
      { provide: DEVICE_KEYS, useValue: { prove: async () => null } },
    ],
  });
  return { signaling: TestBed.inject(DirectSignaling), http };
}

describe('DirectSignaling answers and failures', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each<[string, unknown]>([
    ['is empty', null],
    ['has no session', { sdp: 'ANSWER', token: 'T' }],
    ['has no SDP', { sessionId: 's1', token: 'T' }],
    ['has no token', { sessionId: 's1', sdp: 'ANSWER' }],
    ['has a session that is not text', { ...ANSWER, sessionId: 1 }],
  ])('rejects an answer that %s', async (_, body) => {
    const { signaling } = setup(of(body));
    await expect(signaling.offer('OFFER')).rejects.toThrow('resposta de oferta fora do formato');
  });

  it('reads an answer without scopes as the PC only', async () => {
    const { signaling } = setup(of({ ...ANSWER, agentId: 7 }));
    expect(await signaling.offer('OFFER')).toEqual({ ...ANSWER, scopes: ['pc'] });
  });

  it('keeps only the scopes it knows', async () => {
    const { signaling } = setup(of({ ...ANSWER, scopes: ['tv', 'power', 3, 'files'] }));
    expect((await signaling.offer('OFFER')).scopes).toEqual(['tv', 'files']);
  });

  it('hands the API error of an offer or a close to the caller as it came', async () => {
    const refused = new HttpErrorResponse({ status: 503 });
    const { signaling } = setup(throwError(() => refused));

    await expect(signaling.offer('OFFER')).rejects.toBe(refused);
    await expect(signaling.close('s1')).rejects.toBe(refused);
  });

  it('has no peer connection factory where the browser has no WebRTC', () => {
    vi.stubGlobal('RTCPeerConnection', undefined);
    expect(TestBed.inject(PC_RTC_FACTORY)).toBeNull();
  });

  it('builds peer connections with no ICE server of anyone', () => {
    class Connection {
      constructor(readonly config: RTCConfiguration) {}
    }
    vi.stubGlobal('RTCPeerConnection', Connection);

    const connection: unknown = TestBed.inject(PC_RTC_FACTORY)!();

    expect(connection).toBeInstanceOf(Connection);
    expect((connection as Connection).config).toEqual({ iceServers: [] });
  });
});

describe('DirectSignaling requests', () => {
  it.each<[string, DirectOfferRequest | undefined, Record<string, unknown>, boolean]>([
    ['nothing asked', undefined, { sdp: 'OFFER' }, true],
    [
      'the PC only, whatever else is given',
      { scopes: ['pc'], tvId: 'tv-1', parentSessionId: 'p1' },
      { sdp: 'OFFER' },
      true,
    ],
    [
      'the TV only, with no TV chosen',
      { scopes: ['tv'], tvId: null },
      { sdp: 'OFFER', scopes: ['tv'] },
      false,
    ],
    [
      'the PC and a TV',
      { scopes: ['pc', 'tv'], tvId: 'tv-1' },
      { sdp: 'OFFER', scopes: ['pc', 'tv'], tvId: 'tv-1' },
      true,
    ],
    [
      'the files of an open session',
      { scopes: ['files'], tvId: null, parentSessionId: 'p1' },
      { sdp: 'OFFER', scopes: ['files'], parentSessionId: 'p1' },
      true,
    ],
    [
      'an empty parent session',
      { scopes: ['screen'], tvId: null, parentSessionId: '' },
      { sdp: 'OFFER', scopes: ['screen'] },
      true,
    ],
  ])('sends the offer for %s', async (_, request, payload, namesPc) => {
    const { signaling, http } = setup(of(ANSWER));

    await signaling.offer('OFFER', request);

    expect(http.offer).toHaveBeenCalledExactlyOnceWith(payload, namesPc);
  });

  it.each(['sdp', 'token'])('rejects an answer whose %s is not text', async (field) => {
    const { signaling } = setup(of({ ...ANSWER, [field]: 1 }));
    await expect(signaling.offer('OFFER')).rejects.toThrow('resposta de oferta fora do formato');
  });

  it('keeps the PC the channel opened on', async () => {
    const { signaling } = setup(of({ ...ANSWER, scopes: ['pc', 'screen'], agentId: 'a1' }));
    expect(await signaling.offer('OFFER')).toEqual({
      ...ANSWER,
      scopes: ['pc', 'screen'],
      agentId: 'a1',
    });
  });

  it.each<[boolean | undefined, boolean]>([
    [undefined, false],
    [true, true],
  ])('closes the session with keepalive %s', async (asked, sent) => {
    const { signaling, http } = setup(of(null));

    await signaling.close('s1', asked);

    expect(http.session).toHaveBeenCalledExactlyOnceWith('s1', 'close', null, sent);
  });
});

describe('gatherDirectIce without something to wait for', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function peer(iceGatheringState: RTCIceGatheringState) {
    const connection = Object.assign(new EventTarget(), {
      iceGatheringState,
      localDescription: null,
    });
    return { connection, asPeer: connection as unknown as RTCPeerConnection };
  }

  it('resolves at once when the gathering is already complete', async () => {
    const { connection, asPeer } = peer('complete');
    const listen = vi.spyOn(connection, 'addEventListener');

    await gatherDirectIce(asPeer);

    expect(listen).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps waiting through the end-of-candidates mark and an unfinished state change', async () => {
    const { connection, asPeer } = peer('new');
    let done = false;
    void gatherDirectIce(asPeer).then(() => (done = true));

    connection.iceGatheringState = 'gathering';
    connection.dispatchEvent(new Event('icegatheringstatechange'));
    connection.dispatchEvent(Object.assign(new Event('icecandidate'), { candidate: null }));
    await vi.advanceTimersByTimeAsync(GATHER_SETTLE_MS);

    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(GATHER_TIMEOUT_MS - GATHER_SETTLE_MS);
    expect(done).toBe(true);
  });

  it('stops listening to the connection once it is done', async () => {
    const { connection, asPeer } = peer('gathering');
    const gathered = gatherDirectIce(asPeer);
    await vi.advanceTimersByTimeAsync(GATHER_TIMEOUT_MS);
    await gathered;

    connection.dispatchEvent(Object.assign(new Event('icecandidate'), { candidate: {} }));

    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('gatherDirectIce with external ICE servers', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function peer() {
    const connection = Object.assign(new EventTarget(), {
      iceGatheringState: 'gathering' as RTCIceGatheringState,
      localDescription: { sdp: 'a=candidate:1 1 udp 1 host.local 9 typ host' },
    });
    const found = (type: string) =>
      connection.dispatchEvent(Object.assign(new Event('icecandidate'), { candidate: { type } }));
    return { connection, found, asPeer: connection as unknown as RTCPeerConnection };
  }

  it('waits for the relay candidate and the end of the gathering', async () => {
    const { connection, found, asPeer } = peer();
    let done = false;
    void gatherDirectIce(asPeer, { waitComplete: true }).then(() => (done = true));

    found('host');
    await vi.advanceTimersByTimeAsync(GATHER_SETTLE_MS * 3);
    found('relay');
    await vi.advanceTimersByTimeAsync(GATHER_SETTLE_MS);
    expect(done).toBe(false);

    connection.iceGatheringState = 'complete';
    connection.dispatchEvent(new Event('icegatheringstatechange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives up at the deadline when the gathering never completes', async () => {
    const { found, asPeer } = peer();
    let done = false;
    void gatherDirectIce(asPeer, { waitComplete: true }).then(() => (done = true));

    found('host');
    await vi.advanceTimersByTimeAsync(GATHER_TIMEOUT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });
});
