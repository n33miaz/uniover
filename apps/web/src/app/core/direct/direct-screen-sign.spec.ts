import { afterEach, describe, expect, it, vi } from 'vitest';
import { DirectScreenSign } from './direct-screen-sign';

describe('DirectScreenSign channel state', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('compares only the last two served channels when both agent IDs are known', () => {
    const sign = new DirectScreenSign();
    sign.serves('s1', 'pc-a');
    sign.serves('s2', 'pc-a');
    expect(sign.samePc('s1', 's2')).toBe(true);

    sign.serves('s3', 'pc-b');
    expect(sign.samePc('s2', 's3')).toBe(false);
    expect(sign.samePc('s1', 's3')).toBeNull();
  });

  it('returns null for unknown channels and channels without an agent ID', () => {
    const sign = new DirectScreenSign();
    sign.serves('s1', 'pc-a');
    expect(sign.samePc('s1', 'unknown')).toBeNull();

    sign.serves('s2', null);
    expect(sign.samePc('s1', 's2')).toBeNull();
  });
});

describe('DirectScreenSign heard state', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns the heard time only for its parent session', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T12:00:00.000Z'));
    const sign = new DirectScreenSign();
    sign.heard('s1');

    expect(sign.lastHeard('s1')).toBe(Date.now());
    expect(sign.lastHeard('s2')).toBe(0);
    expect(sign.lastHeard(null)).toBe(0);
  });

  it('forgets only the current viewer and preserves a newer viewer timestamp', () => {
    vi.useFakeTimers();
    const sign = new DirectScreenSign();
    const oldViewer = {};
    const currentViewer = {};

    vi.setSystemTime(new Date('2026-12-30T12:00:00.000Z'));
    sign.heard('s1', oldViewer);
    vi.setSystemTime(new Date('2026-12-30T12:00:01.000Z'));
    sign.heard('s1', currentViewer);
    sign.forget(oldViewer);
    expect(sign.lastHeard('s1')).toBe(Date.now());

    sign.forget(currentViewer);
    expect(sign.lastHeard('s1')).toBe(0);
  });

  it('invalidates heard bytes after a network change until new bytes arrive', () => {
    vi.useFakeTimers();
    const sign = new DirectScreenSign();
    vi.setSystemTime(new Date('2026-12-30T12:00:00.000Z'));
    sign.heard('s1');

    vi.setSystemTime(new Date('2026-12-30T12:00:01.000Z'));
    sign.networkChanged();
    expect(sign.lastHeard('s1')).toBe(0);

    vi.setSystemTime(new Date('2026-12-30T12:00:02.000Z'));
    sign.heard('s1');
    expect(sign.lastHeard('s1')).toBe(Date.now());
  });
});

describe('DirectScreenSign dropped session state', () => {
  it('matches only the most recently recorded dropped session', () => {
    const sign = new DirectScreenSign();
    sign.outlive('s1');
    expect(sign.outlives('s1')).toBe(true);
    expect(sign.outlives('s2')).toBe(false);

    sign.outlive('s2');
    expect(sign.outlives('s1')).toBe(false);
    expect(sign.outlives('s2')).toBe(true);
  });
});
