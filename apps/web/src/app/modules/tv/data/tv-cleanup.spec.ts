import { CLEANUP_FREED_MIN_MB, freedMegabytes } from './tv-cleanup';

describe('freedMegabytes', () => {
  it('rounds to the nearest ten and ignores what is not a usable number', () => {
    expect(freedMegabytes({ freedMb: 383 })).toBe(380);
    expect(freedMegabytes({ freedMb: 385 })).toBe(390);
    expect(freedMegabytes({ freedMb: null })).toBeNull();
    expect(freedMegabytes({ freedMb: -50 })).toBeNull();
    expect(freedMegabytes({ freedMb: Number.NaN })).toBeNull();
  });

  it('does not promise a few megabytes: tiny numbers are noise of the memory reading', () => {
    expect(freedMegabytes({ freedMb: CLEANUP_FREED_MIN_MB - 1 })).toBeNull();
    expect(freedMegabytes({ freedMb: CLEANUP_FREED_MIN_MB })).toBe(CLEANUP_FREED_MIN_MB);
  });
});
