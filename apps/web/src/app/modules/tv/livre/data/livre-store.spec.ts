import { TvLivreStore } from './livre-store';
import { createLivreStore, makeLivreFakes, settle, view } from './livre-store-test-kit';

describe('TvLivreStore', () => {
  const calls: string[] = [];
  const fakes = makeLivreFakes();
  const { api, tvApi } = fakes;
  let store: TvLivreStore;

  beforeEach(() => {
    calls.length = 0;
    store = createLivreStore(fakes);
  });

  afterEach(() => localStorage.clear());

  async function open() {
    store.start();
    await settle();
  }

  describe('presence on touch (the TV Livre screen has no TvStore)', () => {
    const touch = (type: 'pointerdown' | 'keydown' = 'pointerdown') =>
      document.dispatchEvent(new Event(type));

    it('sends nothing on its own, signals on a touch or a key, and is silent after stop()', async () => {
      await open();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(tvApi.presence).not.toHaveBeenCalled();
      touch();
      await settle();
      expect(tvApi.presence).toHaveBeenCalledTimes(1);
      touch('keydown'); // dentro dos 5 s: o mesmo sinal vale
      await settle();
      expect(tvApi.presence).toHaveBeenCalledTimes(1);
      store.stop();
      touch();
      await settle();
      expect(tvApi.presence).toHaveBeenCalledTimes(1);
    });

    it('reading the state waits for the presence that the tap just started', async () => {
      const order: string[] = [];
      let release: () => void = () => undefined;
      tvApi.presence.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            release = () => {
              order.push('presence-done');
              resolve();
            };
          }),
      );
      api.refresh.mockImplementation(async () => {
        order.push('refresh');
        return view();
      });
      await open();
      touch();
      const refreshing = store.refresh();
      await settle();
      expect(api.refresh).not.toHaveBeenCalled();
      release();
      await refreshing;
      expect(order).toEqual(['presence-done', 'refresh']);
    });
  });
});
