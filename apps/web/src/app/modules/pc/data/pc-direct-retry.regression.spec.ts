import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DirectChannel,
  DirectSignaling,
  PC_RTC_CAPABILITY,
  PC_RTC_FACTORY,
  TV_RTC_CAPABILITY,
  type DirectTvTarget,
} from '../../../core/direct/direct-channel';
import { PcAvailability, type PcStatus } from '../../../core/modules/pc-availability';

class FakeChannel extends EventTarget {
  readyState: 'connecting' | 'open' = 'connecting';
  bufferedAmount = 0;
  readonly sent: Record<string, unknown>[] = [];

  send(text: string): void {
    const message = JSON.parse(text) as Record<string, unknown>;
    this.sent.push(message);
    if (message['k'] === 'ping') {
      queueMicrotask(() => this.receive({ k: 'pong', n: message['n'], c: true }));
    }
  }

  readonly close = vi.fn();

  open(): void {
    this.readyState = 'open';
    this.dispatchEvent(new Event('open'));
  }

  receive(message: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  }
}

class FakeConnection extends EventTarget {
  readonly iceGatheringState = 'complete';
  connectionState = 'new';
  localDescription: { sdp: string } | null = null;
  readonly channels: FakeChannel[] = [];

  createDataChannel(): FakeChannel {
    const channel = new FakeChannel();
    this.channels.push(channel);
    return channel;
  }

  createOffer() {
    return Promise.resolve({ type: 'offer', sdp: 'v=0\r\na=fingerprint:sha-256 AA' });
  }

  setLocalDescription(description: { sdp: string }) {
    this.localDescription = description;
    return Promise.resolve();
  }

  setRemoteDescription() {
    return Promise.resolve();
  }

  readonly close = vi.fn();
}

const target = (tvId: string): DirectTvTarget => ({ tvId, usable: true, live: true });

function setup() {
  const status: PcStatus = {
    available: true,
    online: true,
    apps: [],
    capabilities: [PC_RTC_CAPABILITY, TV_RTC_CAPABILITY],
    volume: null,
  };
  const connections: FakeConnection[] = [];
  const signaling = {
    offer: vi.fn(async () => ({
      sessionId: 'session',
      sdp: 'ANSWER',
      token: 'test-token',
      scopes: ['pc' as const],
    })),
    close: vi.fn(async () => undefined),
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: PcAvailability, useValue: { status: signal(status).asReadonly() } },
      { provide: DirectSignaling, useValue: signaling },
      {
        provide: PC_RTC_FACTORY,
        useValue: () => {
          const connection = new FakeConnection();
          connections.push(connection);
          return connection;
        },
      },
    ],
  });
  return { channel: TestBed.inject(DirectChannel), signaling, connections };
}

describe('direct channel retry regressions', () => {
  afterEach(() => vi.useRealTimers());

  it.each(['revoked', 'replaced'])(
    'PR #737: retryNow does not reopen a channel the PC closed as %s',
    async (reason) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      const { channel, signaling, connections } = setup();
      channel.start('pc');
      try {
        await vi.waitFor(() => expect(connections[0]?.channels).toHaveLength(2));
        const [pointer, input] = connections[0]!.channels;
        await vi.advanceTimersByTimeAsync(10);
        pointer!.open();
        input!.open();
        await vi.waitFor(() => expect(input!.sent.some((m) => m['k'] === 'auth')).toBe(true));
        input!.receive({ k: 'ready', life: 600, sc: ['pc'] });
        await vi.waitFor(() => expect(channel.mode()).toBe('direct'));

        input!.receive({ k: 'bye', r: reason });
        channel.retryNow();
        await vi.advanceTimersByTimeAsync(120_000);

        expect(signaling.offer).toHaveBeenCalledTimes(1);
      } finally {
        channel.stop('pc');
      }
    },
  );

  it('PR #737: changing the TV discards a retry asked while the offer was pending', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { channel, signaling } = setup();
    let fail!: (error: Error) => void;
    signaling.offer.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (fail = reject)),
    );
    channel.setTvTarget(target('tv-1'));
    channel.start('tv');
    channel.start('pc');
    try {
      await vi.advanceTimersByTimeAsync(10);
      await vi.waitFor(() => expect(signaling.offer).toHaveBeenCalledTimes(1));

      channel.retryNow();
      channel.setTvTarget(target('tv-2'));
      channel.setTvTarget(target('tv-1'));
      fail(new Error('offer failed'));
      await vi.advanceTimersByTimeAsync(100);

      expect(signaling.offer).toHaveBeenCalledTimes(1);
    } finally {
      channel.stop('pc');
      channel.stop('tv');
    }
  });
});
