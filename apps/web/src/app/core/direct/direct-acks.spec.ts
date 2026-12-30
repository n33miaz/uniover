import { HttpErrorResponse } from '@angular/common/http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACK_TIMEOUT_MS } from './direct-channel-timing';
import { DirectAcks, DirectRetryCloud } from './direct-acks';
import { failureFor } from './direct-failure';

describe('DirectAcks', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves an acknowledged command, removes it, and cancels its timeout', async () => {
    vi.useFakeTimers();
    const acks = new DirectAcks();
    const pending = acks.send('one', false, vi.fn());

    expect(acks.size).toBe(1);
    acks.answer('one', { ok: true });

    await expect(pending).resolves.toBeUndefined();
    expect(acks.size).toBe(0);
    await vi.advanceTimersByTimeAsync(ACK_TIMEOUT_MS);
    expect(acks.size).toBe(0);
  });

  it.each(['busy', 'rate_limited'])('retries %s through the cloud when enabled', async (code) => {
    const acks = new DirectAcks();
    const pending = acks.send('one', true, vi.fn());

    acks.answer('one', { ok: false, c: code });

    await expect(pending).rejects.toBeInstanceOf(DirectRetryCloud);
    expect(acks.size).toBe(0);
  });

  it.each([
    { retryByCloud: false, code: 'busy' },
    { retryByCloud: false, code: 'rate_limited' },
    { retryByCloud: true, code: 'invalid_message' },
    { retryByCloud: true, code: undefined },
  ])('uses failureFor when cloud retry is unavailable ($retryByCloud, $code)', async ({ retryByCloud, code }) => {
    const acks = new DirectAcks();
    const pending = acks.send('one', retryByCloud, vi.fn());
    const message: Record<string, unknown> = { ok: false };
    if (code !== undefined) message['c'] = code;

    acks.answer('one', message);

    await expect(pending).rejects.toEqual(failureFor(code));
    expect(acks.size).toBe(0);
  });

  it('ignores unknown and already settled answers', async () => {
    const acks = new DirectAcks();
    acks.answer('unknown', { ok: false, c: 'busy' });
    const pending = acks.send('one', false, vi.fn());

    acks.answer('one', { ok: true });
    acks.answer('one', { ok: false, c: 'busy' });

    await expect(pending).resolves.toBeUndefined();
    expect(acks.size).toBe(0);
  });

  it('rejects timed out commands with 504 and clears pending state', async () => {
    vi.useFakeTimers();
    const acks = new DirectAcks();
    const pending = acks.send('one', false, vi.fn());

    const rejection = expect(pending).rejects.toMatchObject({ status: 504 });
    await vi.advanceTimersByTimeAsync(ACK_TIMEOUT_MS);

    await rejection;
    expect(acks.size).toBe(0);
  });

  it('cleans up when send throws and rejects with the thrown error', async () => {
    vi.useFakeTimers();
    const acks = new DirectAcks();
    const thrown = new Error('send failed');
    const pending = acks.send('one', false, () => {
      throw thrown;
    });

    await expect(pending).rejects.toBe(thrown);
    expect(acks.size).toBe(0);
    await vi.advanceTimersByTimeAsync(ACK_TIMEOUT_MS);
    expect(acks.size).toBe(0);
  });

  it('fails all pending commands with 504 and empties the pending state', async () => {
    vi.useFakeTimers();
    const acks = new DirectAcks();
    const first = acks.send('one', false, vi.fn());
    const second = acks.send('two', false, vi.fn());

    const firstRejection = expect(first).rejects.toBeInstanceOf(HttpErrorResponse);
    const secondRejection = expect(second).rejects.toBeInstanceOf(HttpErrorResponse);
    acks.failAll();

    await Promise.all([firstRejection, secondRejection]);
    expect(acks.size).toBe(0);
    await vi.advanceTimersByTimeAsync(ACK_TIMEOUT_MS);
    expect(acks.size).toBe(0);
  });
});
