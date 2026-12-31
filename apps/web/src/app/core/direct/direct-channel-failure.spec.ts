import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PcAvailability, type PcStatus } from '../modules/pc-availability';
import { UnsavedWork } from '../pwa/unsaved-work';
import { SessionState } from '../session/session-state';
import { ClientTelemetry } from '../telemetry/client-telemetry';
import {
  DIRECT_BACKOFF_MS,
  DirectChannel,
  DirectSignaling,
  OPEN_TIMEOUT_MS,
  PC_DIRECT_ICE_SERVERS,
  PC_RTC_CAPABILITY,
  PC_RTC_FACTORY,
  directOpenCauseOf,
} from './direct-channel';
import { GATHER_SETTLE_MS } from './direct-signaling';

class FakeChannel extends EventTarget {
  readyState: 'connecting' | 'open' | 'closed' = 'connecting';
  bufferedAmount = 0;
  constructor(readonly label: string) {
    super();
  }
  readonly sent: Record<string, unknown>[] = [];
  send(text: string): void {
    // guarda o que sai, mas nada responde: o teste de abertura nunca chega ao `ready` sozinho
    this.sent.push(JSON.parse(text) as Record<string, unknown>);
  }
  close(): void {
    this.readyState = 'closed';
  }
  open(): void {
    this.readyState = 'open';
    this.dispatchEvent(new Event('open'));
  }
  receive(message: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  }
}

class FakeConnection extends EventTarget {
  readonly setConfiguration = vi.fn();
  iceGatheringState = 'complete';
  connectionState = 'new';
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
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
  setRemoteDescription(description: { type: string; sdp: string }) {
    this.remoteDescription = description;
    return Promise.resolve();
  }
  close(): void {
    this.connectionState = 'closed';
  }
  channel(label: string): FakeChannel {
    return this.channels.find((c) => c.label === label)!;
  }
}

/** Uma conexão que não consegue criar a oferta local (o navegador recusa, por exemplo sem mídia). */
class NoOfferConnection extends FakeConnection {
  override createOffer(): Promise<{ type: string; sdp: string }> {
    return Promise.reject(new Error('sem mídia'));
  }
}

const status: PcStatus = {
  available: true,
  online: true,
  apps: [],
  capabilities: [PC_RTC_CAPABILITY],
  volume: null,
};

const started: DirectChannel[] = [];

function setup(
  options: {
    factory?: () => FakeConnection;
    iceServers?: () => unknown;
    accountId?: ReturnType<typeof signal<string | null>>;
  } = {},
) {
  const record = vi.fn();
  const connections: FakeConnection[] = [];
  const signaling = {
    offer: vi.fn(() =>
      Promise.resolve({ sessionId: 's1', sdp: 'ANSWER', token: 'secret-token', scopes: ['pc'] }),
    ),
    close: vi.fn(() => Promise.resolve()),
  };
  TestBed.configureTestingModule({
    providers: [
      {
        provide: PcAvailability,
        useValue: { status: signal<PcStatus | null>(status).asReadonly() },
      },
      { provide: DirectSignaling, useValue: signaling },
      ...(options.iceServers
        ? [{ provide: PC_DIRECT_ICE_SERVERS, useValue: options.iceServers }]
        : []),
      { provide: ClientTelemetry, useValue: { record } },
      ...(options.accountId
        ? [
            {
              provide: SessionState,
              useValue: { accountId: options.accountId.asReadonly(), expiresAt: signal(null) },
            },
          ]
        : []),
      {
        provide: PC_RTC_FACTORY,
        useValue: () => {
          const connection = options.factory?.() ?? new FakeConnection();
          connections.push(connection);
          return connection as unknown as RTCPeerConnection;
        },
      },
    ],
  });
  const channel = TestBed.inject(DirectChannel);
  started.push(channel);
  return { channel, signaling, record, connections };
}

const problem = (status: number, type?: string) =>
  new HttpErrorResponse({
    status,
    error: type ? { type: `https://uniover.dev/problems/${type}` } : null,
  });

afterEach(() => {
  // Para antes de devolver os temporizadores: os do canal falso são limpos pelo mesmo relógio que os criou.
  for (const channel of started.splice(0)) channel.stop('pc');
  vi.useRealTimers();
});

