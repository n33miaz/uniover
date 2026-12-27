import { FakeRuntime } from './queue-test-kit';
import { POLL_INTERVAL_MS, SyncEngineTimers } from './sync-engine-timers';

describe('SyncEngineTimers', () => {
  function setup() {
    const runtime = new FakeRuntime();
    const state = { active: true, waiting: true };
    const drain = vi.fn();
    const timers = new SyncEngineTimers(runtime, {
      active: () => state.active,
      waiting: () => state.waiting,
      drain,
    });
    return { runtime, state, drain, timers };
  }

  it('keeps a single repeating timer however many times it is updated', () => {
    const { runtime, drain, timers } = setup();
    timers.update();
    timers.update();
    expect(runtime.activeTimers).toBe(1);

    runtime.advance(POLL_INTERVAL_MS - 1);
    expect(drain).not.toHaveBeenCalled();
    runtime.advance(1);
    expect(drain).toHaveBeenCalledTimes(1);
    runtime.advance(POLL_INTERVAL_MS);
    expect(drain).toHaveBeenCalledTimes(2);
  });

  it.each(['active', 'waiting'] as const)('drops both timers when no longer %s', (condition) => {
    const { runtime, state, timers } = setup();
    timers.update();
    timers.scheduleWake(runtime.now() + 1_000);
    expect(runtime.activeTimers).toBe(2);

    state[condition] = false;
    timers.update();
    expect(runtime.activeTimers).toBe(0);
  });

  it('wakes once, at the time asked for last', () => {
    const { runtime, drain, timers } = setup();
    timers.scheduleWake(runtime.now() + 1_000);
    timers.scheduleWake(runtime.now() + 5_000);
    expect(runtime.activeTimers).toBe(1);

    runtime.advance(4_999);
    expect(drain).not.toHaveBeenCalled();
    runtime.advance(1);
    expect(drain).toHaveBeenCalledTimes(1);
    expect(runtime.activeTimers).toBe(0);
  });

  it('wakes right away when the time has already passed', () => {
    const { runtime, timers } = setup();
    const setTimeout = vi.spyOn(runtime, 'setTimeout');
    timers.scheduleWake(runtime.now() - 1_000);
    expect(setTimeout).toHaveBeenCalledWith(expect.any(Function), 0);
  });

  it('cancels the previous wake and schedules none while inactive', () => {
    const { runtime, state, drain, timers } = setup();
    timers.scheduleWake(runtime.now() + 1_000);
    state.active = false;
    timers.scheduleWake(runtime.now() + 1_000);
    expect(runtime.activeTimers).toBe(0);

    runtime.advance(1_000);
    expect(drain).not.toHaveBeenCalled();
  });

  it('can start again after being cleared', () => {
    const { runtime, timers } = setup();
    timers.update();
    timers.scheduleWake(runtime.now() + 1_000);
    timers.clear();
    expect(runtime.activeTimers).toBe(0);

    timers.update();
    expect(runtime.activeTimers).toBe(1);
  });
});
