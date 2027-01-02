import { HttpErrorResponse } from '@angular/common/http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DIRECT_BACKOFF_MS } from './direct-channel';
import {
  pcStatus,
  tvTarget,
  flush,
  setup,
  finishOpening,
  openForTv,
} from './direct-channel-tv-helpers';

afterEach(() => {
  vi.useRealTimers();
});

describe('DirectChannel demand left after the PC screen closes', () => {
  const refusal = (type: string) =>
    new HttpErrorResponse({
      status: 403,
      error: { type: `https://uniover.dev/problems/${type}` },
    });

  it('opens for the TV when the PC screen closes after a forbidden joint offer', async () => {
    const { channel, signaling, connections, pc } = setup();
    signaling.offer.mockRejectedValueOnce(refusal('pc-direct-forbidden'));
    channel.start('pc');
    channel.start('tv');
    pc.set(pcStatus());
    channel.setTvTarget(tvTarget());
    try {
      await vi.waitFor(() => expect(channel.pcOfferRefusal()).toBe('forbidden'));
      await flush();
      expect(signaling.offer).toHaveBeenCalledTimes(1);

      channel.stop('pc');

      await vi.waitFor(() => expect(signaling.offer).toHaveBeenCalledTimes(2));
      expect(signaling.offer.mock.calls[1]![1]).toEqual({ scopes: ['tv'], tvId: 'tv-1' });
      expect(channel.pcOfferRefusal()).toBeNull();
      await finishOpening(channel, connections, 1);
    } finally {
      channel.stop('tv');
    }
  });

  it('opens for the TV at once when the PC screen closes during a forbidden joint offer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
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
    pc.set(pcStatus());
    channel.setTvTarget(tvTarget());
    try {
      // A oferta conjunta (pc + tv) fica no ar até o teste decidir.
      await vi.advanceTimersByTimeAsync(10);
      expect(signaling.offer).toHaveBeenCalledTimes(1);
      expect(signaling.offer.mock.calls[0]![1]).toEqual({ scopes: ['pc', 'tv'], tvId: 'tv-1' });

      // A tela do PC fecha durante a negociação e só então a API recusa o PC (403 `pc-direct-forbidden`).
      channel.stop('pc');
      refuse(refusal('pc-direct-forbidden'));

      // A recusa era do PC: a TV que sobrou abre bem antes do primeiro recuo, e a recusa não fica na tela que já fechou.
      await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]! / 10);
      expect(signaling.offer).toHaveBeenCalledTimes(2);
      expect(signaling.offer.mock.calls[1]![1]).toEqual({ scopes: ['tv'], tvId: 'tv-1' });
      expect(channel.pcOfferRefusal()).toBeNull();
      await finishOpening(channel, connections, 1);

      // Nada volta a pedir o PC sozinho.
      await vi.advanceTimersByTimeAsync(120_000);
      expect(signaling.offer).toHaveBeenCalledTimes(2);
    } finally {
      channel.stop('tv');
    }
  });

  it('keeps an open TV channel untouched when the PC screen closes', async () => {
    const { channel, signaling, connections } = setup();
    try {
      await openForTv(channel, connections);
      channel.start('pc');

      channel.stop('pc');
      await flush();

      expect(signaling.offer).toHaveBeenCalledTimes(1);
      expect(connections).toHaveLength(1);
      expect(connections[0]!.closed).toBe(false);
      expect(channel.mode()).toBe('direct');
    } finally {
      channel.stop('tv');
    }
  });
});
