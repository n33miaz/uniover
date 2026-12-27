import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PcAvailability, type PcStatus } from '../modules/pc-availability';
import {
  AT_ONCE_RETRY_GAP_MS,
  DIRECT_BACKOFF_MS,
  DirectChannel,
  DirectSignaling,
  PC_RTC_CAPABILITY,
  PC_RTC_FACTORY,
  PING_MS,
  RENEW_MARGIN_MS,
  STALL_CONFIRMATIONS,
  STALL_MS,
  STALLED_FIRST_RETRY_MS,
} from './direct-channel';
import { CHECK_MS } from './direct-channel-clock';
import { DirectScreenSign } from './direct-screen-sign';

/** Um canal de dados de mentira: guarda o que se manda e responde ao sinal de vida enquanto a rede responde. */
class FakeChannel extends EventTarget {
  readyState: 'connecting' | 'open' | 'closed' = 'connecting';
  bufferedAmount = 0;
  respond = true;
  readonly sent: Record<string, unknown>[] = [];
  constructor(readonly label: string) {
    super();
  }
  send(text: string): void {
    const message = JSON.parse(text) as Record<string, unknown>;
    this.sent.push(message);
    if (this.label === 'pointer' && this.respond && message['k'] === 'ping') {
      queueMicrotask(() => this.receive({ k: 'pong', n: message['n'], c: true }));
    }
  }
  close(): void {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.dispatchEvent(new Event('close'));
  }
  open(): void {
    this.readyState = 'open';
    this.dispatchEvent(new Event('open'));
  }
  receive(message: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  }
  all(kind: string): Record<string, unknown>[] {
    return this.sent.filter((message) => message['k'] === kind);
  }
}

class FakeConnection extends EventTarget {
  iceGatheringState = 'complete';
  connectionState = 'new';
  iceConnectionState = 'completed';
  sctp = { state: 'connected' };
  localDescription: { type: string; sdp: string } | null = null;
  readonly channels: FakeChannel[] = [];
  createDataChannel(label: string) {
    const channel = new FakeChannel(label);
    this.channels.push(channel);
    return channel;
  }
  createOffer() {
    return Promise.resolve({ type: 'offer', sdp: 'v=0' });
  }
  setLocalDescription(description: { type: string; sdp: string }) {
    this.localDescription = description;
    return Promise.resolve();
  }
  setRemoteDescription() {
    return Promise.resolve();
  }
  close(): void {
    this.connectionState = 'closed';
  }
  channel(label: string): FakeChannel {
    return this.channels.find((c) => c.label === label)!;
  }
  become(state: 'connected' | 'disconnected' | 'failed' | 'closed'): void {
    this.connectionState = state;
    this.dispatchEvent(new Event('connectionstatechange'));
  }
}

const pcStatus: PcStatus = {
  available: true,
  online: true,
  apps: [],
  capabilities: [PC_RTC_CAPABILITY],
  volume: null,
};

const KEEP = 'pc.screen.keep.v1';
const REPORT = 'pc.direct.drop.v1';
const NEW_AGENT = [KEEP, REPORT];

let started: DirectChannel | null = null;

function setup(caps: readonly string[]) {
  const status = signal<PcStatus | null>(null);
  const connections: FakeConnection[] = [];
  let agentId = 'pc-1';
  const signaling = {
    offer: vi.fn(() =>
      Promise.resolve({
        sessionId: `s${connections.length}`,
        sdp: 'ANSWER',
        token: 'tok',
        scopes: ['pc'],
        agentId,
      }),
    ),
    close: vi.fn(() => Promise.resolve()),
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: PcAvailability, useValue: { status: status.asReadonly(), refresh: vi.fn() } },
      { provide: DirectSignaling, useValue: signaling },
      {
        provide: PC_RTC_FACTORY,
        useValue: () => {
          const connection = new FakeConnection();
          connections.push(connection);
          return connection as unknown as RTCPeerConnection;
        },
      },
    ],
  });
  const channel = TestBed.inject(DirectChannel);
  const sign = TestBed.inject(DirectScreenSign);
  started = channel;
  channel.start('pc');
  status.set(pcStatus);
  TestBed.tick();
  /** The connection offered last gets its two channels and the `ready` of the agent. */
  const answer = async (life = 600) => {
    await vi.advanceTimersByTimeAsync(10);
    const connection = connections.at(-1)!;
    connection.connectionState = 'connected';
    connection.channel('pointer').open();
    connection.channel('input').open();
    await vi.advanceTimersByTimeAsync(10);
    connection.channel('input').receive({ k: 'ready', life, caps });
    await vi.advanceTimersByTimeAsync(10);
    return connection;
  };
  const drops = (connection: FakeConnection) => connection.channel('input').all('drop');
  return {
    channel,
    sign,
    signaling,
    connections,
    answer,
    drops,
    movePc: (id: string) => (agentId = id),
  };
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'],
  });
});

