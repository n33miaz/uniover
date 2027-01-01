import { UPDATE_CHECK_RETRY_MS } from './pwa-update-options';
import { UpdateSearch } from './update-search';

describe('UpdateSearch', () => {
  afterEach(() => vi.useRealTimers());

  function setup() {
    vi.useFakeTimers();
    const update = vi.fn(() => Promise.resolve());
    const registration = { update } as unknown as ServiceWorkerRegistration;
    const search = new UpdateSearch(
      true,
      () => false,
      () => undefined,
    );
    search.registration = registration;
    return { search, registration, update };
  }

  it('searches once within the minimum interval', () => {
    const { search, update } = setup();

    search.check(window);
    search.check(window);

    expect(update).toHaveBeenCalledTimes(1);
  });

  it('is settled only after the search in flight answers', async () => {
    const { search, registration, update } = setup();
    let answer!: () => void;
    update.mockReturnValueOnce(new Promise<void>((resolve) => (answer = resolve)));
    const settled = vi.fn();

    search.search(window, registration);
    void search.settled().then(settled);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).not.toHaveBeenCalled();

    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toHaveBeenCalled();
  });

  it('retries a failed search unless the retry is cancelled', async () => {
    const { search, registration, update } = setup();
    update.mockRejectedValueOnce(new Error('offline'));

    search.search(window, registration);
    await vi.advanceTimersByTimeAsync(UPDATE_CHECK_RETRY_MS);
    expect(update).toHaveBeenCalledTimes(2);

    update.mockRejectedValueOnce(new Error('offline'));
    search.search(window, registration);
    await vi.advanceTimersByTimeAsync(0);
    search.cancelRetry(window);
    await vi.advanceTimersByTimeAsync(UPDATE_CHECK_RETRY_MS);
    expect(update).toHaveBeenCalledTimes(3);
  });
});
