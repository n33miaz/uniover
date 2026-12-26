import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { of, throwError, type Observable } from 'rxjs';
import { DEVICE_KEYS } from '../auth/device-keys';
import { DirectSignaling, PC_RTC_FACTORY } from './direct-signaling';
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
});
