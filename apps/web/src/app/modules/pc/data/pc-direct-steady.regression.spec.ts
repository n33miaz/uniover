import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DIRECT_HIDDEN_GRACE_MS } from '../../../core/direct/direct-channel';
import { PcReturn } from '../../../core/direct/pc-return';
import { PcAvailability, type PcStatus } from '../../../core/modules/pc-availability';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { status } from '../pc-test-kit';
import { PC_RTC_CAPABILITY, PC_RTC_FACTORY, PcDirect, PcDirectSignaling } from './pc-direct';

class FakeChannel extends EventTarget {
  readyState = 'connecting';
  bufferedAmount = 0;
  readonly sent: Record<string, unknown>[] = [];
  constructor(readonly label: string) {
    super();
  }
  send(text: string): void {
    const message = JSON.parse(text) as Record<string, unknown>;
    this.sent.push(message);
    if (message['k'] === 'ping')
      queueMicrotask(() => this.receive({ k: 'pong', n: message['n'], c: true }));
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
}

class FakeConnection extends EventTarget {
  readonly iceGatheringState = 'complete';
  connectionState = 'new';
  localDescription: RTCSessionDescriptionInit | null = null;
  readonly pointer = new FakeChannel('pointer');
  readonly input = new FakeChannel('input');
  readonly createDataChannel = (label: string) => (label === 'pointer' ? this.pointer : this.input);
  readonly createOffer = async () => ({ type: 'offer', sdp: 'OFFER' });
  readonly setLocalDescription = async (description: RTCSessionDescriptionInit) => {
    this.localDescription = description;
  };
  readonly setRemoteDescription = async () => undefined;
  readonly close = vi.fn();
}

describe('PC direct channel stays up while the remote is in use', () => {
  let direct: PcDirect;
  const lastRead = signal(1);
  let connections: FakeConnection[];
  let offer: ReturnType<typeof vi.fn>;
  let visibility: { mockReturnValue(value: DocumentVisibilityState): unknown };

  async function accept(connection: FakeConnection, life = 600): Promise<void> {
    connection.pointer.open();
    connection.input.open();
    await vi.advanceTimersByTimeAsync(10);
    connection.input.receive({ k: 'ready', life });
    await vi.advanceTimersByTimeAsync(10);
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
    lastRead.set(1);
    let sessions = 0;
    offer = vi.fn(async () => ({
      sessionId: `s${++sessions}`,
      sdp: 'ANSWER',
      token: 'test-token',
    }));
    TestBed.configureTestingModule({
      providers: [
        {
          provide: PcAvailability,
          useValue: {
            status: signal<PcStatus>(status({ capabilities: [PC_RTC_CAPABILITY] })),
            lastRead,
          },
        },
        {
          provide: PcDirectSignaling,
          useValue: {
            offer,
            close: vi.fn(async () => undefined),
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
    direct = TestBed.inject(PcDirect);
    direct.start();
    await vi.advanceTimersByTimeAsync(10);
    await accept(connections[0]!);
    expect(direct.mode()).toBe('direct');
  });

  afterEach(() => {
    direct.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('a short trip to the background keeps the same channel', async () => {
    show('hidden');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(direct.mode()).toBe('direct');
    show('visible');
    await vi.advanceTimersByTimeAsync(DIRECT_HIDDEN_GRACE_MS * 2);
    expect(direct.mode()).toBe('direct');
    expect(connections).toHaveLength(1);
  });

  it('a long stay in the background closes the channel', async () => {
    show('hidden');
    await vi.advanceTimersByTimeAsync(DIRECT_HIDDEN_GRACE_MS + 10);
    expect(direct.mode()).toBe('cloud');
    expect(connections[0]!.input.sent.at(-1)).toEqual({ k: 'bye', r: 'hidden' });
  });

  it('an app update waits while a PC tab is in use, and is free after a long hide or on leave', async () => {
    const work = TestBed.inject(UnsavedWork);
    expect(work.isInUse()).toBe(true);
    show('hidden');
    expect(work.isInUse()).toBe(true);
    await vi.advanceTimersByTimeAsync(DIRECT_HIDDEN_GRACE_MS + 10);
    expect(work.isInUse()).toBe(false);
    show('visible');
    expect(work.isInUse()).toBe(true);
    direct.stop();
    expect(work.isInUse()).toBe(false);
  });

  /** The first channel lives 600 s and renews 30 s before that. */
  async function untilRenewal(): Promise<FakeConnection> {
    await vi.advanceTimersByTimeAsync(571_500);
    expect(connections).toHaveLength(2);
    return connections[1]!;
  }

  it('the renewal opens the next channel before the one in use closes', async () => {
    const lost = vi.fn();
    direct.onLost(lost);
    const next = await untilRenewal();
    expect(direct.mode()).toBe('direct');
    expect(direct.pcSessionId()).toBe('s1');
    expect(connections[0]!.input.readyState).toBe('open');

    await accept(next);
    expect(direct.mode()).toBe('direct');
    expect(direct.pcSessionId()).toBe('s2');
    expect(connections[0]!.input.sent.at(-1)).toEqual({ k: 'bye', r: 'renew' });
    expect(connections[0]!.input.readyState).toBe('closed');
    expect(next.input.readyState).toBe('open');
    expect(lost).not.toHaveBeenCalled();
  });

  it('the PC ending the old channel during the renewal is not a drop', async () => {
    const lost = vi.fn();
    direct.onLost(lost);
    const next = await untilRenewal();
    connections[0]!.input.receive({ k: 'bye', r: 'replaced' });
    connections[0]!.input.close();
    await vi.advanceTimersByTimeAsync(100);
    expect(direct.mode()).toBe('direct');
    expect(direct.renewing()).toBe(true);
    expect(direct.canUse()).toBe(false);

    await accept(next);
    expect(direct.pcSessionId()).toBe('s2');
    expect(direct.renewing()).toBe(false);
    expect(direct.canUse()).toBe(true);
    expect(lost).not.toHaveBeenCalled();
  });

  it('a renewal that never opens ends as a drop, and the channel is tried again', async () => {
    const lost = vi.fn();
    direct.onLost(lost);
    await untilRenewal();
    connections[0]!.input.close();
    await vi.advanceTimersByTimeAsync(8_100);
    expect(direct.mode()).toBe('cloud');
    expect(direct.renewing()).toBe(false);
    expect(lost).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(connections).toHaveLength(3);
    await accept(connections[2]!);
    expect(direct.mode()).toBe('direct');
  });

  it('a renewal the API could not take keeps the channel in use and is tried again', async () => {
    offer.mockRejectedValueOnce(new Error('network'));
    await untilRenewal();
    expect(direct.mode()).toBe('direct');
    expect(direct.canUse()).toBe(true);
    await vi.advanceTimersByTimeAsync(7_000);
    expect(connections).toHaveLength(3);
    await accept(connections[2]!);
    expect(direct.pcSessionId()).toBe('s2');
  });

  it('something held on the PC closes the channel as soon as the page hides', async () => {
    direct.setBusyProbe(() => true);
    show('hidden');
    expect(direct.mode()).toBe('cloud');
  });

  it('a server that does not know this phone yet is no refusal: the channel in use stays', async () => {
    offer.mockRejectedValueOnce(
      new HttpErrorResponse({
        status: 403,
        error: { type: 'https://uniover.app/problems/pc-device-unknown' },
      }),
    );
    await untilRenewal();
    expect(direct.mode()).toBe('direct');
    expect(direct.canUse()).toBe(true);
  });

  it('a refused renewal still closes the channel at once', async () => {
    offer.mockRejectedValueOnce(
      new HttpErrorResponse({
        status: 403,
        error: { type: 'https://uniover.app/problems/pc-direct-forbidden' },
      }),
    );
    await untilRenewal();
    expect(direct.mode()).toBe('cloud');
  });

  it('after offers without an answer, the first state read opens the channel without the long wait', async () => {
    offer.mockRejectedValue(new HttpErrorResponse({ status: 503, error: '<html></html>' }));
    connections[0]!.input.close();
    await vi.advanceTimersByTimeAsync(25_000);
    const tried = connections.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(connections).toHaveLength(tried);
    offer.mockResolvedValue({ sessionId: 's9', sdp: 'ANSWER', token: 'test-token' });
    lastRead.set(2);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(10);
    expect(connections).toHaveLength(tried + 1);
    await accept(connections.at(-1)!);
    expect(direct.mode()).toBe('direct');
  });

  it('an access that was revoked stops the wait for the PC to come back', async () => {
    const giveUp = vi.spyOn(TestBed.inject(PcReturn), 'giveUp');
    connections[0]!.input.receive({ k: 'bye', r: 'revoked' });
    expect(direct.mode()).toBe('cloud');
    expect(giveUp).toHaveBeenCalled();
  });
});
