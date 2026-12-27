import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PcAvailability, type PcStatus } from '../modules/pc-availability';
import {
  DIRECT_BACKOFF_MS,
  DirectChannel,
  DirectNotSent,
  DirectSignaling,
  PC_RTC_CAPABILITY,
  PC_RTC_FACTORY,
  PING_MS,
  STALLED_FIRST_RETRY_MS,
  STALL_CONFIRMATIONS,
  STALL_LIMIT_MS as IMAGE_LIMIT_MS,
  STALL_MS,
  type DirectAbsoluteTarget,
  type DirectOwner,
  type DirectScope,
} from './direct-channel';
import { LinkCloser, type Link } from './direct-link';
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

/** O maior silêncio até o sinal de vida derrubar o canal: a primeira verificação acima do limite e as que a confirmam. */
const STALL_LIMIT_MS = STALL_MS + STALL_CONFIRMATIONS * PING_MS;

let started: DirectChannel | null = null;

/** Abre o canal com os escopos que a API concede; pede o PC, a TV ou os dois. */
async function open(wanted: readonly DirectOwner[], granted: readonly DirectScope[] = wanted) {
  const status = signal<PcStatus | null>(null);
  const connections: FakeConnection[] = [];
  const signaling = {
    offer: vi.fn(() =>
      Promise.resolve({
        sessionId: `s${connections.length}`,
        sdp: 'ANSWER',
        token: 'tok',
        scopes: [...granted],
      }),
    ),
    close: vi.fn(() => Promise.resolve()),
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: PcAvailability, useValue: { status: status.asReadonly() } },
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
  started = channel;
  const lost = vi.fn();
  channel.onLost(lost);
  for (const owner of wanted) channel.start(owner);
  // O PC e a TV ficam prontos juntos, com as telas já abertas: um canal só, com tudo o que elas querem.
  status.set(pcStatus);
  if (wanted.includes('tv')) channel.setTvTarget({ tvId: 'tv-1', usable: true, live: true });
  TestBed.tick();
  await vi.advanceTimersByTimeAsync(10);
  const connection = connections.at(-1)!;
  const pointer = connection.channel('pointer');
  const input = connection.channel('input');
  pointer.open();
  input.open();
  await vi.advanceTimersByTimeAsync(10);
  input.receive({ k: 'ready', life: 600, caps: ['tv.key.v3', 'tv.text.v1'] });
  await vi.advanceTimersByTimeAsync(10);
  expect(channel.mode()).toBe('direct');
  connection.become('connected');
  return { channel, signaling, connections, connection, pointer, input, lost };
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'],
  });
});

afterEach(() => {
  started?.stop('pc');
  started?.stop('tv');
  started = null;
  vi.useRealTimers();
});

