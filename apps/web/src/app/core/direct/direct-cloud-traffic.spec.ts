import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_CLOUD_IDLE_MS } from './direct-channel-timing';
import { DirectCloudTraffic } from './direct-cloud-traffic';

/** A cloud request that ends when the test says so. */
function request() {
  let finish!: () => void;
  let fail!: (error: unknown) => void;
  const call = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  return { call, finish, fail };
}

describe('DirectCloudTraffic', () => {
  let cloud: DirectCloudTraffic;

  beforeEach(() => {
    vi.useFakeTimers();
    cloud = new DirectCloudTraffic();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('is quiet before the cloud is used', () => {
    expect(cloud.quiet()).toBe(true);
  });

  it('numbers the requests from one and keeps the last number', () => {
    expect(cloud.lastSeq).toBe(0);
    expect(cloud.nextSeq()).toBe(1);
    expect(cloud.nextSeq()).toBe(2);
    expect(cloud.lastSeq).toBe(2);
  });

  it('draws one epoch per page', () => {
    expect(cloud.epoch).toMatch(/^[0-9a-f]{16}$/);
    expect(new DirectCloudTraffic().epoch).not.toBe(cloud.epoch);
  });

  it('is quiet again one round trip after the request ends', async () => {
    const { call, finish } = request();
    expect(cloud.track(call)).toBe(call);
    await vi.advanceTimersByTimeAsync(300);
    expect(cloud.quiet()).toBe(false);

    finish();
    await vi.advanceTimersByTimeAsync(299);
    expect(cloud.quiet()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(cloud.quiet()).toBe(true);
  });

  it('waits for every request in flight, and a failed one counts as ended', async () => {
    const first = request();
    const second = request();
    void cloud.track(first.call);
    cloud.track(second.call).catch(() => undefined);

    first.finish();
    await vi.advanceTimersByTimeAsync(MAX_CLOUD_IDLE_MS);
    expect(cloud.quiet()).toBe(false);

    second.fail(new Error('offline'));
    await vi.advanceTimersByTimeAsync(MAX_CLOUD_IDLE_MS);
    expect(cloud.quiet()).toBe(true);
  });

  it('limits the wait after a slow request', async () => {
    const { call, finish } = request();
    void cloud.track(call);
    await vi.advanceTimersByTimeAsync(MAX_CLOUD_IDLE_MS * 5);
    finish();
    await vi.advanceTimersByTimeAsync(MAX_CLOUD_IDLE_MS - 1);
    expect(cloud.quiet()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(cloud.quiet()).toBe(true);
  });

  it('is not quiet while a command is expected to go through it', async () => {
    cloud.expectRequest();
    await vi.advanceTimersByTimeAsync(MAX_CLOUD_IDLE_MS - 1);
    expect(cloud.quiet()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(cloud.quiet()).toBe(true);
  });
});
