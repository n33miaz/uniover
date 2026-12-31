import { describe, expect, it } from 'vitest';
import {
  ACK_TIMEOUT_MS,
  AT_ONCE_RETRY_GAP_MS,
  DIRECT_BACKOFF_MS,
  DIRECT_HIDDEN_GRACE_MS,
  DIRECT_TV_HIDDEN_GRACE_MS,
  DIRECT_TV_MAX_RTT_MS,
  MAX_CLOUD_IDLE_MS,
  RENEW_MARGIN_MS,
  RENEW_RETRY_MS,
  RENEW_SWAP_LIMIT_MS,
  STABLE_MS,
  STALLED_FIRST_RETRY_MS,
} from './direct-channel-timing';

describe('direct channel timing', () => {
  it('uses the expected backoff values and repeats the final delay at the boundary', () => {
    expect(DIRECT_BACKOFF_MS).toEqual([5_000, 15_000, 60_000]);
    expect(DIRECT_BACKOFF_MS).toHaveLength(3);
    expect(DIRECT_BACKOFF_MS[0]).toBe(5_000);
    expect(DIRECT_BACKOFF_MS.at(-1)).toBe(60_000);
  });

  it.each([
    ['stalled first retry', STALLED_FIRST_RETRY_MS, 1_500],
    ['at once retry gap', AT_ONCE_RETRY_GAP_MS, 10_000],
    ['ack timeout', ACK_TIMEOUT_MS, 6_500],
    ['renew margin', RENEW_MARGIN_MS, 30_000],
    ['stable window', STABLE_MS, 60_000],
    ['hidden page grace', DIRECT_HIDDEN_GRACE_MS, 30_000],
    ['hidden TV page grace', DIRECT_TV_HIDDEN_GRACE_MS, 15_000],
    ['renew retry', RENEW_RETRY_MS, 5_000],
    ['renew swap limit', RENEW_SWAP_LIMIT_MS, 8_000],
    ['maximum cloud idle', MAX_CLOUD_IDLE_MS, 2_000],
    ['maximum direct TV round trip', DIRECT_TV_MAX_RTT_MS, 250],
  ])('exports the %s boundary in milliseconds', (_name, actual, expected) => {
    expect(actual).toBe(expected);
    expect(actual).toBeGreaterThan(0);
  });
});
