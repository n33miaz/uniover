import { LivreSupportHost, LivreSupportRetry } from './livre-support-retry';

describe('LivreSupportRetry', () => {
  let state: { started: boolean; unsupported: boolean; busy: boolean; epoch: number };
  let check: ReturnType<typeof vi.fn<LivreSupportHost['check']>>;
  let retry: LivreSupportRetry;

  const wait = (times = 1) => vi.advanceTimersByTimeAsync(15_000 * times);

  beforeEach(() => {
    vi.useFakeTimers();
    state = { started: true, unsupported: true, busy: false, epoch: 0 };
    check = vi.fn<LivreSupportHost['check']>().mockResolvedValue(undefined);
    retry = new LivreSupportRetry({
      started: () => state.started,
      unsupported: () => state.unsupported,
      busy: () => state.busy,
      epoch: () => state.epoch,
      check,
    });
  });

  afterEach(() => vi.useRealTimers());

  it('checks after 15 seconds, once however many times it was asked', async () => {
    retry.schedule();
    retry.schedule();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(check).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(check).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('gives up after eight attempts, failed ones included, until rearmed', async () => {
    check.mockRejectedValue(new Error('offline'));
    retry.schedule();
    await wait(20);
    expect(check).toHaveBeenCalledTimes(8);

    retry.rearm();
    retry.schedule();
    await wait();
    expect(check).toHaveBeenCalledTimes(9);
  });

  it('waits out a request in progress without spending an attempt', async () => {
    state.busy = true;
    retry.schedule();
    await wait(10);
    expect(check).not.toHaveBeenCalled();
    state.busy = false;
    await wait(20);
    expect(check).toHaveBeenCalledTimes(8);
  });

  it('stops once the TV is compatible', async () => {
    check.mockImplementation(async () => {
      state.unsupported = false;
    });
    retry.schedule();
    await wait(3);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('does not go on when the account or TV changed during the check', async () => {
    check.mockImplementation(async () => {
      state.epoch++;
    });
    retry.schedule();
    await wait(3);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('does nothing while the screen is closed or after being cleared', async () => {
    state.started = false;
    retry.schedule();
    state.started = true;
    await wait();
    retry.schedule();
    retry.clear();
    await wait();
    expect(check).not.toHaveBeenCalled();
  });
});
