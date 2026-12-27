import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  DirectChannel,
  DirectSignaling,
  PC_RTC_FACTORY,
} from '../../../core/direct/direct-channel';
import { DirectScreenSign } from '../../../core/direct/direct-screen-sign';
import { AccountScope } from '../../../core/session/account-scope';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { ScreenPage } from '../pages/screen.page';
import { createFakePcStore } from '../pc-test-kit';
import { PcPrefs } from './pc-prefs';
import { PcStore } from './pc-store';
import { PcScreenAccess } from './screen-access';
import { ScreenExtension } from './screen-extension';

/** What the PC answers, in ms: the timing of the real screen process. */
const ANSWER_MS = 800;
const FIRST_LIST_MS = 450;
const FRAME_MS = 60;
const STEP_MS = 50;
/** Measured in a real drop: the page offers again after 0.35 s, and the negotiation takes 7.8 s. */
const AWAY_MS = 350 + 7_800;
/** How long the PC keeps the screen for the next channel. */
const KEEP_MS = 20_000;

class Channel extends EventTarget {
  binaryType = '';
  onSend: (message: Record<string, unknown>) => void = () => undefined;
  readonly close = vi.fn();
  send(text: string): void {
    this.onSend(JSON.parse(text) as Record<string, unknown>);
  }
  receive(data: unknown): void {
    const sent = data instanceof ArrayBuffer ? data : JSON.stringify(data);
    this.dispatchEvent(new MessageEvent('message', { data: sent }));
  }
}

class Connection extends EventTarget {
  readonly iceGatheringState = 'complete';
  connectionState: RTCPeerConnectionState = 'new';
  readonly channel = new Channel();
  readonly close = vi.fn();
  localDescription: RTCSessionDescriptionInit | null = null;
  createDataChannel = () => this.channel;
  createOffer = async () => ({ type: 'offer' as const, sdp: 'OFFER' });
  setLocalDescription = async (description: RTCSessionDescriptionInit) => {
    this.localDescription = description;
  };
  setRemoteDescription = async () => {
    this.channel.dispatchEvent(new Event('open'));
  };
}

function jpegFrame(sequence: number): ArrayBuffer {
  const jpeg = [0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 1, 0x68, 2, 0x80, 1, 1, 0x11, 0, 0xff, 0xd9];
  const bytes = new Uint8Array(16 + jpeg.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x554f5346);
  view.setUint8(4, 1);
  view.setUint16(6, 640);
  view.setUint16(8, 360);
  view.setUint16(10, sequence & 0xffff);
  view.setUint32(12, jpeg.length);
  bytes.set(jpeg, 16);
  return bytes.buffer;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The PC with its control channel and one screen process; `keeps` is an agent with the grace. */
class FakePc {
  readonly connections: Connection[] = [];
  readonly parent = signal<string | null>('control-1');
  /** Which PC the screens opened under each channel belong to. */
  readonly screensOf: (string | null)[] = [];
  running: { id: string; parent: string; channel: Channel } | null = null;
  offers = 0;
  readonly extended: string[] = [];
  private channels = 1;
  private agentId: string | null = 'pc-1';
  private frames = 0;
  private grace: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly keeps: boolean,
    private readonly sign: () => DirectScreenSign,
  ) {}

  /** The channel in `parent` serves, with the PC `agentId`. */
  serve(agentId = this.agentId): void {
    this.agentId = agentId;
    this.sign().serves(this.parent()!, agentId);
  }

  readonly factory = () => {
    const connection = new Connection();
    this.connections.push(connection);
    return connection as unknown as RTCPeerConnection;
  };

  readonly offer = async (_sdp: string, { parentSessionId }: { parentSessionId: string }) => {
    const { channel } = this.connections.at(-1)!;
    this.offers += 1;
    this.screensOf.push(this.agentId);
    const id = `screen-${this.offers}`;
    this.end();
    await wait(ANSWER_MS);
    const session = { id, parent: parentSessionId, channel };
    this.running = session;
    channel.onSend = (message) => void this.take(session, message);
    return { sessionId: id, sdp: 'ANSWER', token: 'TOKEN', scopes: ['screen'] };
  };

  readonly extend = async (sessionId: string, parentSessionId: string) => {
    await wait(80);
    if (this.running?.id !== sessionId || this.running.parent !== parentSessionId) {
      throw new HttpErrorResponse({ status: 410 });
    }
    this.extended.push(parentSessionId);
    return 90_000;
  };

  /** Both sides see the control channel end with no order. */
  drop(): void {
    const parent = this.parent()!;
    if (this.keeps) {
      this.sign().outlive(parent);
      this.grace = setTimeout(() => this.end(true), KEEP_MS);
    } else this.end(true);
    this.parent.set(null);
  }

  comeBack(agentId = this.agentId): void {
    clearTimeout(this.grace);
    const next = `control-${++this.channels}`;
    if (this.running) this.running.parent = next;
    this.sign().serves(next, agentId);
    this.agentId = agentId;
    this.parent.set(next);
  }

  /** The next channel takes the place of the one in use, which was still serving. */
  renewTo(agentId: string): void {
    this.sign().outlive(this.parent()!);
    this.comeBack(agentId);
  }

  end(told = false): void {
    const ended = this.running;
    this.running = null;
    if (told) ended?.channel.dispatchEvent(new Event('close'));
  }

  private async take(session: NonNullable<FakePc['running']>, message: Record<string, unknown>) {
    if (message['k'] === 'auth') {
      await wait(FIRST_LIST_MS);
      if (this.running !== session) return;
      session.channel.receive({
        k: 's.mon',
        monitors: [{ id: 7, width: 1920, height: 1080, primary: true }],
        layout: 1,
      });
    } else if (message['k'] === 's.get') {
      await wait(FRAME_MS);
      if (this.running === session) session.channel.receive(jpegFrame(++this.frames));
    }
  }
}

