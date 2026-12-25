import { TimeoutError } from 'rxjs';
import type { AddFoundTv, TvAddApi } from './tv-add-api';
import { StepTimeout, SwitchLimits, switchPcTv, withDeadline } from './tv-add-flow-switch';

describe('tv add flow switch', () => {
  const CHOSEN: AddFoundTv = { id: 'n2', kind: 'android', name: 'TV', controlled: true };
  const PENDING: AddFoundTv = { ...CHOSEN, controlled: false };
  const LIMITS: SwitchLimits = {
    waitMs: 40_000,
    switchMs: 100_000,
    switchPollMs: 1_000,
    switchScanMs: 6_000,
    switchScanMaxMs: 10_000,
  };
  const found = (tv: AddFoundTv) => ({ status: 'ok' as const, items: [tv] });

  let api: {
    select: ReturnType<typeof vi.fn<TvAddApi['select']>>;
    scan: ReturnType<typeof vi.fn<TvAddApi['scan']>>;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    api = {
      select: vi.fn<TvAddApi['select']>().mockResolvedValue('ok'),
      scan: vi.fn<TvAddApi['scan']>().mockResolvedValue(found(CHOSEN)),
    };
  });

  afterEach(() => vi.useRealTimers());

  const start = (limits: Partial<SwitchLimits> = {}, current = () => true) =>
    switchPcTv(api, 'pc', 'n2', { ...LIMITS, ...limits }, current);

  it('gives the answer that comes in time and leaves no timer behind', async () => {
    await expect(withDeadline(Promise.resolve('ok'), 10)).resolves.toBe('ok');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('fails with StepTimeout when the answer does not come in time', async () => {
    const late = expect(withDeadline(new Promise(() => undefined), 10)).rejects.toBeInstanceOf(
      StepTimeout,
    );
    await vi.advanceTimersByTimeAsync(10);
    await late;
  });

  it('gives back the refusal of the PC without searching', async () => {
    api.select.mockResolvedValue('not_found');
    await expect(start()).resolves.toBe('not_found');
    expect(api.scan).not.toHaveBeenCalled();
  });

  it('searches again until the PC shows the chosen TV as its own', async () => {
    api.scan.mockResolvedValueOnce(found(PENDING));
    const outcome = start();
    await vi.advanceTimersByTimeAsync(LIMITS.switchPollMs);
    await expect(outcome).resolves.toBe('done');
    expect(api.scan).toHaveBeenCalledTimes(2);
  });

  it('doubles the search limit only after a timeout, up to the maximum', async () => {
    api.scan
      .mockRejectedValueOnce(new Error('refused'))
      .mockRejectedValueOnce(new TimeoutError())
      .mockRejectedValueOnce(new TimeoutError());
    const outcome = start();
    await vi.advanceTimersByTimeAsync(3 * LIMITS.switchPollMs);
    await expect(outcome).resolves.toBe('done');
    expect(api.scan.mock.calls.map(([, ms]) => ms)).toEqual([6_000, 6_000, 10_000, 10_000]);
  });

  it('ends as "switch" when the PC never confirms in time', async () => {
    api.scan.mockResolvedValue(found(PENDING));
    const outcome = start({ switchMs: 2_500 });
    await vi.advanceTimersByTimeAsync(2_500);
    await expect(outcome).resolves.toBe('switch');
  });

  it('stops searching when the step was left', async () => {
    await expect(start({}, () => false)).resolves.toBe('failed');
    expect(api.scan).not.toHaveBeenCalled();
  });
});