afterEach(() => {
  started?.stop('pc');
  started = null;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('DirectChannel that drops under an image still arriving', () => {
  it('lets the image stay, does not order its end and opens another channel at once', async () => {
    const { channel, sign, signaling, connections, answer } = setup(NEW_AGENT);
    const first = await answer();
    sign.heard('s1');
    first.channel('input').close();

    expect(channel.pcSessionId()).toBeNull();
    expect(sign.outlives('s1')).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(connections).toHaveLength(2);
    expect(signaling.close).not.toHaveBeenCalled();
    await answer();
    expect(channel.pcSessionId()).toBe('s2');
  });

  it('does not open in a loop: the next drop soon after follows the usual wait', async () => {
    const { sign, connections, answer } = setup(NEW_AGENT);
    const first = await answer();
    sign.heard('s1');
    first.channel('input').close();
    const second = await answer();
    sign.heard('s2');
    second.channel('input').close();
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]! - 10);
    expect(connections).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(10);
    expect(connections).toHaveLength(3);

    const third = await answer();
    await vi.advanceTimersByTimeAsync(AT_ONCE_RETRY_GAP_MS);
    sign.heard('s3');
    third.channel('input').close();
    await vi.advanceTimersByTimeAsync(1);
    expect(connections).toHaveLength(4);
  });

  it.each([
    ['an older agent', [REPORT], true],
    ['no image', NEW_AGENT, false],
  ] as const)('with %s nothing changes', async (_, caps, image) => {
    const { sign, signaling, connections, answer } = setup(caps);
    const first = await answer();
    if (image) sign.heard('s1');
    first.channel('input').close();

    expect(sign.outlives('s1')).toBe(false);
    expect(signaling.close).toHaveBeenCalledExactlyOnceWith('s1', false);
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]! - 10);
    expect(connections).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10);
    expect(connections).toHaveLength(2);
  });

  it('has no image to keep once its viewer closed', async () => {
    const { sign, signaling, connections, answer } = setup(NEW_AGENT);
    const first = await answer();
    const viewer = {};
    sign.heard('s1', viewer);
    sign.forget(viewer);
    first.channel('input').close();

    expect(sign.outlives('s1')).toBe(false);
    expect(signaling.close).toHaveBeenCalledExactlyOnceWith('s1', false);
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]! - 10);
    expect(connections).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10);
    expect(connections).toHaveLength(2);
  });

  it('keeps the image of a viewer that opened before the last one closed', async () => {
    const { sign, connections, answer } = setup(NEW_AGENT);
    const first = await answer();
    const closed = {};
    sign.heard('s1', closed);
    sign.heard('s1', {});
    sign.forget(closed);
    first.channel('input').close();

    expect(sign.outlives('s1')).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(connections).toHaveLength(2);
  });

  it.each(['replaced', 'revoked', 'lifetime', 'rescoped', 'shutdown'])(
    'an end the PC calls `%s` is an order: the image does not stay',
    async (reason) => {
      const { sign, answer } = setup(NEW_AGENT);
      const first = await answer();
      sign.heard('s1');
      first.channel('input').receive({ k: 'bye', r: reason });
      expect(sign.outlives('s1')).toBe(false);
    },
  );

  it('closed by the page, the image does not stay and the server is told', async () => {
    const { channel, sign, signaling, answer } = setup(NEW_AGENT);
    await answer();
    sign.heard('s1');
    channel.stop('pc');
    expect(sign.outlives('s1')).toBe(false);
    expect(signaling.close).toHaveBeenCalledOnce();
  });

  it('renewed, the image goes on under the new channel', async () => {
    const { channel, sign, answer } = setup(NEW_AGENT);
    await answer(RENEW_MARGIN_MS / 1000 + 10);
    await vi.advanceTimersByTimeAsync(11 * PING_MS);
    sign.heard('s1');
    await answer();
    expect(channel.pcSessionId()).toBe('s2');
    expect(sign.outlives('s1')).toBe(true);
    expect(sign.samePc('s1', 's2')).toBe(true);
  });

  it.each(['drop', 'renewal'])(
    'after a %s, tells when the next channel is of another PC',
    async (how) => {
      const { channel, sign, answer, movePc } = setup(NEW_AGENT);
      const first = await answer(how === 'drop' ? 600 : RENEW_MARGIN_MS / 1000 + 10);
      movePc('pc-2');
      if (how === 'renewal') await vi.advanceTimersByTimeAsync(11 * PING_MS);
      sign.heard('s1');
      if (how === 'drop') first.channel('input').close();
      await answer();
      expect(channel.pcSessionId()).toBe('s2');
      expect(sign.samePc('s1', 's2')).toBe(false);
    },
  );

  it('does not know the PC of a channel that never served, nor of one that did not say', () => {
    const { sign } = setup(NEW_AGENT);
    sign.serves('a', 'pc-1');
    expect(sign.samePc('a', 'b')).toBeNull();
    sign.serves('b', null);
    expect(sign.samePc('a', 'b')).toBeNull();
  });
});