async function setup(keeps: boolean, firstPc: string | null = 'pc-1') {
  const pc = new FakePc(keeps, () => TestBed.inject(DirectScreenSign));
  const telemetry = { record: vi.fn() };
  const painted: number[] = [];
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ width: 640, height: 360, close: vi.fn() })),
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
    drawImage: () => painted.push(performance.now()),
  })) as never);
  const direct = {
    pcSessionId: pc.parent,
    pcOfferRefusal: signal(null),
    pcOpenFailure: signal(null),
    renewing: signal(false),
    retryNow: vi.fn(),
    command: vi.fn(async () => undefined),
    accepts: () => true,
    sendAbsolute: () => undefined,
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: ClientTelemetry, useValue: telemetry },
      { provide: PcPrefs, useValue: { keepAwake: signal(false) } },
      { provide: DirectChannel, useValue: direct },
      { provide: PcStore, useValue: createFakePcStore() },
      { provide: DirectSignaling, useValue: { offer: pc.offer, close: async () => undefined } },
      { provide: ScreenExtension, useValue: { extend: pc.extend } },
      { provide: PC_RTC_FACTORY, useValue: pc.factory },
      { provide: AccountScope, useValue: { id: signal('account') } },
      {
        provide: PcScreenAccess,
        useValue: {
          allowed: signal(true),
          accountCanView: signal(true),
          touch: signal(true),
          blocks: signal(false),
        },
      },
    ],
  });
  pc.serve(firstPc);
  const fixture = TestBed.createComponent(ScreenPage);
  fixture.componentRef.setInput('warm', true);
  const phases = new Set<string>();
  const run = async (ms: number) => {
    for (let spent = 0; spent < ms; spent += STEP_MS) {
      await vi.advanceTimersByTimeAsync(STEP_MS);
      fixture.detectChanges();
      phases.add(fixture.componentInstance['phase']());
    }
  };
  await run(3_000);
  expect(painted.length).toBeGreaterThan(0);
  painted.splice(0, painted.length - 1);
  phases.clear();
  const longestGap = () => {
    const times = [...painted, performance.now()];
    return Math.max(...times.slice(1).map((time, index) => time - times[index]));
  };
  const showsImage = () => fixture.componentInstance['hasFrame']();
  return { pc, run, longestGap, phases, telemetry, showsImage };
}

describe('the image of the PC when the direct channel drops', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('is never missing while the PC keeps it, through three drops in two minutes', async () => {
    const { pc, run, longestGap, phases, telemetry } = await setup(true);
    for (let drop = 0; drop < 3; drop++) {
      pc.drop();
      await run(AWAY_MS);
      pc.comeBack();
      await run(30_000);
    }

    expect(longestGap()).toBeLessThan(500);
    expect([...phases]).toEqual(['live']);
    expect(pc.offers).toBe(1);
    expect(new Set(pc.extended)).toEqual(new Set(['control-2', 'control-3', 'control-4']));
    expect(telemetry.record).not.toHaveBeenCalled();
  });

  it.each([
    ['dropped', 'pc-1', 'pc-2'],
    ['renewed', 'pc-1', 'pc-2'],
    ['dropped', null, 'pc-2'],
    ['dropped', 'pc-1', null],
    ['dropped', null, null],
  ] as const)(
    'ends at once when the next channel is of another PC (%s, from %s to %s)',
    async (how, from, to) => {
      const { pc, run, showsImage } = await setup(true, from);
      const [first] = pc.connections;
      if (how === 'renewed') pc.renewTo(to!);
      else {
        pc.drop();
        await run(AWAY_MS);
        expect(showsImage()).toBe(true);
        pc.comeBack(to);
      }
      await run(STEP_MS);

      expect(showsImage()).toBe(false);
      expect(first!.close).toHaveBeenCalledOnce();
      await run(3_000);
      expect(pc.extended).toEqual([]);
      expect(pc.screensOf).toEqual([from, to]);
      expect(pc.running?.parent).toBe('control-2');
      expect(showsImage()).toBe(true);
    },
  );

  it('with an older agent is missing until another session opens, as before', async () => {
    const { pc, run, longestGap } = await setup(false);
    pc.drop();
    await run(AWAY_MS);
    pc.comeBack();
    await run(10_000);

    expect(longestGap()).toBeGreaterThan(AWAY_MS + ANSWER_MS);
    expect(pc.offers).toBe(2);
  });

  it('that stops too takes the usual path, and another session opens when the channel is back', async () => {
    const { pc, run, phases, telemetry } = await setup(true);
    pc.drop();
    await run(KEEP_MS + 2_000);
    expect(telemetry.record).toHaveBeenCalledOnce();
    expect(phases.has('connecting')).toBe(true);
    pc.comeBack();
    await run(5_000);
    expect(pc.offers).toBe(2);
    expect(pc.running?.parent).toBe('control-2');
  });
});
