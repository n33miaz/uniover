import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  DirectChannel,
  DirectSignaling,
  PC_RTC_FACTORY,
} from '../../../core/direct/direct-channel';
import { AccountScope } from '../../../core/session/account-scope';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { PcPrefs } from '../data/pc-prefs';
import { PcStore } from '../data/pc-store';
import { EXTEND_TRIES } from '../data/screen-connection-state';
import { PcScreenAccess } from '../data/screen-access';
import { ScreenExtension } from '../data/screen-extension';
import { createFakePcStore } from '../pc-test-kit';
import { ScreenPage } from './screen.page';

/** What the PC answers, in ms: measured with the real screen process, plus the wait for the icon to confirm the viewing. */
const ANSWER_MS = 800;
const FIRST_LIST_MS = 450;
const FRAME_MS = 60;
/** The PC ends a session this long after the last confirmation. */
const LIMIT_MS = 90_000;
const STEP_MS = 50;
const LAYOUT = 0x1234_abcd;

class Channel extends EventTarget {
  binaryType = '';
  onSend: (message: Record<string, unknown>) => void = () => undefined;
  readonly close = vi.fn();
  send(text: string): void {
    this.onSend(JSON.parse(text) as Record<string, unknown>);
  }
  receive(data: unknown): void {
    this.dispatchEvent(
      new MessageEvent('message', {
        data: data instanceof ArrayBuffer ? data : JSON.stringify(data),
      }),
    );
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

/** The PC and the server, with the timing of the real ones: one screen process, ended at the limit or by a new offer. */
class FakePc {
  readonly connections: Connection[] = [];
  /** The screen process that is running now. */
  running: { id: string; channel: Channel; live: boolean } | null = null;
  offers = 0;
  extensions = 0;
  /** How this PC and this server take the request for more time. */
  extension: 'new' | 'old-pc' | 'old-server' | 'restarting' = 'new';
  serverDown = false;
  allowed = true;
  private limit: ReturnType<typeof setTimeout> | undefined;
  private frames = 0;

  readonly factory = () => {
    const connection = new Connection();
    this.connections.push(connection);
    return connection as unknown as RTCPeerConnection;
  };

  private readonly checkServer = () => {
    if (this.serverDown) throw new HttpErrorResponse({ status: 0 });
    if (!this.allowed)
      throw new HttpErrorResponse({
        status: 403,
        error: { type: 'https://uniover.dev/problems/pc-direct-forbidden' },
      });
  };

  readonly offer = async () => {
    const { channel } = this.connections.at(-1)!;
    this.checkServer();
    this.offers += 1;
    const id = `screen-${this.offers}`;
    this.end();
    await wait(ANSWER_MS);
    const session = { id, channel, live: false };
    this.running = session;
    this.startLimit();
    channel.onSend = (message) => void this.take(session, message);
    return { sessionId: id, sdp: 'ANSWER', token: 'TOKEN', scopes: ['screen'] };
  };

  readonly extend = async (sessionId: string) => {
    this.extensions += 1;
    await wait(80);
    this.checkServer();
    if (this.extension === 'old-server') throw new HttpErrorResponse({ status: 404 });
    if (this.extension === 'old-pc') throw new HttpErrorResponse({ status: 409 });
    const known = this.extension !== 'restarting' && this.running?.id === sessionId;
    if (!known) throw new HttpErrorResponse({ status: 410 });
    this.startLimit();
    return LIMIT_MS;
  };

  /** The process ends: the channel goes quiet, and the phone only hears of it from the page's own clock. */
  end(): void {
    clearTimeout(this.limit);
    this.running = null;
  }

  private startLimit(): void {
    clearTimeout(this.limit);
    this.limit = setTimeout(() => this.end(), LIMIT_MS);
  }

  private async take(session: NonNullable<FakePc['running']>, message: Record<string, unknown>) {
    const alive = () => this.running === session;
    if (message['k'] === 'auth') {
      await wait(FIRST_LIST_MS);
      if (!alive()) return;
      session.live = true;
      session.channel.receive({
        k: 's.mon',
        monitors: [{ id: 7, width: 1920, height: 1080, primary: true }],
        layout: LAYOUT,
      });
    } else if (message['k'] === 's.get') {
      await wait(FRAME_MS);
      if (alive()) session.channel.receive(jpegFrame(++this.frames));
    }
  }
}

async function setup(pc = new FakePc()) {
  const allowed = signal(true);
  const parent = signal<string | null>('control');
  const taps: string[] = [];
  let lost = 0;
  let moves = 0;
  const reach = () => {
    if (pc.running?.live !== true) lost += 1;
  };
  const direct = {
    pcSessionId: parent,
    pcOfferRefusal: signal(null),
    pcOpenFailure: signal(null),
    renewing: signal(false),
    retryNow: vi.fn(),
    command: vi.fn(async (_type: string, body: Record<string, unknown>) => {
      taps.push(String(body['action']));
      reach();
    }),
    accepts: () => true,
    sendAbsolute: () => {
      moves += 1;
      reach();
    },
  };
  const telemetry = { record: vi.fn() };
  const painted: number[] = [];
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ width: 640, height: 360, close: vi.fn() })),
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
    drawImage: () => painted.push(performance.now()),
  })) as never);
  TestBed.configureTestingModule({
    providers: [
      { provide: ClientTelemetry, useValue: telemetry },
      { provide: PcPrefs, useValue: { keepAwake: signal(false) } },
      { provide: DirectChannel, useValue: direct },
      { provide: PcStore, useValue: createFakePcStore() },
      {
        provide: DirectSignaling,
        useValue: { offer: pc.offer, close: vi.fn(async () => undefined) },
      },
      { provide: ScreenExtension, useValue: { extend: pc.extend } },
      { provide: PC_RTC_FACTORY, useValue: pc.factory },
      { provide: AccountScope, useValue: { id: signal('account') } },
      {
        provide: PcScreenAccess,
        useValue: {
          allowed,
          accountCanView: signal(true),
          touch: signal(true),
          blocks: signal(false),
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(ScreenPage);
  fixture.componentRef.setInput('warm', true);
  const root: HTMLElement = fixture.nativeElement;
  /** Every text or state other than the live image that was on the page. */
  const seen = new Set<string>();
  const look = () => {
    fixture.detectChanges();
    const phase = fixture.componentInstance['phase']();
    if (phase !== 'live') seen.add(phase);
    for (const [name, selector] of [
      ['reconnecting', '.reconnecting'],
      ['notice', '.notice'],
      ['loading', '.loading'],
      ['button', 'button.ask'],
    ]) {
      if (root.querySelector(selector)) seen.add(name);
    }
  };
  /** Runs the clock, with `each` at every step (the finger). */
  const run = async (ms: number, each: () => void = () => undefined) => {
    for (let spent = 0; spent < ms; spent += STEP_MS) {
      each();
      await vi.advanceTimersByTimeAsync(STEP_MS);
      look();
    }
  };
  await run(3_000);
  expect(painted.length).toBeGreaterThan(0);
  seen.clear();
  const longestGap = () => {
    const times = [...painted, performance.now()];
    return Math.max(...times.slice(1).map((time, index) => time - times[index]));
  };

  const stage = root.querySelector<HTMLElement>('.stage')!;
  Object.defineProperty(stage, 'clientWidth', { value: 400, configurable: true });
  Object.defineProperty(stage, 'clientHeight', { value: 225, configurable: true });
  stage.getBoundingClientRect = () => ({ left: 0, top: 0 }) as DOMRect;
  stage.closest<HTMLElement>('.frame')!.setPointerCapture = () => undefined;
  const fire = (type: string, x: number, y: number) => {
    const event = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    stage.dispatchEvent(event);
  };
  /** Presses and holds, then returns the step that keeps the finger moving. */
  const drag = async () => {
    fire('pointerdown', 100, 100);
    fire('pointerup', 100, 100);
    await run(50);
    fire('pointerdown', 100, 100);
    await run(250);
    expect(taps).toContain('DOWN');
    painted.splice(0, painted.length - 1);
    let step = 0;
    return () => fire('pointermove', 100 + (++step % 2 ? 20 : 40), 120);
  };
  return {
    pc,
    fixture,
    root,
    allowed,
    telemetry,
    painted,
    seen,
    run,
    longestGap,
    fire,
    drag,
    taps,
    counts: () => ({ moves, lost }),
    phase: () => fixture.componentInstance['phase'](),
  };
}

describe('Tela do PC: a renovação da sessão', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('three renewals in a row with a finger on the image: no gap, no notice and no lost input', async () => {
    const page = await setup();
    const move = await page.drag();
    await page.run(3 * 75_000 + 10_000, move);

    expect(page.longestGap()).toBeLessThan(500);
    expect([...page.seen]).toEqual([]);
    expect(page.counts().moves).toBeGreaterThan(1_000);
    expect(page.counts().lost).toBe(0);
    expect(page.taps.filter((action) => action === 'UP')).toEqual([]);
    expect(page.pc.connections).toHaveLength(1);
    expect(page.pc.offers).toBe(1);
    expect(page.pc.extensions).toBeGreaterThanOrEqual(3);

    page.fire('pointerup', 120, 120);
    await page.run(100);
    expect(page.taps.at(-1)).toBe('UP');
    expect(page.counts().lost).toBe(0);
  });

  it.each(['old-pc', 'old-server'] as const)(
    'with the %s the session is renewed by an offer: the image stays until the new one, with no notice',
    async (extension) => {
      const page = await setup();
      page.pc.extension = extension;
      await page.run(3 * 80_000);

      expect(page.pc.offers).toBeGreaterThanOrEqual(3);
      // Each session asks a few times, and then waits for its offer.
      expect(page.pc.extensions).toBeLessThanOrEqual(EXTEND_TRIES * page.pc.offers);
      // What the new process takes to start is the time without a new frame.
      expect(page.longestGap()).toBeGreaterThan(ANSWER_MS);
      expect(page.longestGap()).toBeLessThan(2_000);
      expect(page.seen.has('reconnecting')).toBe(false);
      expect(page.seen.has('notice')).toBe(false);
      expect(page.seen.has('loading')).toBe(false);
      expect(page.telemetry.record).not.toHaveBeenCalled();
    },
  );

  it.each([10_000, 41_000, 44_000, 60_000])(
    'a drop of the server of 30 s that starts at %s ms shows nothing',
    async (start) => {
      const page = await setup();
      const move = await page.drag();
      await page.run(start - 3_300, move);
      page.pc.serverDown = true;
      await page.run(30_000, move);
      page.pc.serverDown = false;
      await page.run(120_000, move);

      expect(page.longestGap()).toBeLessThan(500);
      expect([...page.seen]).toEqual([]);
      expect(page.counts().lost).toBe(0);
      expect(page.pc.offers).toBe(1);
      expect(page.telemetry.record).not.toHaveBeenCalled();
    },
  );

  it('a server that restarted and does not know the session yet is asked again', async () => {
    const page = await setup();
    page.pc.serverDown = true;
    await page.run(50_000);
    page.pc.serverDown = false;
    page.pc.extension = 'restarting';
    await page.run(6_000);
    page.pc.extension = 'new';
    await page.run(120_000);

    expect(page.pc.offers).toBe(1);
    expect(page.longestGap()).toBeLessThan(500);
    expect([...page.seen]).toEqual([]);
  });

  it('a server that does not come back ends the screen at the limit, and the page reconnects when it can', async () => {
    const page = await setup();
    page.pc.serverDown = true;
    await page.run(84_000);
    expect(page.pc.running).not.toBeNull();
    expect([...page.seen]).toEqual([]);
    await page.run(6_000);
    expect(page.pc.running).toBeNull();
    expect(page.root.querySelector('.reconnecting')).not.toBeNull();

    page.pc.serverDown = false;
    await page.run(20_000);
    expect(page.phase()).toBe('live');
    expect(page.root.querySelector('.reconnecting')).toBeNull();
  });

  it('a refused extension ends the screen at once and says why', async () => {
    const page = await setup();
    page.pc.allowed = false;
    await page.run(43_000);
    expect(page.phase()).toBe('failed');
    expect(page.root.querySelector('.notice')).not.toBeNull();
    expect(page.pc.offers).toBe(1);
  });

  it('a short trip to the background over the renewal comes back to the same session', async () => {
    const page = await setup();
    await page.run(30_000);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await page.run(20_000);
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await page.run(60_000);

    expect(page.pc.offers).toBe(1);
    expect([...page.seen]).toEqual([]);
    expect(page.phase()).toBe('live');
  });

  /** Stops the clock with the request for more time on its way. */
  async function whileExtending() {
    const page = await setup();
    for (let n = 0; page.pc.extensions === 0; n++) {
      expect(n).toBeLessThan(1_000);
      await page.run(STEP_MS);
    }
    return page;
  }

  it('a permission revoked during the renewal ends the screen at once, and the late answer does not bring it back', async () => {
    const page = await whileExtending();
    page.allowed.set(false);
    page.fixture.detectChanges();
    expect(page.phase()).toBe('failed');
    page.pc.end();
    await page.run(100_000);
    expect(page.phase()).toBe('failed');
    expect(page.pc.offers).toBe(1);
  });

  it('a stop on the PC during the renewal ends the screen at once, with its own notice', async () => {
    const page = await whileExtending();
    page.pc.running!.channel.receive({ k: 's.state', state: 'stopped' });
    page.fixture.detectChanges();
    expect(page.phase()).toBe('stopped');
    page.pc.end();
    await page.run(100_000);
    expect(page.phase()).toBe('stopped');
    expect(page.pc.offers).toBe(1);
  });
});
