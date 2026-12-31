import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UPDATE_WRITES_WAIT_MS } from './pwa-update-options';
import type { TimeLimit } from './stale-worker-cleanup';
import { UpdateTap } from './update-tap';
import type { UnsavedWork } from './unsaved-work';

function setup(options: { win?: Window | null; dirty?: boolean; writing?: boolean } = {}) {
  let dirty = options.dirty ?? false;
  let writing = options.writing ?? false;
  let newDirty = false;
  const source = () => dirty;
  const newSource = () => newDirty;
  const dirtySources = (): (() => boolean)[] => {
    const sources: (() => boolean)[] = [];
    if (dirty) sources.push(source);
    if (newDirty) sources.push(newSource);
    return sources;
  };
  const unsaved = {
    needsConfirmation: vi.fn(() => dirty),
    isWriting: vi.fn(() => writing),
    dirtySources: vi.fn(dirtySources),
  };
  const limit: TimeLimit = (promise) => promise;
  const clearError = vi.fn();
  const proceed = vi.fn();
  const win = options.win === undefined ? null : options.win;
  const tap = new UpdateTap(
    win,
    unsaved as unknown as UnsavedWork,
    limit,
    () => false,
    clearError,
    proceed,
  );
  return {
    tap,
    unsaved,
    clearError,
    proceed,
    setDirty(value: boolean) {
      dirty = value;
    },
    setWriting(value: boolean) {
      writing = value;
    },
    setNewDirty(value: boolean) {
      newDirty = value;
    },
  };
}

function windowWithoutOtherTabs(): Window {
  return {
    navigator: { locks: { query: vi.fn().mockResolvedValue({ held: [], pending: [] }) } },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  } as unknown as Window;
}

describe('UpdateTap', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('clears the previous error and proceeds on a clean tap', async () => {
    const { tap, clearError, proceed } = setup();

    await tap.applyUpdate();

    expect(clearError).toHaveBeenCalledOnce();
    expect(proceed).toHaveBeenCalledOnce();
    expect(tap.deciding).toBe(false);
    expect(tap.updateDeciding()).toBe(true);
  });

  it('does not start while an update is applying or another tap is deciding', async () => {
    const { tap, clearError, proceed } = setup({ win: windowWithoutOtherTabs() });
    const applyingTap = new UpdateTap(
      null,
      {} as UnsavedWork,
      vi.fn(),
      () => true,
      clearError,
      proceed,
    );

    await applyingTap.applyUpdate();
    const first = tap.applyUpdate();
    await tap.applyUpdate();
    await first;

    expect(clearError).toHaveBeenCalledOnce();
    expect(proceed).toHaveBeenCalledOnce();
  });

  it('asks before proceeding when this tab has unsaved work', async () => {
    const { tap, proceed } = setup({ dirty: true });

    await tap.applyUpdate();

    expect(tap.confirmingUpdate()).toBe('mine');
    expect(tap.updateDeciding()).toBe(false);
    expect(proceed).not.toHaveBeenCalled();
  });

  it('waits for writes up to the deadline and then proceeds', async () => {
    const { tap, proceed, setWriting } = setup({ win: windowWithoutOtherTabs(), writing: true });

    const pending = tap.applyUpdate();
    await vi.advanceTimersByTimeAsync(UPDATE_WRITES_WAIT_MS);
    await pending;

    expect(proceed).toHaveBeenCalledOnce();
    setWriting(false);
  });

  it('asks again when a new dirty source appears during confirmation', async () => {
    const { tap, setDirty, setWriting, setNewDirty, proceed } = setup({ win: windowWithoutOtherTabs(), dirty: true });
    await tap.applyUpdate();
    setDirty(false);
    tap.confirmingUpdate.set('mine');
    setWriting(true);

    const confirmed = tap.confirmUpdate();
    await vi.advanceTimersByTimeAsync(100);
    setNewDirty(true);
    setWriting(false);
    await vi.advanceTimersByTimeAsync(100);
    await confirmed;

    expect(tap.confirmingUpdate()).toBe('mine');
    expect(tap.updateDeciding()).toBe(false);
    expect(proceed).not.toHaveBeenCalled();
  });

  it('cancels the confirmation without proceeding', async () => {
    const { tap, proceed } = setup({ dirty: true });
    await tap.applyUpdate();

    tap.cancelUpdate();

    expect(tap.confirmingUpdate()).toBeNull();
    expect(proceed).not.toHaveBeenCalled();
  });

  it('proceeds after the person confirms the current dirty work', async () => {
    const { tap, proceed } = setup({ dirty: true });
    await tap.applyUpdate();

    await tap.confirmUpdate();

    expect(tap.confirmingUpdate()).toBeNull();
    expect(proceed).toHaveBeenCalledOnce();
  });

  it('falls back to proceeding when the other-tab lock query fails', async () => {
    const win = {
      navigator: { locks: { query: vi.fn().mockRejectedValue(new Error('unavailable')) } },
    } as unknown as Window;
    const { tap, proceed } = setup({ win });

    await tap.applyUpdate();

    expect(proceed).toHaveBeenCalledOnce();
    expect(tap.confirmingUpdate()).toBeNull();
  });

  it('restores the deciding guard after an error from the unsaved-work check', async () => {
    const { tap, unsaved } = setup();
    vi.spyOn(unsaved, 'needsConfirmation').mockImplementation(() => {
      throw new Error('check failed');
    });

    await expect(tap.applyUpdate()).rejects.toThrow('check failed');

    expect(tap.deciding).toBe(false);
  });
});
