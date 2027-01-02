import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tvTarget, setup, finishOpening } from './direct-channel-tv-helpers';

afterEach(() => {
  vi.useRealTimers();
});

describe('DirectChannel destroyed with the application', () => {
  it('stops the heartbeat and closes an open channel nobody stopped', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { channel, connections } = setup();
    channel.setTvTarget(tvTarget());
    channel.start('tv');
    await vi.advanceTimersByTimeAsync(10);
    const { connection, pointer, input } = await finishOpening(channel, connections, 0);

    TestBed.resetTestingModule();

    expect(pointer.readyState).toBe('closed');
    expect(input.readyState).toBe('closed');
    expect(connection.closed).toBe(true);
    const sent = pointer.sent.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(pointer.sent).toHaveLength(sent);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(connections).toHaveLength(1);
  });

  it('closes at once what a stop left waiting for the goodbye to leave', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { channel, connections } = setup();
    channel.setTvTarget(tvTarget());
    channel.start('tv');
    await vi.advanceTimersByTimeAsync(10);
    const { connection, pointer } = await finishOpening(channel, connections, 0);

    channel.stop('tv');
    expect(pointer.readyState).toBe('open');
    TestBed.resetTestingModule();

    expect(pointer.readyState).toBe('closed');
    expect(connection.closed).toBe(true);
  });
});
