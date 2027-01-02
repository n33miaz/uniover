import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TvStore } from './tv-store';
import { api, createTvStore, disposeTvStore, events, flush, open } from './tv-store-harness';

/** The home follows the TV of its card and lets it go; the remote may open in the same navigation. */
describe('TvStore: the home lets the TV go', () => {
  let store: TvStore;

  beforeEach(async () => {
    store = createTvStore();
    api.tvs.mockResolvedValue([]);
    store.start();
    await flush();
  });
  afterEach(() => disposeTvStore(store));

  it('stops when nobody else takes the TV', async () => {
    store.release();
    await flush();
    expect(events.observed).toBe(false);
  });

  it('goes on with what is open, and asks for nothing twice, when the remote opens at once', async () => {
    const before = [api.state, api.tvs, api.shortcuts, api.wake, open].map(
      (fn) => fn.mock.calls.length,
    );
    store.release();
    store.start();
    await flush();
    expect(events.observed).toBe(true);
    expect(
      [api.state, api.tvs, api.shortcuts, api.wake, open].map((fn) => fn.mock.calls.length),
    ).toEqual(before);
    store.stop();
    expect(events.observed).toBe(false);
  });
});
