import { afterEach, describe, expect, it, vi } from 'vitest';
import { DirectNotSent } from './direct-channel';
import { pcStatus, setup, finishOpening, openForTv } from './direct-channel-tv-helpers';

afterEach(() => {
  vi.useRealTimers();
});

describe('DirectChannel scopes protect the agent from messages it would refuse', () => {
  it('never sends the PC over a channel that only carries the TV (each message would be a violation)', async () => {
    const { channel, connections } = setup();
    const { input, pointer } = await openForTv(channel, connections);

    expect(channel.canUse()).toBe(false);
    await expect(channel.command('pc.key.v1', { key: 'A' })).rejects.toBeInstanceOf(DirectNotSent);
    expect(() => channel.sendPointer(5, 5, 0, 0)).toThrow(DirectNotSent);
    expect(input.last('cmd')).toBeUndefined();
    expect(pointer.sent.filter((message) => message['k'] === 'ptr')).toEqual([]);
  });

  it('never sends the TV over a channel that only carries the PC', async () => {
    const { channel, connections } = setup(pcStatus());
    channel.start('pc');
    await vi.waitFor(() => expect(connections[0]?.channels).toHaveLength(2));
    const { input } = await finishOpening(channel, connections, 0, {
      k: 'ready',
      life: 600,
      caps: [],
      sc: ['pc'],
    });

    await expect(channel.command('tv.key.v3', { key: 'UP' })).rejects.toBeInstanceOf(DirectNotSent);
    expect(input.last('cmd')).toBeUndefined();
    expect(channel.canUse()).toBe(true);
  });
});