describe('DirectChannel telling the agent why the last channel ended', () => {
  it('sends once, on the next channel, what came first and the states of that moment', async () => {
    const { connections, answer, drops } = setup(NEW_AGENT);
    const first = await answer();
    await vi.advanceTimersByTimeAsync(2 * PING_MS + 300);
    first.sctp.state = 'closed';
    first.channel('pointer').close();
    first.channel('input').close();
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]!);
    const second = await answer();

    expect(drops(second)).toEqual([
      {
        k: 'drop',
        e: 'pointer-close',
        cs: 'connected',
        is: 'completed',
        ss: 'closed',
        rtt: expect.any(Number) as number,
        ms: expect.any(Number) as number,
        vis: true,
        on: true,
      },
    ]);
    expect(drops(second)[0]!['ms']).toBeGreaterThan(0);
    expect(drops(second)[0]!['ms']).toBeLessThanOrEqual(PING_MS);

    second.channel('pointer').respond = false;
    while (connections.length < 3) await vi.advanceTimersByTimeAsync(PING_MS);
    expect(drops(await answer())).toMatchObject([{ e: 'stalled' }]);
  });

  it('says that the browser was offline', async () => {
    const { answer, drops } = setup(NEW_AGENT);
    const first = await answer();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    first.become('failed');
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]!);
    expect(drops(await answer())).toMatchObject([
      { e: 'connection-failed', cs: 'failed', on: false },
    ]);
  });

  it('says nothing to an older agent, to another PC, nor of an end the page asked for', async () => {
    const older = setup([KEEP]);
    (await older.answer()).channel('input').close();
    await vi.advanceTimersByTimeAsync(STALLED_FIRST_RETRY_MS + DIRECT_BACKOFF_MS[0]!);
    expect(older.drops(await older.answer())).toEqual([]);
    older.channel.stop('pc');
    TestBed.resetTestingModule();

    const moved = setup(NEW_AGENT);
    (await moved.answer()).channel('input').close();
    moved.movePc('pc-2');
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]!);
    expect(moved.drops(await moved.answer())).toEqual([]);

    moved.channel.stop('pc');
    moved.channel.start('pc');
    expect(moved.drops(await moved.answer())).toEqual([]);
  });
});

