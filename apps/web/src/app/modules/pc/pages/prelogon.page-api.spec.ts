import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { PrelogonApi } from './prelogon.page-api';

const BASE = '/api/v1/devices/agents';

describe('PrelogonApi', () => {
  let api: PrelogonApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(PrelogonApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('finds the PC among those of the account', async () => {
    const found = api.own('a2');
    http.expectOne(`${BASE}/own`).flush([
      { id: 'a1', name: 'Sala', connected: true },
      { id: 'a2', name: 'Escritório', connected: false },
    ]);
    await expect(found).resolves.toMatchObject({ name: 'Escritório', connected: false });
  });

  it('reads whether the PC waits, and an unknown route as a no', async () => {
    const yes = api.available('a1');
    http.expectOne(`${BASE}/a1/prelogon`).flush({ available: true });
    await expect(yes).resolves.toBe(true);

    const off = api.available('a1');
    http.expectOne(`${BASE}/a1/prelogon`).flush(null, { status: 404, statusText: 'Not Found' });
    await expect(off).resolves.toBe(false);
  });

  it('sends only the offer, and only the session in the approval', async () => {
    const opened = api.open('a1', 'OFFER');
    const offer = http.expectOne(`${BASE}/a1/prelogon/sessions`);
    expect(offer.request.method).toBe('POST');
    expect(offer.request.body).toEqual({ sdp: 'OFFER' });
    offer.flush({ sessionId: 's1', sdp: 'ANSWER', token: 'tok' });
    await expect(opened).resolves.toEqual({ sessionId: 's1', sdp: 'ANSWER', token: 'tok' });

    const approved = api.approve('a1', 's1');
    const approval = http.expectOne(`${BASE}/a1/prelogon/sessions/s1/approval`);
    expect(approval.request.method).toBe('POST');
    expect(approval.request.body).toBeNull();
    approval.flush({ accepted: false, reason: 'busy' });
    await expect(approved).resolves.toEqual({ accepted: false, reason: 'busy' });
  });

  it.each([
    { sdp: 'ANSWER', token: 'tok' },
    { sessionId: 's1', sdp: 'ANSWER' },
  ])('refuses an answer out of the format', async (answer) => {
    const opened = api.open('a1', 'OFFER');
    http.expectOne(`${BASE}/a1/prelogon/sessions`).flush(answer);
    await expect(opened).rejects.toThrow('fora do formato');
  });
});