describe('DirectChannel on a short network failure', () => {
  it('keeps the PC channel and its session when the connection comes back', async () => {
    const { channel, signaling, connections, connection, pointer, lost } = await open(['pc']);
    const session = channel.pcSessionId();
    expect(session).not.toBeNull();

    connection.become('disconnected');
    pointer.respond = false;
    expect(channel.pcSessionId()).toBe(session);
    await vi.advanceTimersByTimeAsync(3 * PING_MS);
    expect(channel.pcSessionId()).toBe(session);

    pointer.respond = true;
    connection.become('connected');
    await vi.advanceTimersByTimeAsync(STALL_LIMIT_MS + DIRECT_BACKOFF_MS[0]!);

    expect(channel.pcSessionId()).toBe(session);
    expect(lost).not.toHaveBeenCalled();
    expect(connections).toHaveLength(1);
    expect(signaling.offer).toHaveBeenCalledTimes(1);
    expect(signaling.close).not.toHaveBeenCalled();
  });

  it('ends the PC channel by the heartbeat when it does not come back, with the short retry', async () => {
    const { channel, connections, connection, pointer, input, lost } = await open(['pc']);
    connection.become('disconnected');
    pointer.respond = false;
    await vi.advanceTimersByTimeAsync(STALL_MS);
    expect(channel.pcSessionId()).not.toBeNull();

    // Para no instante da queda: a nova tentativa conta a partir dele.
    for (let waited = STALL_MS; lost.mock.calls.length === 0; waited += 10) {
      expect(waited).toBeLessThanOrEqual(STALL_LIMIT_MS);
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(channel.pcSessionId()).toBeNull();
    expect(input.all('bye')).toEqual([{ k: 'bye', r: 'stalled' }]);
    expect(connections).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(STALLED_FIRST_RETRY_MS - 20);
    expect(connections).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(20);
    expect(connections).toHaveLength(2);
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it.each(['failed', 'closed'] as const)(
    'still ends the PC channel at once on `%s`',
    async (state) => {
      const { channel, connection, lost } = await open(['pc']);
      connection.become('disconnected');
      connection.become(state);

      expect(channel.pcSessionId()).toBeNull();
      expect(lost).toHaveBeenCalledTimes(1);
    },
  );

  it.each<[string, DirectOwner[], DirectScope[]]>([
    ['only asked for the TV', ['tv'], ['tv']],
    ['was only granted the TV', ['pc', 'tv'], ['tv']],
  ])(
    'gives the TV back to the cloud at once when the channel %s',
    async (_name, wanted, granted) => {
      const { channel, connection, lost } = await open(wanted, granted);
      expect(channel.canUseTv()).toBe(true);
      connection.become('disconnected');

      expect(channel.canUseTv()).toBe(false);
      expect(channel.mode()).toBe('cloud');
      expect(lost).toHaveBeenCalledTimes(1);
    },
  );

  it('a command sent while disconnected leaves once and gets its answer when the network is back', async () => {
    const { channel, connection, input } = await open(['pc']);
    connection.become('disconnected');
    expect(channel.canUse()).toBe(true);
    const settled = vi.fn();
    const sending = channel.command('pc.key.v1', { key: 'A' });
    sending.then(settled, settled);
    await vi.advanceTimersByTimeAsync(2 * PING_MS);
    // Nem recusado nem devolvido: quem chama não tem por que mandar também pela nuvem.
    expect(settled).not.toHaveBeenCalled();

    connection.become('connected');
    input.receive({ k: 'ack', i: input.all('cmd')[0]!['i'], ok: true });
    await expect(sending).resolves.toBeUndefined();
    expect(input.all('cmd')).toHaveLength(1);
  });

  it('a command sent while disconnected ends uncertain, never as not sent, when the channel stalls', async () => {
    const { channel, connections, connection, pointer, input } = await open(['pc']);
    connection.become('disconnected');
    pointer.respond = false;
    const outcome = channel.command('pc.key.v1', { key: 'A' }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(STALL_LIMIT_MS + STALLED_FIRST_RETRY_MS + 10);

    // `DirectNotSent` é o que faz quem chama repetir pela nuvem; o 504 é resultado incerto e não se repete.
    const error = await outcome;
    expect(error).toBeInstanceOf(HttpErrorResponse);
    expect((error as HttpErrorResponse).status).toBe(504);
    expect(input.all('cmd')).toHaveLength(1);
    expect(connections).toHaveLength(2);
    expect(connections[1]!.channel('input').all('cmd')).toHaveLength(0);
  });
});

describe('DirectChannel while the image still arrives', () => {
  /** The image of the screen under `parent` brings bytes every second for `ms`, with no pong. */
  async function image(parent: string, ms: number) {
    const sign = TestBed.inject(DirectScreenSign);
    for (let waited = 0; waited < ms; waited += PING_MS) {
      sign.heard(parent);
      await vi.advanceTimersByTimeAsync(PING_MS);
    }
  }

  it('keeps a channel whose pongs are late, up to a limit of its own silence', async () => {
    const { channel, pointer, input, lost } = await open(['pc']);
    pointer.respond = false;
    const session = channel.pcSessionId()!;

    await image(session, IMAGE_LIMIT_MS - 2 * PING_MS);
    expect(channel.pcSessionId()).toBe(session);

    await image(session, STALL_LIMIT_MS);
    expect(lost).toHaveBeenCalledOnce();
    expect(input.all('bye')).toEqual([{ k: 'bye', r: 'stalled' }]);
  });

  it('takes any message of the agent as a sign of life', async () => {
    const { pointer, input, lost } = await open(['pc']);
    pointer.respond = false;
    for (let n = 0; n < 6; n++) {
      await vi.advanceTimersByTimeAsync(STALL_MS);
      input.receive({ k: 'ack', i: 'c0', ok: true });
    }
    expect(lost).not.toHaveBeenCalled();
  });

  it.each([
    ['the image of another channel', ['pc'], 'other'],
    ['a channel that carries the TV too', ['pc', 'tv'], 's1'],
  ] as const)('does not wait with %s', async (_, owners, parent) => {
    const { pointer, lost } = await open(owners);
    pointer.respond = false;
    await image(parent, STALL_LIMIT_MS + PING_MS);
    expect(lost).toHaveBeenCalledOnce();
  });
});

describe('LinkCloser with a bye on a slow path', () => {
  it('keeps the connection up longer than a slow round trip', () => {
    const close = vi.fn();
    const link = { input: { close }, pointer: { close }, connection: { close } };
    const closer = new LinkCloser();
    closer.close(link as unknown as Link, true);
    vi.advanceTimersByTime(600);
    expect(close).toHaveBeenCalledTimes(1);
    closer.flush();
    expect(close).toHaveBeenCalledTimes(3);
  });
});

describe('DirectChannel refusals and guards', () => {
  it('sendPointer throws DirectNotSent without the pc scope', async () => {
    const { channel } = await open(['tv']);
    expect(() => channel.sendPointer(1, 0, 0, 0)).toThrow(DirectNotSent);
  });

  it('sendPointer throws DirectNotSent after the channel is closed', async () => {
    const { channel } = await open(['pc']);
    channel.stop('pc');
    expect(() => channel.sendPointer(1, 0, 0, 0)).toThrow(DirectNotSent);
  });

  it('sendAbsolute throws DirectNotSent when the agent did not declare absolute touch', async () => {
    const { channel } = await open(['pc']);
    expect(() =>
      channel.sendAbsolute({ m: 0, u: 0, v: 0, w: 0, h: 0 } as DirectAbsoluteTarget),
    ).toThrow(DirectNotSent);
  });

  it('pc.tap carries the last absolute position', async () => {
    const { channel, input } = await open(['pc']);
    const settled = vi.fn();
    const p = channel.command('pc.tap.v1', { x: 100, y: 200 });
    p.then(settled, settled);
    const cmd = input.all('cmd')[0];
    expect(cmd['a']).toBe(0);
    expect(cmd['p']).toBeDefined();
    p.catch(() => undefined);
  });

  it('pcSessionId is null when the channel has no pc scope', async () => {
    const { channel } = await open(['tv']);
    expect(channel.pcSessionId()).toBeNull();
  });

  it('retryNow does nothing when there is no pc owner', async () => {
    const { channel, signaling, connections } = await open(['tv']);
    expect(signaling.offer).toHaveBeenCalledTimes(1);
    expect(connections).toHaveLength(1);
    channel.retryNow();
    await vi.advanceTimersByTimeAsync(100);
    expect(signaling.offer).toHaveBeenCalledTimes(1);
    expect(connections).toHaveLength(1);
  });
});
