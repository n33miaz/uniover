import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BYE_FLUSH_MS, type DirectScope } from './direct-channel';
import { DirectUsage } from './direct-usage';
import {
  TV_MESSAGES,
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

describe('DirectChannel scopes', () => {
  it('measures from returning to the app until the channel is ready', async () => {
    const { channel, connections } = setup();
    const note = vi.spyOn(TestBed.inject(DirectUsage), 'noteResume');
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    visibility.mockReturnValue('visible');
    try {
      await openForTv(channel, connections);
      expect(note).not.toHaveBeenCalled();

      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pagehide'));
      expect(channel.mode()).toBe('cloud');

      visibility.mockReturnValue('visible');
      const before = performance.now();
      document.dispatchEvent(new Event('visibilitychange'));
      expect(note).not.toHaveBeenCalled();
      await finishOpening(channel, connections, 1);
      expect(note).toHaveBeenCalledTimes(1);
      expect(note.mock.calls[0]?.[0]).toBeGreaterThanOrEqual(before);
      expect(performance.getEntriesByName('direct.resume-to-ready', 'measure')).toHaveLength(1);
    } finally {
      channel.stop('tv');
      visibility.mockRestore();
      note.mockRestore();
      performance.clearMeasures('direct.resume-to-ready');
    }
  });

  it('opens for the TV alone, asking only for the tv scope and the chosen TV', async () => {
    const { channel, signaling, connections } = setup();
    await openForTv(channel, connections);

    expect(signaling.offer).toHaveBeenCalledWith(expect.stringContaining('a=fingerprint'), {
      scopes: ['tv'],
      tvId: 'tv-1',
    });
    expect(channel.scopes()).toEqual(['tv']);
  });

  it('keeps the offer of the PC alone as it always was', async () => {
    const { channel, signaling, connections } = setup(pcStatus());
    channel.start('pc');
    await vi.waitFor(() => expect(connections[0]?.channels).toHaveLength(2));
    await finishOpening(channel, connections, 0, { k: 'ready', life: 600, caps: [], sc: ['pc'] });

    expect(signaling.offer).toHaveBeenCalledWith(expect.any(String), {
      scopes: ['pc'],
      tvId: null,
    });
  });

  it('asks for both scopes when both screens want the channel at the moment it opens', async () => {
    const { channel, signaling, connections, pc } = setup();
    channel.start('pc');
    channel.start('tv');
    await flush();
    expect(signaling.offer).not.toHaveBeenCalled();

    // O computador conecta e a TV fica usável ao mesmo tempo: um canal só, com os dois escopos.
    pc.set(pcStatus());
    channel.setTvTarget(tvTarget());
    await vi.waitFor(() => expect(signaling.offer).toHaveBeenCalled());

    expect(signaling.offer.mock.calls[0]![1]).toEqual({ scopes: ['pc', 'tv'], tvId: 'tv-1' });
    expect(connections).toHaveLength(1);
  });

  it('requests PC access again after approval when only TV access was granted', async () => {
    const { channel, signaling, connections, pc } = setup();
    signaling.offer.mockResolvedValueOnce({
      sessionId: 's1',
      sdp: 'ANSWER',
      token: 'tok-1',
      scopes: ['tv'],
    });
    channel.start('pc');
    channel.start('tv');
    pc.set(pcStatus());
    channel.setTvTarget(tvTarget());
    try {
      await finishOpening(channel, connections, 0);
      expect(channel.pcSessionId()).toBeNull();
      expect(signaling.offer).toHaveBeenCalledTimes(1);
      expect(signaling.offer.mock.calls[0]![1].scopes).toEqual(['pc', 'tv']);

      channel.retryNow();
      await finishOpening(channel, connections, 1, {
        k: 'ready',
        life: 600,
        sc: ['pc', 'tv'],
      });
      expect(channel.pcSessionId()).toBe('s2');
    } finally {
      channel.stop('pc');
      channel.stop('tv');
    }
  });

  it.each([
    { scopes: ['tv'] as DirectScope[], expectedSession: 's2' },
    { scopes: ['pc', 'tv'] as DirectScope[], expectedSession: 's1' },
  ])(
    'handles approval during negotiation when the offer grants $scopes',
    async ({ scopes, expectedSession }) => {
      const { channel, signaling, connections, pc } = setup();
      signaling.offer.mockResolvedValueOnce({
        sessionId: 's1',
        sdp: 'ANSWER',
        token: 'tok-1',
        scopes,
      });
      channel.start('pc');
      channel.start('tv');
      pc.set(pcStatus());
      channel.setTvTarget(tvTarget());
      try {
        await vi.waitFor(() => expect(connections[0]?.remoteDescription).toBeTruthy());
        expect(channel.mode()).toBe('cloud');
        expect(signaling.offer).toHaveBeenNthCalledWith(1, expect.any(String), {
          scopes: ['pc', 'tv'],
          tvId: 'tv-1',
        });

        channel.retryNow();
        expect(connections).toHaveLength(1);

        const first = connections[0]!;
        first.channel('pointer').open();
        first.channel('input').open();
        await vi.waitFor(() => expect(first.channel('input').last('auth')).toBeDefined());
        first.channel('input').receive({ k: 'ready', life: 600, caps: TV_MESSAGES });

        if (expectedSession === 's2') {
          await vi.waitFor(() => expect(signaling.offer).toHaveBeenCalledTimes(2));
          await finishOpening(channel, connections, 1);
          expect(signaling.close).toHaveBeenCalledWith('s1', false);
          expect(signaling.offer).toHaveBeenNthCalledWith(2, expect.any(String), {
            scopes: ['pc', 'tv'],
            tvId: 'tv-1',
          });
        } else {
          await vi.waitFor(() => expect(channel.mode()).toBe('direct'));
          expect(signaling.close).not.toHaveBeenCalled();
          expect(signaling.offer).toHaveBeenCalledTimes(1);
        }
        expect(channel.pcSessionId()).toBe(expectedSession);
        expect(channel.scopes()).toEqual(['pc', 'tv']);
      } finally {
        channel.stop('pc');
        channel.stop('tv');
      }
    },
  );

  it.each(['grants only the TV', 'is refused'])(
    'keeps the approval retry when the TV target is removed and the joint offer %s',
    async (outcome) => {
      const { channel, signaling, connections, pc } = setup();
      let settle: () => void = () => undefined;
      signaling.offer.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            settle = () =>
              outcome === 'is refused'
                ? reject(
                    new HttpErrorResponse({
                      status: 403,
                      error: { type: 'https://uniover.dev/problems/pc-device-pending' },
                    }),
                  )
                : resolve({ sessionId: 's1', sdp: 'ANSWER', token: 'tok-1', scopes: ['tv'] });
          }),
      );
      channel.start('pc');
      channel.start('tv');
      pc.set(pcStatus());
      channel.setTvTarget(tvTarget());
      try {
        await vi.waitFor(() => expect(signaling.offer).toHaveBeenCalledTimes(1));
        expect(signaling.offer.mock.calls[0]![1]).toEqual({ scopes: ['pc', 'tv'], tvId: 'tv-1' });

        channel.retryNow();
        channel.setTvTarget(null);
        settle();
        if (outcome !== 'is refused') {
          // O canal só da TV abre e já é refeito: não dá para esperar o modo `direct` dele.
          await vi.waitFor(() => expect(connections[0]?.remoteDescription).toBeTruthy());
          const first = connections[0]!;
          first.channel('pointer').open();
          first.channel('input').open();
          await vi.waitFor(() => expect(first.channel('input').last('auth')).toBeDefined());
          first.channel('input').receive({ k: 'ready', life: 600, caps: TV_MESSAGES });
        }

        await vi.waitFor(() => expect(signaling.offer).toHaveBeenCalledTimes(2));
        expect(signaling.offer.mock.calls[1]![1]).toEqual({ scopes: ['pc'], tvId: null });
        await finishOpening(channel, connections, 1, { k: 'ready', life: 600, sc: ['pc'] });
        expect(channel.pcSessionId()).toBe('s2');
      } finally {
        channel.stop('pc');
        channel.stop('tv');
      }
    },
  );

  it('does not open for the TV when the TV is not usable, and opens when it becomes usable', async () => {
    const { channel, signaling, connections } = setup();
    channel.setTvTarget(tvTarget({ usable: false }));
    channel.start('tv');
    await flush();

    expect(signaling.offer).not.toHaveBeenCalled();

    channel.setTvTarget(tvTarget());
    await vi.waitFor(() => expect(connections[0]?.channels).toHaveLength(2));
    expect(signaling.offer).toHaveBeenCalledTimes(1);
  });

  it('reopens with the union when the PC screen opens over a channel that was only for the TV', async () => {
    const { channel, signaling, connections, pc } = setup();
    await openForTv(channel, connections);

    pc.set(pcStatus());
    channel.start('pc');
    await vi.waitFor(() => expect(connections).toHaveLength(2));

    await vi.waitFor(() => expect(connections[0]!.closed).toBe(true), {
      timeout: BYE_FLUSH_MS * 10,
    });
    expect(signaling.offer.mock.calls[1]![1]).toEqual({ scopes: ['pc', 'tv'], tvId: 'tv-1' });
  });

  it('does not reopen in a loop when the API granted less than it was asked', async () => {
    const { channel, signaling, connections, pc } = setup();
    signaling.offer.mockImplementationOnce(() =>
      Promise.resolve({ sessionId: 's0', sdp: 'ANSWER', token: 'tok-0', scopes: ['pc' as const] }),
    );
    channel.start('pc');
    channel.start('tv');
    pc.set(pcStatus());
    channel.setTvTarget(tvTarget());
    await vi.waitFor(() => expect(connections[0]?.channels).toHaveLength(2));
    await finishOpening(channel, connections, 0, { k: 'ready', life: 600, caps: [], sc: ['pc'] });
    await flush();
    await flush();

    expect(connections).toHaveLength(1);
    expect(channel.scopes()).toEqual(['pc']);
    expect(channel.canUseTv()).toBe(false);
  });

  it('reopens when the screen moves to another TV, and the old channel never carries the new TV', async () => {
    const { channel, signaling, connections } = setup();
    await openForTv(channel, connections);
    expect(channel.canUseTv()).toBe(true);

    channel.setTvTarget(tvTarget({ tvId: 'tv-2' }));
    expect(channel.canUseTv()).toBe(false);
    await vi.waitFor(() => expect(connections).toHaveLength(2));

    expect(signaling.offer.mock.calls[1]![1]).toEqual({ scopes: ['tv'], tvId: 'tv-2' });
  });

  it('closes only when nobody wants the channel any more', async () => {
    const { channel, connections, pc } = setup();
    channel.start('pc');
    channel.start('tv');
    pc.set(pcStatus());
    channel.setTvTarget(tvTarget());
    await vi.waitFor(() => expect(connections[0]?.channels).toHaveLength(2));
    await finishOpening(channel, connections, 0, {
      k: 'ready',
      life: 600,
      caps: TV_MESSAGES,
      sc: ['pc', 'tv'],
    });

    channel.stop('tv');
    await flush();
    expect(channel.mode()).toBe('direct');

    channel.stop('pc');
    await flush();
    expect(channel.mode()).toBe('cloud');
    await vi.waitFor(() => expect(connections[0]!.closed).toBe(true), {
      timeout: BYE_FLUSH_MS * 10,
    });
  });
});