describe('DirectChannel when the phone changes network', () => {
  const online = () => window.dispatchEvent(new Event('online'));

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'connection');
  });

  it('keeps the channel and the image when the PC answers in time', async () => {
    const { channel, sign, connections, answer } = setup(NEW_AGENT);
    const first = await answer();
    const pings = first.channel('pointer').all('ping').length;
    online();
    expect(first.channel('pointer').all('ping')).toHaveLength(pings + 1);
    await vi.advanceTimersByTimeAsync(CHECK_MS);
    sign.heard('s1');
    await vi.advanceTimersByTimeAsync(CHECK_MS);

    expect(channel.pcSessionId()).toBe('s1');
    expect(sign.lastHeard('s1')).toBeGreaterThan(0);
    expect(connections).toHaveLength(1);
  });

  it('ends a silent channel after CHECK_MS and opens another after the wait of a stalled one', async () => {
    const { channel, sign, connections, answer, drops } = setup(NEW_AGENT);
    const first = await answer();
    first.channel('pointer').respond = false;
    sign.heard('s1');
    await vi.advanceTimersByTimeAsync(1);
    online();
    await vi.advanceTimersByTimeAsync(CHECK_MS - 1);
    expect(channel.pcSessionId()).toBe('s1');
    await vi.advanceTimersByTimeAsync(1);
    expect(channel.pcSessionId()).toBeNull();
    // Nothing of the image came since the change: it is not kept.
    expect(sign.outlives('s1')).toBe(false);

    await vi.advanceTimersByTimeAsync(STALLED_FIRST_RETRY_MS - 1);
    expect(connections).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(connections).toHaveLength(2);
    expect(drops(await answer())).toMatchObject([{ e: 'stalled' }]);
  });

  it('is not put off by an image that still arrives, which stays', async () => {
    const { channel, sign, answer } = setup(NEW_AGENT);
    const first = await answer();
    first.channel('pointer').respond = false;
    online();
    await vi.advanceTimersByTimeAsync(CHECK_MS - 1);
    sign.heard('s1');
    await vi.advanceTimersByTimeAsync(1);

    expect(channel.pcSessionId()).toBeNull();
    expect(sign.outlives('s1')).toBe(true);
  });

  it('checks once for several events, `change` of the connection included', async () => {
    const connection = new EventTarget();
    Object.defineProperty(navigator, 'connection', { configurable: true, value: connection });
    const { channel, answer } = setup(NEW_AGENT);
    const first = await answer();
    const pointer = first.channel('pointer');
    pointer.respond = false;
    const pings = pointer.all('ping').length;
    connection.dispatchEvent(new Event('change'));
    online();
    expect(pointer.all('ping')).toHaveLength(pings + 1);
    await vi.advanceTimersByTimeAsync(CHECK_MS / 2);
    online();
    await vi.advanceTimersByTimeAsync(CHECK_MS / 2);
    expect(channel.pcSessionId()).toBeNull();
  });

  it('without an event keeps the times of before', async () => {
    const { channel, answer } = setup(NEW_AGENT);
    const first = await answer();
    first.channel('pointer').respond = false;
    await vi.advanceTimersByTimeAsync(STALL_MS);
    expect(channel.pcSessionId()).toBe('s1');
    await vi.advanceTimersByTimeAsync(STALL_CONFIRMATIONS * PING_MS);
    expect(channel.pcSessionId()).toBeNull();
  });

  it('stops listening when the channel closes', async () => {
    const connection = new EventTarget();
    Object.defineProperty(navigator, 'connection', { configurable: true, value: connection });
    const removed = [
      vi.spyOn(window, 'removeEventListener'),
      vi.spyOn(connection, 'removeEventListener'),
    ];
    const { channel, answer } = setup(NEW_AGENT);
    const first = await answer();
    channel.stop('pc');
    expect(removed[0]).toHaveBeenCalledWith('online', expect.any(Function));
    expect(removed[1]).toHaveBeenCalledWith('change', expect.any(Function));
    const pings = first.channel('pointer').all('ping').length;
    online();
    connection.dispatchEvent(new Event('change'));
    expect(first.channel('pointer').all('ping')).toHaveLength(pings);
  });
});
