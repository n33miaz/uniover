import type { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { type FakeTvPlugin, createFakeTvPlugin, nativeError } from './fake-tv-plugin';
import { PhonePairing, SEARCH_RETRY_MS, SEARCH_TURN_MS } from './phone-pairing';
import { PhoneTvs } from './phone-tvs';

const TV = { id: 'n1', family: 'samsung', name: 'Sala' };
const WAIT_MS = 60_000;

describe('PhonePairing', () => {
  let plugin: FakeTvPlugin;
  let pairing: PhonePairing;

  const setUp = async (install = true) => {
    if (install) plugin.install();
    await TestBed.inject(PhoneTvs).start();
    pairing = TestBed.inject(PhonePairing);
  };
  const failure = (work: Promise<unknown>) =>
    work.then(
      () => null,
      (error: HttpErrorResponse) => [error.status, error.error?.agentError],
    );
  /** What `accepted` answered so far; `waiting` while it did not. */
  const follow = (work: Promise<unknown>) => {
    const seen: { answer: unknown } = { answer: 'waiting' };
    void work.then((answer) => (seen.answer = answer));
    return seen;
  };

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    plugin = createFakeTvPlugin();
  });

  afterEach(() => {
    vi.useRealTimers();
    plugin.remove();
    localStorage.clear();
  });

  it('fails, instead of waiting, where no app controls TVs', async () => {
    await setUp(false);
    expect(await failure(pairing.search())).toEqual([502, 'failed']);
    expect(await failure(pairing.start('f1'))).toEqual([502, 'failed']);
    expect(await failure(pairing.finish('f1', 'A3F09C'))).toEqual([502, 'failed']);
    expect(() => pairing.cancel('f1')).not.toThrow();
  });

  describe('search', () => {
    it('gives up when its turn does not come in time', async () => {
      await setUp();
      plugin.discover.mockRejectedValue(nativeError('rate_limited'));
      const search = follow(failure(pairing.search()));
      await vi.advanceTimersByTimeAsync(SEARCH_TURN_MS - 1);
      expect(search.answer).toBe('waiting');
      await vi.advanceTimersByTimeAsync(1);
      expect(search.answer).toEqual([429, undefined]);
      const asked = 1 + SEARCH_TURN_MS / SEARCH_RETRY_MS;
      expect(plugin.discover).toHaveBeenCalledTimes(asked);
      await vi.advanceTimersByTimeAsync(SEARCH_TURN_MS);
      expect(plugin.discover).toHaveBeenCalledTimes(asked);
    });

    it.each([
      ['unreachable', 'tv_unreachable'],
      ['permission', 'tv_unreachable'],
      ['cancelled', 'pair_closed'],
      ['something new', 'failed'],
    ])('does not ask again after "%s"', async (code, agentError) => {
      await setUp();
      plugin.discover.mockRejectedValue(nativeError(code));
      expect(await failure(pairing.search())).toEqual([502, agentError]);
      expect(plugin.discover).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('stops waiting for its turn when another failure comes', async () => {
      await setUp();
      plugin.discover
        .mockRejectedValueOnce(nativeError('rate_limited'))
        .mockRejectedValueOnce(nativeError('no_network'));
      const search = follow(failure(pairing.search()));
      await vi.advanceTimersByTimeAsync(SEARCH_RETRY_MS);
      expect(search.answer).toEqual([502, 'tv_unreachable']);
      expect(plugin.discover).toHaveBeenCalledTimes(2);
    });
  });

  describe('start and finish', () => {
    it.each([
      ['rate_limited', 429, undefined],
      ['not_found', 502, 'pair_closed'],
      ['unreachable', 502, 'tv_unreachable'],
      ['something new', 502, 'failed'],
    ])('explains why the TV did not ask: %s', async (code, status, agentError) => {
      await setUp();
      plugin.pairStart.mockRejectedValue(nativeError(code));
      expect(await failure(pairing.start('f1'))).toEqual([status, agentError]);
    });

    it.each([
      ['wrong_code', 'invalid_code'],
      ['pair_closed', 'pair_closed'],
      ['unreachable', 'tv_unreachable'],
      ['something new', 'failed'],
    ])('explains why the code did not work: %s', async (code, agentError) => {
      await setUp();
      plugin.pairFinish.mockRejectedValue(nativeError(code));
      expect(await failure(pairing.finish('f1', 'A3F09C'))).toEqual([502, agentError]);
      expect(plugin.pairFinish).toHaveBeenCalledExactlyOnceWith({ id: 'f1', code: 'A3F09C' });
    });

    it('tells the app which pairing it renews, and only then', async () => {
      await setUp();
      await pairing.start('f1', 'velha');
      expect(plugin.pairStart).toHaveBeenLastCalledWith({ id: 'f1', of: 'velha' });
      await pairing.start('f1');
      expect(plugin.pairStart).toHaveBeenLastCalledWith({ id: 'f1' });
    });

    it('is a plain failure when the app rejects without a code', async () => {
      await setUp();
      plugin.pairStart.mockRejectedValue(new Error('bridge gone'));
      plugin.pairFinish.mockRejectedValue(undefined);
      expect(await failure(pairing.start('f1'))).toEqual([502, 'failed']);
      expect(await failure(pairing.finish('f1', 'A3F09C'))).toEqual([502, 'failed']);
    });
  });

  describe('accepted', () => {
    it('answers the TV that accepted, and leaves no timer behind', async () => {
      await setUp();
      await pairing.start('f1');
      const accepted = follow(pairing.accepted('f1', WAIT_MS));
      plugin.pairing({ id: 'f1', phase: 'done', tv: TV });
      await vi.advanceTimersByTimeAsync(0);
      expect(accepted.answer).toEqual(TV);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('takes the answer that came before anybody waited for it', async () => {
      await setUp();
      await pairing.start('f1');
      plugin.pairing({ id: 'f1', phase: 'done', tv: TV });
      expect(await pairing.accepted('f1', WAIT_MS)).toEqual(TV);
    });

    it('forgets the answer of the last try when a new one starts', async () => {
      await setUp();
      await pairing.start('f1');
      plugin.pairing({ id: 'f1', phase: 'failed', error: 'pair_closed' });
      expect(await pairing.accepted('f1', WAIT_MS)).toBeNull();
      await pairing.start('f1');
      const accepted = follow(pairing.accepted('f1', WAIT_MS));
      await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
      expect(accepted.answer).toBe('waiting');
      plugin.pairing({ id: 'f1', phase: 'done', tv: TV });
      await vi.advanceTimersByTimeAsync(0);
      expect(accepted.answer).toEqual(TV);
      expect(plugin.addListener.mock.calls.filter(([name]) => name === 'tvPairing')).toHaveLength(
        1,
      );
    });

    it.each([
      ['the TV refused', { id: 'f1', phase: 'failed', error: 'something new' } as const],
      ['the app does not say which TV it is', { id: 'f1', phase: 'done' } as const],
    ])('is nobody when %s', async (_, event) => {
      await setUp();
      await pairing.start('f1');
      const accepted = follow(pairing.accepted('f1', WAIT_MS));
      plugin.pairing(event);
      await vi.advanceTimersByTimeAsync(0);
      expect(accepted.answer).toBeNull();
    });

    it('does not take the answer of another TV', async () => {
      await setUp();
      await pairing.start('f1');
      const accepted = follow(pairing.accepted('f1', WAIT_MS));
      plugin.pairing({ id: 'f2', phase: 'done', tv: { ...TV, id: 'n2' } });
      await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
      expect(accepted.answer).toBe('waiting');
      await vi.advanceTimersByTimeAsync(1);
      expect(accepted.answer).toBeNull();
    });
  });

  describe('cancel', () => {
    it('while the TV is still being asked, ends the start as a closed pairing', async () => {
      await setUp();
      let reject!: (error: Error) => void;
      plugin.pairStart.mockReturnValue(new Promise((_, no) => (reject = no)));
      const started = failure(pairing.start('f1'));
      pairing.cancel('f1');
      expect(plugin.pairCancel).toHaveBeenCalledExactlyOnceWith({ id: 'f1' });
      reject(nativeError('cancelled'));
      expect(await started).toEqual([502, 'pair_closed']);
    });

    it('while the code is being checked, ends the finish as a closed pairing', async () => {
      await setUp();
      await pairing.start('f1');
      let reject!: (error: Error) => void;
      plugin.pairFinish.mockReturnValue(new Promise((_, no) => (reject = no)));
      const finished = failure(pairing.finish('f1', 'A3F09C'));
      pairing.cancel('f1');
      reject(nativeError('cancelled'));
      expect(await finished).toEqual([502, 'pair_closed']);
    });

    it('while waiting for the person, no longer takes a TV that accepts late', async () => {
      await setUp();
      await pairing.start('f1');
      const accepted = follow(pairing.accepted('f1', WAIT_MS));
      pairing.cancel('f1');
      plugin.pairing({ id: 'f1', phase: 'done', tv: TV });
      await vi.advanceTimersByTimeAsync(WAIT_MS);
      expect(accepted.answer).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('is quiet when the app refuses it, and the TV can be asked again', async () => {
      await setUp();
      plugin.pairCancel.mockRejectedValue(nativeError('something new'));
      await pairing.start('f1');
      pairing.cancel('f1');
      await vi.advanceTimersByTimeAsync(0);
      expect(await pairing.start('f1')).toBe('code');
      const accepted = follow(pairing.accepted('f1', WAIT_MS));
      plugin.pairing({ id: 'f1', phase: 'done', tv: TV });
      await vi.advanceTimersByTimeAsync(0);
      expect(accepted.answer).toEqual(TV);
    });
  });
});
