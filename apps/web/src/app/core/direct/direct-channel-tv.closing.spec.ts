import { HttpErrorResponse } from '@angular/common/http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OPEN_TIMEOUT_MS } from './direct-channel';
import { pcStatus, tvTarget, setup, finishOpening, openForTv } from './direct-channel-tv-helpers';

afterEach(() => {
  vi.useRealTimers();
});

describe('DirectChannel closing for access reasons', () => {
  it('reopens at once when the agent says rescoped (a scope was lost, not the whole access)', async () => {
    const { channel, connections, signaling } = setup();
    const { input } = await openForTv(channel, connections);

    input.receive({ k: 'bye', r: 'rescoped' });
    await vi.waitFor(() => expect(connections).toHaveLength(2));

    expect(signaling.offer).toHaveBeenCalledTimes(2);
  });

  it('cancels a deferred retry when the peer is replaced during negotiation', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { channel, signaling, connections, pc } = setup();
    channel.setTvTarget(tvTarget());
    channel.start('pc');
    channel.start('tv');
    pc.set(pcStatus());
    try {
      await vi.waitFor(() => expect(connections[0]?.remoteDescription).toBeTruthy());
      const first = connections[0]!;
      first.channel('pointer').open();
      first.channel('input').open();
      await vi.waitFor(() => expect(first.channel('input').last('auth')).toBeDefined());

      channel.retryNow();
      first.channel('input').receive({ k: 'bye', r: 'replaced' });
      expect(signaling.close).toHaveBeenCalled();
      // A abertura só termina (e a tentativa adiada só rodaria) quando o prazo do `ready` vence.
      await vi.advanceTimersByTimeAsync(OPEN_TIMEOUT_MS + 100);

      expect(connections).toHaveLength(1);
      expect(signaling.offer).toHaveBeenCalledTimes(1);
    } finally {
      channel.stop('pc');
      channel.stop('tv');
    }
  });

  it('cancels a deferred retry after revocation and reconnects only after reopening', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { channel, signaling, connections, pc } = setup();
    channel.setTvTarget(tvTarget());
    channel.start('pc');
    channel.start('tv');
    pc.set(pcStatus());
    try {
      await vi.waitFor(() => expect(connections[0]?.remoteDescription).toBeTruthy());
      const first = connections[0]!;
      first.channel('pointer').open();
      first.channel('input').open();
      await vi.waitFor(() => expect(first.channel('input').last('auth')).toBeDefined());

      channel.retryNow();
      first.channel('input').receive({ k: 'bye', r: 'revoked' });
      await vi.advanceTimersByTimeAsync(120_000);

      expect(connections).toHaveLength(1);
      expect(signaling.offer).toHaveBeenCalledTimes(1);

      channel.stop('pc');
      channel.stop('tv');
      channel.start('pc');
      await vi.advanceTimersByTimeAsync(10);

      await vi.waitFor(() => expect(connections).toHaveLength(2));
      expect(signaling.offer).toHaveBeenCalledTimes(2);
    } finally {
      channel.stop('pc');
    }
  });

  it('does not try again by itself after revoked', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { channel, connections } = setup();
    channel.setTvTarget(tvTarget());
    channel.start('tv');
    await vi.advanceTimersByTimeAsync(10);
    const { input } = await finishOpening(channel, connections, 0);

    input.receive({ k: 'bye', r: 'revoked' });
    await vi.advanceTimersByTimeAsync(120_000);

    expect(connections).toHaveLength(1);
  });

  it('does not try again when the API says the person cannot use the channel (403)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { channel, signaling, connections } = setup();
    signaling.offer.mockRejectedValueOnce(
      new HttpErrorResponse({
        status: 403,
        error: { type: 'https://uniover.dev/problems/pc-direct-forbidden' },
      }),
    );
    channel.setTvTarget(tvTarget());
    channel.start('tv');
    await vi.advanceTimersByTimeAsync(120_000);

    expect(signaling.offer).toHaveBeenCalledTimes(1);
    expect(connections).toHaveLength(1);
    expect(channel.mode()).toBe('cloud');
  });

  it('keeps going through the ordinary backoff when the computer is busy with another person (409)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { channel, signaling } = setup();
    signaling.offer.mockRejectedValueOnce(
      new HttpErrorResponse({
        status: 409,
        error: { type: 'https://uniover.dev/problems/pc-direct-busy' },
      }),
    );
    channel.setTvTarget(tvTarget());
    channel.start('tv');
    await vi.advanceTimersByTimeAsync(10);
    expect(signaling.offer).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(6_000);

    expect(signaling.offer).toHaveBeenCalledTimes(2);
  });
});