describe('direct channel open failure cause', () => {
  it('opens with the empty ICE default', async () => {
    const { channel, connections, signaling } = setup();
    expect(TestBed.inject(PC_DIRECT_ICE_SERVERS)()).toEqual([]);
    channel.start('pc');
    await vi.waitFor(() => expect(signaling.offer).toHaveBeenCalled());
    expect(connections[0]!.setConfiguration).not.toHaveBeenCalled();
  });

  it('configures the peer with current ICE credentials before sending its offer', async () => {
    const servers = [
      { urls: ['stun:ice.example', 'stuns:ice.example:5349'] },
      {
        urls: ['turn:relay.example?transport=udp', 'turns:relay.example:443?transport=tcp'],
        username: crypto.randomUUID(),
        credential: crypto.randomUUID(),
      },
    ];
    const { channel, connections, signaling } = setup({ iceServers: () => servers });
    channel.start('pc');
    await vi.waitFor(() => expect(signaling.offer).toHaveBeenCalled());
    expect(connections[0]!.setConfiguration).toHaveBeenCalledExactlyOnceWith({
      iceServers: servers,
    });
    expect(JSON.stringify(signaling.offer.mock.calls)).not.toContain(servers[1]!.credential!);
  });

  it('holds the offer until the gathering completes with ICE servers', async () => {
    const connection = Object.assign(new FakeConnection(), {
      iceGatheringState: 'gathering',
      setLocalDescription() {
        connection.localDescription = {
          type: 'offer',
          sdp: 'v=0\r\na=candidate:1 1 udp 1 host.local 9 typ host',
        };
        return Promise.resolve();
      },
    });
    const { channel, signaling } = setup({
      factory: () => connection,
      iceServers: () => [{ urls: 'stun:ice.example' }],
    });
    vi.useFakeTimers();
    channel.start('pc');

    await vi.advanceTimersByTimeAsync(GATHER_SETTLE_MS * 3);
    expect(signaling.offer).not.toHaveBeenCalled();

    connection.iceGatheringState = 'complete';
    connection.dispatchEvent(new Event('icegatheringstatechange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(signaling.offer).toHaveBeenCalledOnce();
  });

  it.each([
    { urls: 'https://private.example' },
    { urls: 'turn::3478' },
    { urls: 'turn:relay.example:0' },
    { urls: 'turn:user@relay.example' },
    { urls: 'turns:relay.example/path' },
    { urls: [] },
    { urls: ['stun:valid.example', 17] },
    { urls: 'stun:999.1.2.3' },
    { urls: 'stun:[1::2::3]' },
    { urls: 'stun:private.example?transport=tcp' },
    { urls: 'turn:relay.example', credential: 42 },
    { urls: 'turn:relay.example', username: null },
  ])('rejects invalid ICE configuration before creating a peer (%#)', async (entry) => {
    const { channel, signaling, connections, record } = setup({
      iceServers: () => [{ urls: 'stun:valid.example' }, entry],
    });
    channel.start('pc');
    await vi.waitFor(() => expect(channel.pcOpenFailure()).toBe('setup'));
    expect(connections).toHaveLength(0);
    expect(signaling.offer).not.toHaveBeenCalled();
    expect(record.mock.calls).toEqual([
      [
        {
          kind: 'command-failure',
          module: 'pc',
          code: 'direct.setup',
          transport: 'direct',
        },
      ],
    ]);
  });

  it('maps each step and API answer to one closed cause', () => {
    expect(directOpenCauseOf(problem(403, 'pc-direct-forbidden'), 'offer')).toBe('forbidden');
    expect(directOpenCauseOf(problem(403, 'pc-device-denied'), 'offer')).toBe('device-denied');
    expect(directOpenCauseOf(problem(409, 'pc-direct-revoked'), 'offer')).toBe('access-lost');
    expect(directOpenCauseOf(problem(0), 'offer')).toBe('offer-network');
    expect(directOpenCauseOf(problem(401), 'offer')).toBe('offer-session');
    expect(directOpenCauseOf(problem(503), 'offer')).toBe('offer-unavailable');
    expect(directOpenCauseOf(new Error('formato'), 'offer')).toBe('offer-failed');
    expect(directOpenCauseOf(new Error('x'), 'setup')).toBe('setup');
    expect(directOpenCauseOf(new Error('x'), 'local-offer')).toBe('local-offer');
    expect(directOpenCauseOf(new Error('x'), 'remote-answer')).toBe('remote-answer');
    expect(directOpenCauseOf(new Error('x'), 'channels')).toBe('open-timeout');
    expect(directOpenCauseOf(new Error('x'), 'ready')).toBe('start-timeout');
    expect(directOpenCauseOf(new Error('x'), 'clock')).toBe('clock-timeout');
  });

  it('exposes the cause and records it once when the API refuses the offer', async () => {
    const { channel, signaling, record } = setup();
    signaling.offer.mockRejectedValueOnce(problem(403, 'pc-direct-forbidden'));
    channel.start('pc');

    await vi.waitFor(() => expect(channel.pcOpenFailure()).toBe('forbidden'));
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith({
      kind: 'command-failure',
      module: 'pc',
      code: 'direct.forbidden',
      transport: 'direct',
    });
  });

  it('records the network cause without any message, offer or token', async () => {
    const { channel, signaling, record } = setup();
    signaling.offer.mockRejectedValueOnce(problem(0));
    channel.start('pc');

    await vi.waitFor(() => expect(channel.pcOpenFailure()).toBe('offer-network'));
    const serialized = JSON.stringify(record.mock.calls);
    expect(serialized).not.toContain('secret-token');
    expect(serialized).not.toContain('v=0');
    expect(record.mock.calls[0]?.[0]).toMatchObject({ code: 'direct.offer-network' });
  });

  it('names the step when the channels never open', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { channel, record } = setup();
    channel.start('pc');
    await vi.advanceTimersByTimeAsync(OPEN_TIMEOUT_MS + 100);

    expect(channel.pcOpenFailure()).toBe('open-timeout');
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ code: 'direct.open-timeout' }));
  });

  it('names the local offer step when the browser cannot create the offer', async () => {
    const { channel, signaling, record } = setup({ factory: () => new NoOfferConnection() });
    channel.start('pc');

    await vi.waitFor(() => expect(channel.pcOpenFailure()).toBe('local-offer'));
    expect(signaling.offer).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ code: 'direct.local-offer' }));
  });

  it('reports access-lost when the agent revokes access while the channel is opening', async () => {
    const { channel, record, connections } = setup();
    channel.start('pc');
    await vi.waitFor(() => expect(connections[0]?.remoteDescription).toBeTruthy());
    const connection = connections[0]!;
    connection.channel('pointer').open();
    connection.channel('input').open();
    await vi.waitFor(() => expect(connection.channel('input').sent).toHaveLength(1));

    connection.channel('input').receive({ k: 'bye', r: 'revoked' });

    expect(channel.pcOpenFailure()).toBe('access-lost');
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ code: 'direct.access-lost' }));
  });

  it('names the dropped connection when it fails before the channels open', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { channel, record, connections } = setup();
    channel.start('pc');
    await vi.advanceTimersByTimeAsync(0);
    const connection = connections[0]!;
    expect(connection.remoteDescription).toBeTruthy();

    connection.connectionState = 'failed';
    connection.dispatchEvent(new Event('connectionstatechange'));

    expect(channel.pcOpenFailure()).toBe('connection-failed');
    // O prazo da abertura que caiu vence depois: a mesma falha não conta duas vezes.
    await vi.advanceTimersByTimeAsync(OPEN_TIMEOUT_MS + 100);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith({
      kind: 'command-failure',
      module: 'pc',
      code: 'direct.connection-failed',
      transport: 'direct',
    });
  });

  it('names the dropped connection when a channel closes before the agent is ready', async () => {
    const { channel, record, connections } = setup();
    channel.start('pc');
    await vi.waitFor(() => expect(connections[0]?.remoteDescription).toBeTruthy());
    const connection = connections[0]!;
    connection.channel('pointer').open();
    connection.channel('input').open();
    await vi.waitFor(() => expect(connection.channel('input').sent).toHaveLength(1));

    connection.channel('input').dispatchEvent(new Event('close'));

    expect(channel.pcOpenFailure()).toBe('connection-failed');
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'direct.connection-failed' }),
    );
  });

  it('keeps the last failure until a retry actually opens the channel', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { channel, signaling, connections } = setup();
    signaling.offer.mockRejectedValueOnce(problem(0));
    channel.start('pc');
    await vi.advanceTimersByTimeAsync(0);
    expect(channel.pcOpenFailure()).toBe('offer-network');

    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]!);
    const connection = connections[1]!;
    // A API aceitou a oferta, mas o canal ainda não abriu.
    expect(connection.remoteDescription).toBeTruthy();
    expect(channel.pcOpenFailure()).toBe('offer-network');

    connection.channel('pointer').open();
    connection.channel('input').open();
    await vi.advanceTimersByTimeAsync(0);
    connection.channel('input').receive({ k: 'ready', life: 0 });
    await vi.advanceTimersByTimeAsync(0);
    expect(channel.pcOpenFailure()).toBe('offer-network');
    connection.channel('pointer').receive({ k: 'pong', n: 1, c: true });
    await vi.advanceTimersByTimeAsync(0);

    expect(channel.mode()).toBe('direct');
    expect(channel.pcOpenFailure()).toBeNull();
  });

  it('forgets the failure of the previous account when the account changes', async () => {
    const accountId = signal<string | null>('account-a');
    const { channel, signaling } = setup({ accountId });
    signaling.offer.mockRejectedValueOnce(problem(0));
    channel.start('pc');
    await vi.waitFor(() => expect(channel.pcOpenFailure()).toBe('offer-network'));

    signaling.offer.mockImplementationOnce(() => new Promise(() => undefined));
    accountId.set('account-b');
    await vi.waitFor(() => expect(signaling.offer).toHaveBeenCalledTimes(2));

    expect(channel.pcOpenFailure()).toBeNull();
  });
});

