import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { openChannel, setup, stopAndRestoreClock } from './pc-direct-test-kit';

afterEach(stopAndRestoreClock);

describe('PcDirect offer refusals and immediate retry', () => {
  function problem(statusCode: number, kind: string): HttpErrorResponse {
    return new HttpErrorResponse({
      status: statusCode,
      error: { type: `https://uniover.app/problems/${kind}`, title: kind, status: statusCode },
    });
  }

  it.each([
    ['pc-device-pending', 'device-pending'],
    ['pc-device-denied', 'device-denied'],
    ['pc-device-unknown', 'device-unknown'],
    ['pc-direct-forbidden', 'forbidden'],
  ] as const)('records %s as %s and retries immediately', async (kind, expected) => {
    vi.useFakeTimers();
    const { direct, signaling, connections } = setup();
    signaling.offer.mockRejectedValueOnce(problem(403, kind));

    direct.start();
    await vi.waitFor(() => expect(direct.pcOfferRefusal()).toBe(expected));

    direct.retryNow();
    await vi.waitFor(() => expect(connections).toHaveLength(2));
    await vi.waitFor(() => expect(direct.pcOfferRefusal()).toBeNull());
    await openChannel(direct, connections, 1);
    expect(direct.pcSessionId()).toBe('s1');
  });

  it('clears a pending refusal when the PC screen stops watching', async () => {
    vi.useFakeTimers();
    const { direct, signaling } = setup();
    signaling.offer.mockRejectedValueOnce(problem(403, 'pc-device-pending'));
    direct.start();
    await vi.waitFor(() => expect(direct.pcOfferRefusal()).toBe('device-pending'));
    direct.stop();
    direct.retryNow();
    expect(direct.pcOfferRefusal()).toBeNull();
    expect(signaling.offer).toHaveBeenCalledTimes(1);
  });

  it('clears the refusal and backoff when the session switches accounts', async () => {
    vi.useFakeTimers();
    const { direct, signaling } = setup();
    const session = TestBed.inject(SessionState);
    session.setUser({ id: 'conta-a', email: 'a@exemplo.com', displayName: 'A', role: 'owner' });
    signaling.offer.mockRejectedValueOnce(problem(403, 'pc-device-denied'));

    direct.start();
    await vi.waitFor(() => expect(direct.pcOfferRefusal()).toBe('device-denied'));

    session.setUser({ id: 'conta-b', email: 'b@exemplo.com', displayName: 'B', role: 'owner' });
    TestBed.tick();
    expect(direct.pcOfferRefusal()).toBeNull();
    await vi.waitFor(() => expect(signaling.offer).toHaveBeenCalledTimes(2));
  });

  it('ignores the old account refusal that arrives after switching accounts', async () => {
    vi.useFakeTimers();
    const { direct, signaling, connections } = setup();
    let rejectOffer!: (error: unknown) => void;
    signaling.offer.mockReturnValueOnce(
      new Promise<never>((_, reject) => {
        rejectOffer = reject;
      }),
    );
    direct.start();
    await vi.waitFor(() => expect(signaling.offer).toHaveBeenCalledTimes(1));

    TestBed.inject(SessionState).setUser({
      id: 'outra-conta',
      email: 'outra@exemplo.com',
      displayName: 'Outra conta',
      role: 'owner',
    });
    TestBed.tick();
    rejectOffer(problem(403, 'pc-direct-forbidden'));

    await vi.waitFor(() => expect(signaling.offer).toHaveBeenCalledTimes(2));
    await openChannel(direct, connections, 1);
    expect(direct.pcOfferRefusal()).toBeNull();
  });
});
