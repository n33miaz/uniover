import { afterEach, describe, expect, it, vi } from 'vitest';
import { type DirectAnswer } from './direct-channel';
import { pcStatus, flush, setup, finishOpening, openForTv } from './direct-channel-tv-helpers';

afterEach(() => {
  vi.useRealTimers();
});

describe('DirectChannel follows the PC in use', () => {
  const PC_READY = { k: 'ready', life: 600, caps: [], sc: ['pc'] };

  /** A API abre cada canal no PC que `target` diz, como ela escolhe na hora da oferta. */
  function setupOn(target: { agentId: string | undefined }, shown: string | undefined) {
    const harness = setup(pcStatus(shown === undefined ? {} : { agentId: shown }));
    harness.signaling.offer.mockImplementation((_sdp, request) =>
      Promise.resolve<DirectAnswer>({
        sessionId: `s${harness.connections.length}`,
        sdp: 'ANSWER',
        token: `tok-${harness.connections.length}`,
        scopes: [...request.scopes],
        ...(target.agentId === undefined ? {} : { agentId: target.agentId }),
      }),
    );
    return harness;
  }

  it('reopens on the new PC when the PC in use changes, and the old channel carries nothing more', async () => {
    const target = { agentId: 'pc-a' };
    const { channel, signaling, connections, pc } = setupOn(target, 'pc-a');
    const lost = vi.fn();
    channel.onLost(lost);
    channel.start('pc');
    try {
      const first = await finishOpening(channel, connections, 0, PC_READY);
      expect(channel.canUse()).toBe(true);

      target.agentId = 'pc-b';
      pc.set(pcStatus({ agentId: 'pc-b' }));
      // Antes mesmo de o canal ser refeito, o próximo comando já não sai para o PC de antes.
      expect(channel.canUse()).toBe(false);

      await vi.waitFor(() => expect(signaling.offer).toHaveBeenCalledTimes(2));
      expect(first.input.readyState).toBe('closed');
      expect(signaling.close).toHaveBeenCalledWith('s1', false);
      // A tela solta o que segurava no PC de antes.
      expect(lost).toHaveBeenCalledTimes(1);

      await finishOpening(channel, connections, 1, PC_READY);
      expect(channel.canUse()).toBe(true);
      await flush();
      expect(signaling.offer).toHaveBeenCalledTimes(2);
    } finally {
      channel.stop('pc');
    }
  });

  it('keeps the channel when the PC in use is the same, offline, or not identified by an older API', async () => {
    const { channel, signaling, connections, pc } = setupOn({ agentId: 'pc-a' }, 'pc-a');
    channel.start('pc');
    try {
      await finishOpening(channel, connections, 0, PC_READY);
      for (const next of [
        pcStatus({ agentId: 'pc-a' }),
        pcStatus({ agentId: 'pc-b', online: false }),
        pcStatus(),
      ]) {
        pc.set(next);
        await flush();
        expect(channel.canUse()).toBe(true);
      }
      expect(signaling.offer).toHaveBeenCalledTimes(1);
    } finally {
      channel.stop('pc');
    }
  });

  it('reads the status again, without reopening in a loop, when the offer opened on a newer PC', async () => {
    const { channel, signaling, connections, pc, refresh } = setupOn({ agentId: 'pc-b' }, 'pc-a');
    channel.start('pc');
    try {
      await finishOpening(channel, connections, 0, PC_READY);
      await flush();
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(signaling.offer).toHaveBeenCalledTimes(1);
      expect(channel.canUse()).toBe(true);

      pc.set(pcStatus({ agentId: 'pc-b' }));
      await flush();
      expect(signaling.offer).toHaveBeenCalledTimes(1);
      expect(channel.canUse()).toBe(true);
    } finally {
      channel.stop('pc');
    }
  });

  it('keeps a channel that only carries the TV when the PC in use changes', async () => {
    const { channel, signaling, connections, pc } = setup(pcStatus({ agentId: 'pc-a' }));
    await openForTv(channel, connections);
    try {
      pc.set(pcStatus({ agentId: 'pc-b' }));
      await flush();
      expect(channel.mode()).toBe('direct');
      expect(channel.canUseTv()).toBe(true);
      expect(signaling.offer).toHaveBeenCalledTimes(1);
    } finally {
      channel.stop('tv');
    }
  });
});