describe('direct channel retry after a refused offer', () => {
  const fakeTimers = () =>
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });

  it('retries at once when the device is approved while the offer is negotiating', async () => {
    fakeTimers();
    const { channel, signaling } = setup();
    let refuse: (error: unknown) => void = () => undefined;
    signaling.offer.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          refuse = reject;
        }),
    );
    channel.start('pc');
    await vi.advanceTimersByTimeAsync(0);
    expect(signaling.offer).toHaveBeenCalledTimes(1);

    channel.retryNow();
    refuse(problem(403, 'pc-device-pending'));
    await vi.advanceTimersByTimeAsync(0);

    expect(signaling.offer).toHaveBeenCalledTimes(2);
  });

  /** Duas falhas de rede levam o recuo ao degrau de 60 s; a terceira oferta fica no ar até o teste decidir. */
  async function heldOfferAfterTwoFailures() {
    fakeTimers();
    const context = setup();
    let refuse: (error: unknown) => void = () => undefined;
    let accept: () => void = () => undefined;
    context.signaling.offer
      .mockRejectedValueOnce(problem(0))
      .mockRejectedValueOnce(problem(0))
      .mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            refuse = reject;
            accept = () =>
              resolve({ sessionId: 's3', sdp: 'ANSWER', token: 'tok-3', scopes: ['pc'] });
          }),
      );
    context.channel.start('pc');
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]!);
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[1]!);
    expect(context.signaling.offer).toHaveBeenCalledTimes(3);
    return { ...context, refuse: (error: unknown) => refuse(error), accept: () => accept() };
  }

  it('keeps the approval retry when the offer is refused after the backoff has grown', async () => {
    const { channel, signaling, refuse } = await heldOfferAfterTwoFailures();

    channel.retryNow();
    refuse(problem(403, 'pc-device-pending'));
    await vi.advanceTimersByTimeAsync(0);

    expect(signaling.offer).toHaveBeenCalledTimes(4);
  });

  it('keeps the approval retry when the connection drops while the offer is negotiating', async () => {
    const { channel, signaling, connections, refuse } = await heldOfferAfterTwoFailures();

    channel.retryNow();
    const connection = connections[2]!;
    connection.connectionState = 'failed';
    connection.dispatchEvent(new Event('connectionstatechange'));
    refuse(problem(0));
    await vi.advanceTimersByTimeAsync(0);

    expect(signaling.offer).toHaveBeenCalledTimes(4);
  });

  it('keeps the approval retry when the agent drops the opening channel for an ordinary reason', async () => {
    const { channel, signaling, connections, accept } = await heldOfferAfterTwoFailures();

    channel.retryNow();
    accept();
    await vi.advanceTimersByTimeAsync(0);
    const connection = connections[2]!;
    connection.channel('pointer').open();
    connection.channel('input').open();
    await vi.advanceTimersByTimeAsync(0);
    expect(connection.channel('input').sent).toHaveLength(1);
    connection.channel('input').receive({ k: 'bye', r: 'error' });
    // A abertura derrubada só termina quando o prazo do `ready` vence, bem antes dos 60 s do recuo.
    await vi.advanceTimersByTimeAsync(OPEN_TIMEOUT_MS);

    expect(signaling.offer).toHaveBeenCalledTimes(4);
  });

  it('stops repeating on its own after a forbidden refusal and retries only on retryNow', async () => {
    fakeTimers();
    const { channel, signaling } = setup();
    signaling.offer.mockRejectedValue(problem(403, 'pc-direct-forbidden'));
    channel.start('pc');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(signaling.offer).toHaveBeenCalledTimes(1);
    expect(channel.pcOfferRefusal()).toBe('forbidden');

    channel.retryNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(signaling.offer).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(signaling.offer).toHaveBeenCalledTimes(2);
  });
});

describe('direct channel and automatic reloads', () => {
  it('holds automatic reloads while the PC has something held, and lets go after', () => {
    const { channel } = setup();
    const unsaved = TestBed.inject(UnsavedWork);
    expect(unsaved.reasons()).not.toContain('live');
    let holding = true;
    channel.setBusyProbe(() => holding);
    expect(unsaved.reasons()).toContain('live');
    expect(unsaved.needsConfirmation()).toBe(false);
    holding = false;
    expect(unsaved.reasons()).not.toContain('live');
  });
});
