import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { PcAvailability } from '../modules/pc-availability';
import { DirectChannel, DirectSignaling, PC_RTC_FACTORY } from './direct-channel';
import { CHECK_MS, PING_MS, STALL_MS } from './direct-channel-clock';
import { DIRECT_TV_HIDDEN_GRACE_MS } from './direct-channel-timing';

const ROUND_TRIP_MS = 20;

class FakeChannel extends EventTarget {
  readyState: 'connecting' | 'open' | 'closed' = 'connecting';
  answers = true;
  readonly sent: Record<string, unknown>[] = [];
  send(text: string): void {
    const message = JSON.parse(text) as Record<string, unknown>;
    this.sent.push(message);
    if (message['k'] !== 'ping' || !this.answers) return;
    setTimeout(() => this.receive({ k: 'pong', n: message['n'], c: true }), ROUND_TRIP_MS);
  }
  open(): void {
    this.readyState = 'open';
    this.dispatchEvent(new Event('open'));
  }
  close(): void {
    this.readyState = 'closed';
  }
  receive(message: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  }
}

class FakeConnection extends EventTarget {
  readonly iceGatheringState = 'complete';
  readonly connectionState = 'connected';
  localDescription: { sdp: string } | null = null;
  readonly pointer = new FakeChannel();
  readonly input = new FakeChannel();
  createDataChannel(label: string): FakeChannel {
    return label === 'pointer' ? this.pointer : this.input;
  }
  createOffer = async () => ({ type: 'offer', sdp: 'v=0' });
  setLocalDescription = async (description: { sdp: string }) => {
    this.localDescription = description;
  };
  setRemoteDescription = async () => undefined;
  close = () => undefined;
}

describe('the TV channel over a short trip away from the page', () => {
  let visibility: MockInstance<() => DocumentVisibilityState>;
  let connections: FakeConnection[];
  let channel: DirectChannel;

  async function accept(index: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(10);
    const { pointer, input } = connections[index]!;
    pointer.open();
    input.open();
    await vi.advanceTimersByTimeAsync(10);
    input.receive({ k: 'ready', life: 600, caps: ['tv.key.v3'] });
    await vi.advanceTimersByTimeAsync(ROUND_TRIP_MS * 2);
    expect(channel.canUseTv()).toBe(true);
  }

  function show(state: DocumentVisibilityState): void {
    visibility.mockReturnValue(state);
    document.dispatchEvent(new Event('visibilitychange'));
  }

  beforeEach(async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'],
    });
    visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    connections = [];
    let sessions = 0;
    TestBed.configureTestingModule({
      providers: [
        { provide: PcAvailability, useValue: { status: signal(null), refresh: vi.fn() } },
        {
          provide: DirectSignaling,
          useValue: {
            offer: async () => ({
              sessionId: `s${++sessions}`,
              sdp: 'ANSWER',
              token: 'test-token',
              scopes: ['tv'],
            }),
            close: async () => undefined,
          },
        },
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
    channel = TestBed.inject(DirectChannel);
    channel.setTvTarget({ tvId: 'tv-1', usable: true, live: true });
    channel.start('tv');
    await accept(0);
  });

  afterEach(() => {
    channel.stop('tv');
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps the channel, so the first key on return needs no new one', async () => {
    show('hidden');
    await vi.advanceTimersByTimeAsync(DIRECT_TV_HIDDEN_GRACE_MS - 10);
    show('visible');
    expect(channel.canUseTv()).toBe(true);
    await vi.advanceTimersByTimeAsync(DIRECT_TV_HIDDEN_GRACE_MS * 2);
    expect(channel.canUseTv()).toBe(true);
    expect(connections).toHaveLength(1);
  });

  it('closes the channel when the page stays hidden', async () => {
    show('hidden');
    await vi.advanceTimersByTimeAsync(DIRECT_TV_HIDDEN_GRACE_MS + 10);
    expect(channel.mode()).toBe('cloud');
    expect(connections[0]!.input.sent.at(-1)).toEqual({ k: 'bye', r: 'hidden' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(connections).toHaveLength(1);
  });

  it('closes the channel at once when the page goes away', () => {
    show('hidden');
    window.dispatchEvent(new Event('pagehide'));
    expect(channel.mode()).toBe('cloud');
  });

  it('opens another one at once after a longer stay with the page frozen', async () => {
    show('hidden');
    vi.setSystemTime(Date.now() + DIRECT_TV_HIDDEN_GRACE_MS + 10);
    show('visible');
    expect(channel.mode()).toBe('cloud');
    await accept(1);
  });

  it('serves the TV one round trip after a return from a frozen page', async () => {
    show('hidden');
    vi.setSystemTime(Date.now() + STALL_MS + 500);
    expect(channel.canUseTv()).toBe(false);
    show('visible');
    await vi.advanceTimersByTimeAsync(ROUND_TRIP_MS);
    expect(ROUND_TRIP_MS).toBeLessThan(PING_MS);
    expect(channel.canUseTv()).toBe(true);
  });

  it('gives up soon on a channel that died while the page was frozen', async () => {
    connections[0]!.pointer.answers = false;
    show('hidden');
    vi.setSystemTime(Date.now() + STALL_MS + 500);
    show('visible');
    await vi.advanceTimersByTimeAsync(CHECK_MS);
    expect(channel.mode()).toBe('cloud');
    await accept(1);
  });

  it('opens again on return when another phone took the channel meanwhile', async () => {
    show('hidden');
    connections[0]!.input.receive({ k: 'bye', r: 'replaced' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(connections).toHaveLength(1);
    show('visible');
    await accept(1);
  });
});
