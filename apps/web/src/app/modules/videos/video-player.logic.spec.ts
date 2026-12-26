import { describe, expect, it } from 'vitest';
import {
  clampRate,
  clampTime,
  formatPlayerTime,
  frameDuration,
  instagramPermalink,
  markClip,
} from './video-player.logic';

describe('video-player.logic edge cases', () => {
  it('leaves the time unbounded above while the duration is unknown', () => {
    expect(clampTime(42, 0)).toBe(42);
    expect(clampTime(42, Number.NaN)).toBe(42);
    expect(clampTime(-1, 0)).toBe(0);
  });

  it('resets a non-finite rate to normal speed', () => {
    expect(clampRate(Number.NaN)).toBe(1);
    expect(clampRate(Number.POSITIVE_INFINITY)).toBe(1);
  });

  it('uses the default frame duration for a non-finite fps', () => {
    expect(frameDuration(Number.POSITIVE_INFINITY)).toBeCloseTo(1 / 30);
  });

  it('keeps the end mark when the new start does not pass it', () => {
    expect(markClip({ start: null, end: 8 }, 'start', 5)).toEqual({ start: 5, end: 8 });
    expect(markClip({ start: null, end: 8 }, 'start', 8)).toEqual({ start: 8, end: 8 });
  });

  it('formats a non-finite time as zero', () => {
    expect(formatPlayerTime(Number.NaN)).toBe('0:00.00');
    expect(formatPlayerTime(Number.POSITIVE_INFINITY)).toBe('0:00.00');
  });

  it('rejects instagram pages that are not a reel or post', () => {
    expect(instagramPermalink('https://www.instagram.com/someuser/')).toBeNull();
  });
});
