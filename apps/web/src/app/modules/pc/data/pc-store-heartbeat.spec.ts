import { HOLD_HEARTBEAT_MS, PcStoreHeartbeat } from './pc-store-heartbeat';

describe('PcStoreHeartbeat', () => {
  let holding: boolean;
  let beat: ReturnType<typeof vi.fn<() => void>>;
  let heartbeat: PcStoreHeartbeat;

  beforeEach(() => {
    vi.useFakeTimers();
    holding = true;
    beat = vi.fn<() => void>();
    heartbeat = new PcStoreHeartbeat({ holding: () => holding, beat });
  });

  afterEach(() => vi.useRealTimers());

  it('beats once per interval while something is held, however often it is synced', () => {
    heartbeat.sync();
    heartbeat.sync();
    vi.advanceTimersByTime(2 * HOLD_HEARTBEAT_MS);

    expect(beat).toHaveBeenCalledTimes(2);
  });

  it('stops once nothing is held', () => {
    heartbeat.sync();
    holding = false;
    heartbeat.sync();

    expect(vi.getTimerCount()).toBe(0);
  });

  it('skips the beat when nothing is held any more and no sync came yet', () => {
    heartbeat.sync();
    holding = false;
    vi.advanceTimersByTime(HOLD_HEARTBEAT_MS);

    expect(beat).not.toHaveBeenCalled();
  });

  it('stays off after the screen is left, until it is back', () => {
    heartbeat.sync();
    heartbeat.suspend();
    heartbeat.sync();
    expect(heartbeat.attended).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    heartbeat.resume();
    vi.advanceTimersByTime(HOLD_HEARTBEAT_MS);
    expect(heartbeat.attended).toBe(true);
    expect(beat).toHaveBeenCalledTimes(1);
  });

  it('does not start on the way back with nothing held', () => {
    holding = false;
    heartbeat.resume();

    expect(vi.getTimerCount()).toBe(0);
  });
});
