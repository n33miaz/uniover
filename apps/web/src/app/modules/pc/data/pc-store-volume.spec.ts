import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcAvailability, type PcVolumeLevel } from '../../../core/modules/pc-availability';
import { PcApi } from './pc-api';
import type { PcFailure } from './pc-failure';
import { PcStoreVolume, VOLUME_REFRESH_MS } from './pc-store-volume';

const failure = {} as PcFailure;

function setup(told: PcVolumeLevel | null = { level: 40, muted: false }) {
  const api = { volume: vi.fn().mockResolvedValue(undefined) };
  const availability = {
    volume: signal(told),
    lastRead: signal(0),
    readsStarted: () => 0,
    refresh: vi.fn(async () => true),
  };
  const choice = { scope: vi.fn(() => 'pc-a') };
  const supported = signal(true);
  const canSend = vi.fn(() => true);
  const queueInput = vi.fn(async (call: () => Promise<void>): Promise<PcFailure | null> => {
    await call();
    return null;
  });
  TestBed.configureTestingModule({
    providers: [
      { provide: PcApi, useValue: api },
      { provide: PcAvailability, useValue: availability },
      { provide: PcChoice, useValue: choice },
    ],
  });
  const volume = TestBed.runInInjectionContext(
    () => new PcStoreVolume({ supported, canSend, syncAccount: vi.fn(), queueInput }),
  );
  return { volume, api, availability, choice, supported, canSend, queueInput };
}

/** Holds the first request in the queue until released, and then answers `result`. */
function holdFirst(ctx: ReturnType<typeof setup>, result: PcFailure | null = null) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  ctx.queueInput.mockImplementationOnce(async (call) => {
    await call();
    await gate;
    return result;
  });
  return release;
}

describe('PcStoreVolume', () => {
  afterEach(() => vi.useRealTimers());

  it('ignores a change with neither level nor mute', async () => {
    const { volume, queueInput } = setup();
    expect(await volume.set({})).toBeNull();
    expect(queueInput).not.toHaveBeenCalled();
  });

  it('keeps the current level when only the mute is asked', () => {
    const { volume } = setup();
    void volume.set({ muted: true });
    expect(volume.level()).toEqual({ level: 40, muted: true });
  });

  it('shows zero and unmuted for what neither the PC nor the screen has said', () => {
    const muteOnly = setup(null);
    void muteOnly.volume.set({ muted: true });
    expect(muteOnly.volume.level()).toEqual({ level: 0, muted: true });

    TestBed.resetTestingModule();
    const levelOnly = setup(null);
    void levelOnly.volume.set({ level: 70 });
    expect(levelOnly.volume.level()).toEqual({ level: 70, muted: false });
  });

  it('merges the level and the mute asked while a request is in flight', async () => {
    const ctx = setup();
    const release = holdFirst(ctx);
    const first = ctx.volume.set({ level: 10 });
    await ctx.volume.set({ level: 20 });
    await ctx.volume.set({ muted: true });
    release();
    await first;
    expect(ctx.api.volume.mock.calls).toEqual([[{ level: 10 }], [{ level: 20, muted: true }]]);
  });

  it('goes on to what was asked on the new PC when the request of the previous one fails', async () => {
    const ctx = setup();
    const release = holdFirst(ctx, failure);
    const first = ctx.volume.set({ level: 10 });
    void ctx.volume.set({ level: 20 });
    ctx.choice.scope.mockReturnValue('pc-b');
    release();
    expect(await first).toBeNull();
    expect(ctx.api.volume).toHaveBeenLastCalledWith({ level: 20, muted: undefined });
    expect(ctx.volume.level()?.level).toBe(20);
  });

  it('forgets the level that could not leave because the PC went away', async () => {
    const ctx = setup();
    const release = holdFirst(ctx);
    const first = ctx.volume.set({ level: 10 });
    void ctx.volume.set({ level: 90 });
    ctx.canSend.mockReturnValue(false);
    release();
    await first;
    expect(ctx.api.volume).toHaveBeenCalledTimes(1);
    expect(ctx.volume.level()?.level).toBe(40);
  });

  it('accepts a new change after the queue rejects', async () => {
    const { volume, api, queueInput } = setup();
    queueInput.mockRejectedValueOnce(new Error('queue'));
    await expect(volume.set({ level: 10 })).rejects.toThrow('queue');
    await volume.set({ level: 20 });
    expect(api.volume).toHaveBeenCalledExactlyOnceWith({ level: 20, muted: undefined });
  });

  it('discard drops both what is shown and what waits to leave', async () => {
    const ctx = setup();
    const release = holdFirst(ctx);
    const first = ctx.volume.set({ level: 10 });
    void ctx.volume.set({ level: 90 });
    ctx.volume.discard();
    expect(ctx.volume.level()?.level).toBe(40);
    release();
    await first;
    expect(ctx.api.volume).toHaveBeenCalledTimes(1);
  });

  it('waits the whole delay again after each new refresh request', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { volume, availability } = setup();
    volume.scheduleRefresh();
    await vi.advanceTimersByTimeAsync(VOLUME_REFRESH_MS - 1);
    volume.scheduleRefresh();
    await vi.advanceTimersByTimeAsync(VOLUME_REFRESH_MS - 1);
    expect(availability.refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(availability.refresh).toHaveBeenCalledTimes(1);
  });

  it('forgets the level asked on a refresh after the volume keys', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { volume } = setup();
    await volume.set({ level: 70 });
    volume.scheduleRefresh(true);
    expect(volume.level()?.level).toBe(70);
    volume.scheduleRefresh();
    expect(volume.level()?.level).toBe(40);
  });
});
