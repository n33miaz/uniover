import { TestBed } from '@angular/core/testing';
import { FETCH_FN } from '../auth/auth-api';
import { COUNTED_SESSION_FETCH, PendingRequests } from './pending-requests';

describe('PendingRequests', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('counts the requests of the session until they end, with or without an answer', async () => {
    const ends: { ok: () => void; fail: () => void }[] = [];
    vi.stubGlobal(
      'fetch',
      () =>
        new Promise((resolve, reject) =>
          ends.push({ ok: () => resolve(new Response()), fail: () => reject(new Error('net')) }),
        ),
    );
    TestBed.configureTestingModule({ providers: [COUNTED_SESSION_FETCH] });
    const pending = TestBed.inject(PendingRequests);
    const send = TestBed.inject(FETCH_FN);
    await pending.settled();

    const first = send('/a');
    await pending.first;
    const second = send('/b').catch(() => 'failed');
    let settled = false;
    const all = pending.settled().then(() => (settled = true));
    ends[0].ok();
    await first;
    expect(pending.any).toBe(true);
    expect(settled).toBe(false);
    ends[1].fail();
    expect(await second).toBe('failed');
    await all;
    expect(pending.any).toBe(false);
  });
});
