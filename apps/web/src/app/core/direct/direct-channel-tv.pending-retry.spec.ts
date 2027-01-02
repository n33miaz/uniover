import { HttpErrorResponse } from '@angular/common/http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DirectChannel } from './direct-channel';
import { pcStatus, tvTarget, flush, setup } from './direct-channel-tv-helpers';

afterEach(() => {
  vi.useRealTimers();
});

describe('DirectChannel pending retry of a PC-only attempt', () => {
  async function pendingRetry(afterRetryRequested: (channel: DirectChannel) => void) {
    const { channel, signaling, pc } = setup();
    let refuse: (error: unknown) => void = () => undefined;
    signaling.offer.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          refuse = reject;
        }),
    );
    // A TV conhecida mas sem uso agora: a oferta do PC não pede o escopo da TV.
    channel.setTvTarget(tvTarget({ usable: false }));
    channel.start('pc');
    pc.set(pcStatus());
    await vi.waitFor(() => expect(signaling.offer).toHaveBeenCalledTimes(1));
    expect(signaling.offer.mock.calls[0]![1]).toEqual({ scopes: ['pc'], tvId: null });

    channel.retryNow();
    afterRetryRequested(channel);
    refuse(
      new HttpErrorResponse({
        status: 403,
        error: { type: 'https://uniover.dev/problems/pc-device-pending' },
      }),
    );
    return { channel, signaling };
  }

  it('retries when the TV target exists but the attempt did not ask for the TV', async () => {
    const { channel, signaling } = await pendingRetry(() => undefined);
    try {
      await vi.waitFor(() => expect(signaling.offer).toHaveBeenCalledTimes(2));
    } finally {
      channel.stop('pc');
    }
  });

  it('retries when the TV target changes but the attempt did not ask for the TV', async () => {
    const { channel, signaling } = await pendingRetry((target) =>
      target.setTvTarget(tvTarget({ tvId: 'tv-2', usable: false })),
    );
    try {
      await vi.waitFor(() => expect(signaling.offer).toHaveBeenCalledTimes(2));
    } finally {
      channel.stop('pc');
    }
  });

  it('drops the pending retry when the TV the attempt asked for changed', async () => {
    const { channel, signaling, connections, pc } = setup();
    let refuse: (error: unknown) => void = () => undefined;
    signaling.offer.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          refuse = reject;
        }),
    );
    channel.start('pc');
    channel.start('tv');
    channel.setTvTarget(tvTarget());
    pc.set(pcStatus());
    try {
      await vi.waitFor(() => expect(signaling.offer).toHaveBeenCalledTimes(1));
      expect(signaling.offer.mock.calls[0]![1]).toEqual({ scopes: ['pc', 'tv'], tvId: 'tv-1' });

      channel.retryNow();
      channel.setTvTarget(tvTarget({ tvId: 'tv-2' }));
      refuse(
        new HttpErrorResponse({
          status: 403,
          error: { type: 'https://uniover.dev/problems/pc-device-pending' },
        }),
      );
      await flush();

      expect(connections.length).toBeGreaterThanOrEqual(1);
      // Nenhuma repetição imediata para a TV antiga: a próxima oferta já nasce para a TV nova.
      for (const call of signaling.offer.mock.calls.slice(1)) {
        expect(call[1].tvId).toBe('tv-2');
      }
    } finally {
      channel.stop('pc');
      channel.stop('tv');
    }
  });
});
