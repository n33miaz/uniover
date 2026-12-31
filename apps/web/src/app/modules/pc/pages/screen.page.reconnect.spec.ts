import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  DirectChannel,
  DirectSignaling,
  PC_RTC_FACTORY,
} from '../../../core/direct/direct-channel';
import { BrowserFileDownload } from '../../../core/download/browser-file-download';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { NativeShell } from '../../../core/native/native-shell';
import { AccountScope } from '../../../core/session/account-scope';
import { SessionState } from '../../../core/session/session-state';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { PcPrefs } from '../data/pc-prefs';
import { PcStore } from '../data/pc-store';
import { RECONNECT_LIMIT_MS, RENEW_MS, START_TIMEOUT_MS } from '../data/screen-connection-state';
import { PcScreenAccess } from '../data/screen-access';
import { ScreenExtension } from '../data/screen-extension';
import { createFakePcStore } from '../pc-test-kit';
import { ScreenPage } from './screen.page';

/** Past the time the page used to stop trying at. */
const LONG_MS = 10 * 60_000;

const OLD_SERVER = new HttpErrorResponse({ status: 404 });

class FakeChannel extends EventTarget {
  readonly send = vi.fn<(message: string) => void>();
  readonly close = vi.fn();
  binaryType = '';

  receive(data: string | ArrayBuffer): void {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }
}

class FakeConnection extends EventTarget {
  readonly iceGatheringState = 'complete';
  connectionState: RTCPeerConnectionState = 'new';
  readonly close = vi.fn();
  readonly channel = new FakeChannel();
  readonly createDataChannel = vi.fn(() => this.channel);
  localDescription: RTCSessionDescriptionInit | null = null;

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'offer', sdp: 'OFERTA' };
  }

  async setLocalDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.localDescription = description;
  }

  async setRemoteDescription(): Promise<void> {
    this.channel.dispatchEvent(new Event('open'));
  }
}

/** A impressão do arranjo que o PC anuncia no `s.mon` e o toque devolve (`l`). */
const LAYOUT = 0x1234_abcd;
/** O que o PC manda assim que a sessão autoriza: o tamanho do monitor. */
const MONITOR = {
  k: 's.mon',
  monitors: [{ id: 7, width: 1920, height: 1080, primary: true }],
  layout: LAYOUT,
};

/** Um quadro com cabeçalho `UOSF` e SOF de 640 × 360 para o decodificador simulado. */
function jpegFrame(
  sequence: number,
  {
    width = 640,
    height = 360,
    jpegWidth = width,
  }: {
    width?: number;
    height?: number;
    jpegWidth?: number;
  } = {},
): ArrayBuffer {
  const jpeg = [
    0xff,
    0xd8,
    0xff,
    0xc0,
    0,
    11,
    8,
    height >> 8,
    height & 0xff,
    jpegWidth >> 8,
    jpegWidth & 0xff,
    1,
    1,
    0x11,
    0,
    0xff,
    0xd9,
  ];
  const bytes = new Uint8Array(16 + jpeg.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x554f5346);
  view.setUint8(4, 1);
  view.setUint16(6, width);
  view.setUint16(8, height);
  view.setUint16(10, sequence);
  view.setUint32(12, jpeg.length);
  bytes.set(jpeg, 16);
  return bytes.buffer;
}

async function flush(times = 12): Promise<void> {
  for (let n = 0; n < times; n++) await Promise.resolve();
}

/** A conta de um convidado, para exercitar a regra real de acesso em vez do dublê. */
interface GuestAccess {
  readonly permissions: readonly string[];
}

function setup({
  authorized = true,
  screenAvailable = true,
  guest,
  connected = true,
  native = false,
  blocks = false,
}: {
  authorized?: boolean;
  screenAvailable?: boolean;
  guest?: GuestAccess;
  connected?: boolean;
  native?: boolean;
  blocks?: boolean;
} = {}) {
  const allowed = signal(authorized && screenAvailable);
  const accountCanView = signal(authorized);
  const accountId = signal<string | null>('conta-1');
  const touchOn = signal(false);
  const keepAwake = signal(true);
  const download = { save: vi.fn<(blob: Blob, filename: string) => void>() };
  const parent = signal<string | null>(connected ? 'sessao-pc' : null);
  const direct = {
    pcSessionId: parent,
    pcOfferRefusal: signal<ReturnType<DirectChannel['pcOfferRefusal']>>(null),
    pcOpenFailure: signal<ReturnType<DirectChannel['pcOpenFailure']>>(null),
    renewing: signal(false),
    retryNow: vi.fn(),
    command: vi.fn<(type: string, body: Record<string, unknown>) => Promise<void>>(
      async () => undefined,
    ),
    accepts: vi.fn(() => true),
    sendAbsolute: vi.fn(),
  };
  // O dublê completo: o teclado ao vivo da página usa a mesma fila de entrada do Mouse.
  const store = createFakePcStore();
  const peer = new FakeConnection();
  const createPeer = vi.fn(() => peer);
  const signaling = {
    offer: vi.fn(async () => ({
      sessionId: 'sessao-tela',
      sdp: 'RESPOSTA',
      token: 'autorizacao-tela',
      scopes: ['screen'],
    })),
    close: vi.fn(async () => undefined),
  };
  const telemetry = { record: vi.fn<ClientTelemetry['record']>() };
  TestBed.configureTestingModule({
    providers: [
      { provide: ClientTelemetry, useValue: telemetry },
      { provide: PcPrefs, useValue: { keepAwake } },
      { provide: BrowserFileDownload, useValue: download },
      { provide: NativeShell, useValue: { isNativeShell: native } },
      { provide: DirectChannel, useValue: direct },
      { provide: PcStore, useValue: store },
      { provide: DirectSignaling, useValue: signaling },
      // A server from before the extension: the session is renewed with a new offer.
      { provide: ScreenExtension, useValue: { extend: async () => Promise.reject(OLD_SERVER) } },
      { provide: PC_RTC_FACTORY, useValue: createPeer },
      { provide: AccountScope, useValue: { id: accountId } },
      guest
        ? [
            {
              provide: PcAvailability,
              useValue: {
                capabilities: () => ['pc.screen.v1', 'pc.abs.v1'],
                status: () => null,
                inUse: () => null,
              },
            },
            {
              provide: SessionState,
              useValue: {
                isAuthenticated: () => true,
                accountId: () => 'conta-1',
                role: () => 'guest',
                user: signal({ role: 'guest', permissions: [...guest.permissions] }),
              },
            },
          ]
        : {
            provide: PcScreenAccess,
            useValue: { allowed, accountCanView, touch: touchOn, blocks: () => blocks },
          },
    ].flat(),
  });
  const fixture = TestBed.createComponent(ScreenPage);
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;
  /** The screen area itself, while it has no image. */
  const action = () => root.querySelector<HTMLButtonElement>('button.ask')!;
  const icon = () => root.querySelector('button.ask svg');
  /** What the screen reader hears about the image. */
  const status = () => root.querySelector('.ui-visually-hidden[role="status"]')!.textContent.trim();
  /** As the latency probe or another PC does. */
  const stop = () => {
    fixture.componentInstance['stop']();
    fixture.detectChanges();
  };
  const requests = (connection = peer) =>
    connection.channel.send.mock.calls
      .map(([text]) => JSON.parse(text) as Record<string, unknown>)
      .filter((message) => message['k'] === 's.get');
  async function open(announcement = MONITOR) {
    action().click();
    await flush();
    peer.channel.receive(JSON.stringify(announcement));
    fixture.detectChanges();
  }
  return {
    fixture,
    root,
    peer,
    createPeer,
    signaling,
    allowed,
    accountId,
    parent,
    action,
    icon,
    status,
    stop,
    requests,
    open,
    direct,
    store,
    touchOn,
    keepAwake,
    telemetry,
    download,
  };
}

describe('Tela do PC (página)', () => {
  let drawImage: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 640, height: 360, close: vi.fn() })),
    );
    drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
      drawImage,
    })) as never);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'wakeLock');
  });

  describe('keeps the picture and reconnects by itself', () => {
    /** Warm (as the module shell hosts it), opened and showing the first frame. */
    async function warmLive(options: Parameters<typeof setup>[0] = {}) {
      const harness = setup(options);
      harness.fixture.componentRef.setInput('warm', true);
      harness.fixture.detectChanges();
      await flush();
      harness.peer.channel.receive(JSON.stringify(MONITOR));
      harness.peer.channel.receive(jpegFrame(1));
      await flush();
      harness.fixture.detectChanges();
      const canvas = () => harness.root.querySelector('canvas')!;
      const badge = () => harness.root.querySelector('.reconnecting');
      return { ...harness, canvas, badge };
    }

    it('the 75 s renewal keeps the last frame on screen, with no loading light, and the new session paints over it', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(next);
      expect(harness.canvas().width).toBe(640);

      // The PC answers every request up to the renewal at 75 s.
      for (let second = 2; second < 77; second++) {
        vi.advanceTimersByTime(1_000);
        harness.peer.channel.receive(jpegFrame(second));
        await flush();
      }
      await flush(60);
      harness.fixture.detectChanges();
      expect(harness.signaling.offer).toHaveBeenCalledTimes(2);
      expect(harness.canvas().width).toBe(640);
      expect(harness.root.querySelector<HTMLElement>('.stage')!.hidden).toBe(false);
      expect(harness.root.querySelector('.loading')).toBeNull();
      expect(harness.badge()).toBeNull();

      next.channel.receive(JSON.stringify(MONITOR));
      harness.fixture.detectChanges();
      expect(harness.requests(next)).toHaveLength(1);
    });

    /** The PC answers every request until the renewal is due. */
    async function untilRenewal(harness: Awaited<ReturnType<typeof warmLive>>) {
      for (let second = 2; second < 77; second++) {
        vi.advanceTimersByTime(1_000);
        harness.peer.channel.receive(jpegFrame(second));
        await flush();
      }
      await flush(60);
      harness.fixture.detectChanges();
    }

    it('the renewal closes the old session only after the new one painted', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(next);
      await untilRenewal(harness);
      expect(harness.signaling.offer).toHaveBeenCalledTimes(2);
      expect(harness.peer.close).not.toHaveBeenCalled();

      next.channel.receive(JSON.stringify(MONITOR));
      await flush();
      expect(harness.peer.close).not.toHaveBeenCalled();
      next.channel.receive(jpegFrame(1));
      await flush();
      harness.fixture.detectChanges();
      expect(harness.peer.close).toHaveBeenCalledOnce();
      expect(next.close).not.toHaveBeenCalled();
      expect(harness.badge()).toBeNull();
    });

    it('the PC closing the old session during a renewal is not a drop', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(next);
      await untilRenewal(harness);
      harness.peer.channel.dispatchEvent(new Event('close'));
      harness.fixture.detectChanges();
      expect(harness.badge()).toBeNull();
      expect(harness.root.querySelector('.notice')).toBeNull();
      expect(harness.telemetry.record).not.toHaveBeenCalled();

      next.channel.receive(JSON.stringify(MONITOR));
      next.channel.receive(jpegFrame(1));
      await flush();
      vi.advanceTimersByTime(5_000);
      harness.fixture.detectChanges();
      expect(harness.badge()).toBeNull();
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
    });

    it('the screen follows a renewed channel with the image kept, no notice and no failure', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(next);
      harness.direct.renewing.set(true);
      harness.peer.channel.dispatchEvent(new Event('close'));
      harness.fixture.detectChanges();
      expect(harness.badge()).toBeNull();

      harness.parent.set('sessao-pc-2');
      harness.direct.renewing.set(false);
      harness.fixture.detectChanges();
      await flush(60);
      expect(harness.signaling.offer).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ parentSessionId: 'sessao-pc-2' }),
      );
      next.channel.receive(JSON.stringify(MONITOR));
      next.channel.receive(jpegFrame(1));
      await flush();
      harness.fixture.detectChanges();
      expect(harness.badge()).toBeNull();
      expect(harness.root.querySelector('.notice')).toBeNull();
      expect(harness.telemetry.record).not.toHaveBeenCalled();
      expect(harness.peer.close).toHaveBeenCalledOnce();
    });

    it('a renewed screen that never answers becomes a reconnect, not a frozen image', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(next);
      harness.parent.set('sessao-pc-2');
      harness.fixture.detectChanges();
      await flush(60);
      vi.advanceTimersByTime(8_100);
      harness.fixture.detectChanges();
      expect(harness.badge()).not.toBeNull();
    });

    it('a tap refused while the session is replaced goes once more in the new one', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(next);
      await untilRenewal(harness);
      harness.peer.channel.dispatchEvent(new Event('close'));
      harness.direct.command.mockRejectedValueOnce(new HttpErrorResponse({ status: 400 }));
      const input = harness.fixture.componentInstance['screenInput'];
      vi.spyOn(input as unknown as { targetAt: () => unknown }, 'targetAt').mockReturnValue({
        m: 1,
      });
      input['tapAt']('LEFT', 'CLICK', { x: 1, y: 1 });
      await flush();
      expect(harness.direct.command).toHaveBeenCalledOnce();

      next.channel.receive(JSON.stringify(MONITOR));
      next.channel.receive(jpegFrame(1));
      await flush();
      vi.advanceTimersByTime(60);
      await flush();
      expect(harness.direct.command).toHaveBeenCalledTimes(2);
      harness.fixture.detectChanges();
      expect(harness.root.querySelector('.notice')).toBeNull();
    });

    it('a tap refused with no replacement on its way is not sent again', async () => {
      const harness = await warmLive();
      harness.direct.command.mockRejectedValueOnce(new HttpErrorResponse({ status: 400 }));
      const input = harness.fixture.componentInstance['screenInput'];
      vi.spyOn(input as unknown as { targetAt: () => unknown }, 'targetAt').mockReturnValue({
        m: 1,
      });
      input['tapAt']('LEFT', 'CLICK', { x: 1, y: 1 });
      await flush();
      expect(harness.direct.command).toHaveBeenCalledOnce();
      expect(harness.fixture.componentInstance['touchNotice']()).toContain('não chegou');
    });

    it('the last image gives way to the icon when the channel stays away, and the screen opens at once when it is back', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(next);
      harness.parent.set(null);
      harness.fixture.detectChanges();
      expect(harness.badge()).not.toBeNull();
      vi.advanceTimersByTime(60_000);
      await flush(60);
      harness.fixture.detectChanges();
      expect(harness.badge()).toBeNull();
      expect(harness.root.querySelector('.note')).toBeNull();
      expect(harness.icon()).not.toBeNull();

      harness.parent.set('sessao-pc-2');
      harness.fixture.detectChanges();
      await flush(60);
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
    });

    it('warm, a dropped session reconnects by itself, keeps the frame with a small reconnecting status and no failure notice', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(next);

      harness.peer.channel.dispatchEvent(new Event('close'));
      harness.fixture.detectChanges();
      expect(harness.canvas().width).toBe(640);
      expect(harness.badge()?.textContent).toContain('Reconectando');
      expect(harness.root.querySelector('.notice')).toBeNull();
      expect(harness.root.querySelector('.loading')).toBeNull();
      expect(harness.fixture.componentInstance.canReconnect()).toBe(false);
      // Each drop is still counted.
      expect(harness.telemetry.record).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'screen.channel-closed' }),
      );

      vi.advanceTimersByTime(1_000);
      await flush(60);
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
      next.channel.receive(JSON.stringify(MONITOR));
      next.channel.receive(jpegFrame(2));
      await flush();
      harness.fixture.detectChanges();
      expect(harness.badge()).toBeNull();
      expect(harness.root.querySelector('.notice')).toBeNull();
    });

    it('warm, the frame timeout and a failed connection also reconnect by themselves', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const second = new FakeConnection();
      const third = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(second).mockReturnValueOnce(third);

      // The PC stops answering: after the 10 s frame wait the session is replaced.
      vi.advanceTimersByTime(10_500);
      vi.advanceTimersByTime(1_000);
      await flush(60);
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
      second.channel.receive(JSON.stringify(MONITOR));
      second.channel.receive(jpegFrame(2));
      await flush();

      second.connectionState = 'failed';
      second.dispatchEvent(new Event('connectionstatechange'));
      vi.advanceTimersByTime(1_000);
      await flush(60);
      expect(harness.createPeer).toHaveBeenCalledTimes(3);
    });

    it('warm, never gives up: past the time of the last image it goes on trying every 20 s', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = await warmLive();
      harness.signaling.offer.mockRejectedValue(new HttpErrorResponse({ status: 503 }));

      harness.peer.channel.dispatchEvent(new Event('close'));
      const pass = async (ms: number) => {
        for (let spent = 0; spent < ms; spent += 500) {
          vi.advanceTimersByTime(500);
          harness.fixture.detectChanges();
          await flush(60);
        }
        harness.fixture.detectChanges();
      };
      await pass(RECONNECT_LIMIT_MS + 20_000);
      expect(harness.badge()).toBeNull();
      expect(harness.icon()).not.toBeNull();
      const offers = harness.signaling.offer.mock.calls.length;
      await pass(LONG_MS);
      expect(harness.signaling.offer.mock.calls.length - offers).toBeGreaterThanOrEqual(
        LONG_MS / 20_000 - 1,
      );
      expect(harness.root.querySelector('.note')).toBeNull();
    });

    it('warm, an attempt still open when the time of the last image ends is not cut', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const slow = new FakeConnection();
      const harness = await warmLive();
      harness.fixture.componentRef.setInput('reconnectLimitMs', 5_000);
      harness.createPeer.mockReturnValueOnce(slow);
      harness.peer.channel.dispatchEvent(new Event('close'));
      vi.advanceTimersByTime(0);
      harness.fixture.detectChanges();
      await flush(60);
      vi.advanceTimersByTime(6_000);
      expect(slow.close).not.toHaveBeenCalled();
      slow.channel.receive(JSON.stringify(MONITOR));
      slow.channel.receive(jpegFrame(2));
      await flush();
      harness.fixture.detectChanges();
      expect(harness.badge()).toBeNull();
      expect(harness.canvas().width).toBe(640);
    });

    it('warm, does not retry a refusal by itself', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = await warmLive();
      harness.signaling.offer.mockRejectedValue(
        new HttpErrorResponse({
          status: 403,
          error: {
            type: 'https://uniover.dev/problems/pc-direct-forbidden',
            title: 'recusada',
            status: 403,
          },
        }),
      );
      harness.peer.channel.dispatchEvent(new Event('close'));
      vi.advanceTimersByTime(1_000);
      await flush(60);
      vi.advanceTimersByTime(60_000);
      await flush(60);
      expect(harness.signaling.offer).toHaveBeenCalledTimes(2);
    });

    it.each([409, 503])(
      'warm, a first offer that fails with a %i is asked again',
      async (status) => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const harness = setup();
        harness.signaling.offer.mockRejectedValueOnce(new HttpErrorResponse({ status }));
        harness.fixture.componentRef.setInput('warm', true);
        harness.fixture.detectChanges();
        await flush(60);
        harness.fixture.detectChanges();
        expect(harness.root.querySelector('.note')).toBeNull();
        expect(harness.icon()).not.toBeNull();
        expect(harness.root.querySelector('.frame')!.textContent.trim()).toBe('');
        vi.advanceTimersByTime(0);
        harness.fixture.detectChanges();
        await flush(60);
        expect(harness.signaling.offer).toHaveBeenCalledTimes(2);
      },
    );

    it('warm, a first open the PC never answers is asked again after the start wait, one session at a time', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = setup();
      const peers: FakeConnection[] = [];
      harness.createPeer.mockImplementation(() => {
        expect(peers.every((peer) => peer.close.mock.calls.length > 0)).toBe(true);
        const peer = new FakeConnection();
        peers.push(peer);
        return peer;
      });
      harness.fixture.componentRef.setInput('warm', true);
      harness.fixture.detectChanges();
      for (let spent = 0; spent < 6 * START_TIMEOUT_MS; spent += 500) {
        await flush(60);
        vi.advanceTimersByTime(500);
        harness.fixture.detectChanges();
      }
      expect(peers.length).toBeGreaterThanOrEqual(4);
      expect(harness.icon()).not.toBeNull();
      expect(harness.root.querySelector('.note')).toBeNull();
    });

    it('warm, opens alone when the approval of a refused screen offer arrives', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = setup();
      harness.signaling.offer.mockRejectedValueOnce(
        new HttpErrorResponse({
          status: 403,
          error: { type: 'https://uniover.dev/problems/pc-device-pending' },
        }),
      );
      harness.fixture.componentRef.setInput('warm', true);
      harness.fixture.detectChanges();
      await flush(60);
      harness.fixture.detectChanges();
      expect(harness.root.querySelector('.note')?.textContent).toContain('aprove este aparelho');
      vi.advanceTimersByTime(20_000);
      harness.fixture.detectChanges();
      await flush(60);
      expect(harness.signaling.offer).toHaveBeenCalledTimes(2);
      harness.peer.channel.receive(JSON.stringify(MONITOR));
      harness.peer.channel.receive(jpegFrame(1));
      await flush();
      harness.fixture.detectChanges();
      expect(harness.root.querySelector('.note')).toBeNull();
      expect(harness.root.querySelector('canvas')!.width).toBe(640);
    });

    it('warm, the network coming back tries at once', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = await warmLive();
      harness.fixture.componentRef.setInput('reconnectDelaysMs', [15_000]);
      harness.createPeer.mockReturnValueOnce(new FakeConnection());
      harness.peer.channel.dispatchEvent(new Event('close'));
      vi.advanceTimersByTime(1_000);
      expect(harness.createPeer).toHaveBeenCalledTimes(1);
      window.dispatchEvent(new Event('online'));
      harness.fixture.detectChanges();
      await flush(60);
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
    });

    it('warm, asks for the direct channel again every 20 s while it is away, on show and not refused', () => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
      });
      const { fixture, direct } = setup({ connected: false });
      fixture.componentRef.setInput('warm', true);
      fixture.detectChanges();
      vi.advanceTimersByTime(60_000);
      expect(direct.retryNow).toHaveBeenCalledTimes(3);

      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      fixture.detectChanges();
      vi.advanceTimersByTime(60_000);
      expect(direct.retryNow).toHaveBeenCalledTimes(3);

      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      direct.pcOfferRefusal.set('forbidden');
      fixture.detectChanges();
      vi.advanceTimersByTime(60_000);
      window.dispatchEvent(new Event('online'));
      expect(direct.retryNow).toHaveBeenCalledTimes(3);
    });

    it('warm, waits for the direct channel to come back and reconnects with the frame kept', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(next);
      harness.parent.set(null);
      harness.fixture.detectChanges();
      vi.advanceTimersByTime(30_000);
      await flush(60);
      harness.fixture.detectChanges();
      expect(harness.createPeer).toHaveBeenCalledTimes(1);
      expect(harness.canvas().width).toBe(640);
      expect(harness.badge()).not.toBeNull();

      harness.parent.set('sessao-pc-2');
      harness.fixture.detectChanges();
      await flush(60);
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
      expect(harness.signaling.offer).toHaveBeenLastCalledWith(
        'OFERTA',
        expect.objectContaining({ parentSessionId: 'sessao-pc-2' }),
      );
    });

    it('a short trip to the background keeps the session and asks for the next frame on return', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = await warmLive();
      const visibility = vi.spyOn(document, 'visibilityState', 'get');
      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(harness.peer.close).not.toHaveBeenCalled();
      const asked = harness.requests().length;
      vi.advanceTimersByTime(5_000);
      expect(harness.requests()).toHaveLength(asked);

      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      harness.fixture.detectChanges();
      expect(harness.createPeer).toHaveBeenCalledOnce();
      expect(harness.requests().length).toBeGreaterThan(asked);
      expect(harness.canvas().width).toBe(640);
    });

    it('a long stay in the background closes the session after hiddenGraceMs and reopens with the frame kept', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.fixture.componentRef.setInput('hiddenGraceMs', 1_000);
      harness.createPeer.mockReturnValueOnce(next);
      const visibility = vi.spyOn(document, 'visibilityState', 'get');
      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(1_000);
      expect(harness.peer.close).toHaveBeenCalled();
      expect(harness.signaling.close).toHaveBeenCalledWith('sessao-tela', true);

      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      await flush(60);
      harness.fixture.detectChanges();
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
      expect(harness.canvas().width).toBe(640);
      expect(harness.root.querySelector('.loading')).toBeNull();
    });

    it.each<[string, (h: Awaited<ReturnType<typeof warmLive>>) => unknown]>([
      ['the session drops', (h) => h.peer.channel.dispatchEvent(new Event('close'))],
      ['the direct channel is renewed', (h) => h.parent.set('sessao-pc-2')],
      [
        'the direct channel drops',
        (h) => {
          h.parent.set(null);
          h.fixture.detectChanges();
          expect(h.badge()).toBeNull();
          h.parent.set('sessao-pc-2');
        },
      ],
      ['the renewal is due', () => vi.advanceTimersByTimeAsync(RENEW_MS)],
    ])(
      'in the background, when %s the session closes without a failure and reopens on return',
      async (_name, end) => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const harness = await warmLive();
        harness.fixture.componentRef.setInput('hiddenGraceMs', 10 * RENEW_MS);
        harness.createPeer.mockReturnValueOnce(new FakeConnection());
        const visibility = vi.spyOn(document, 'visibilityState', 'get');
        visibility.mockReturnValue('hidden');
        document.dispatchEvent(new Event('visibilitychange'));
        expect(harness.peer.close).not.toHaveBeenCalled();

        await end(harness);
        harness.fixture.detectChanges();
        await flush(60);
        expect(harness.peer.close).toHaveBeenCalledOnce();
        expect(harness.createPeer).toHaveBeenCalledOnce();
        expect(harness.badge()).toBeNull();
        expect(harness.telemetry.record).not.toHaveBeenCalled();

        visibility.mockReturnValue('visible');
        document.dispatchEvent(new Event('visibilitychange'));
        await flush(60);
        harness.fixture.detectChanges();
        expect(harness.createPeer).toHaveBeenCalledTimes(2);
        expect(harness.canvas().width).toBe(640);
      },
    );

    /** Hides or shows the page. */
    function turn(harness: Awaited<ReturnType<typeof warmLive>>, state: DocumentVisibilityState) {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
      document.dispatchEvent(new Event('visibilitychange'));
      harness.fixture.detectChanges();
    }

    it('a session opened on return is not closed when the time of the hidden page would end', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const next = new FakeConnection();
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(next);
      turn(harness, 'hidden');
      harness.parent.set(null);
      harness.fixture.detectChanges();
      vi.advanceTimersByTime(10_000);
      turn(harness, 'visible');
      harness.parent.set('sessao-pc-2');
      harness.fixture.detectChanges();
      vi.advanceTimersByTime(1_000);
      harness.fixture.detectChanges();
      await flush(60);
      next.channel.receive(JSON.stringify(MONITOR));
      // The PC answers every request until after the 30 s counted from the moment the page was hidden.
      for (let second = 12; second <= 32; second++) {
        next.channel.receive(jpegFrame(second));
        await flush();
        vi.advanceTimersByTime(1_000);
      }
      harness.fixture.detectChanges();
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
      expect(harness.peer.close).toHaveBeenCalledOnce();
      expect(next.close).not.toHaveBeenCalled();
      expect(harness.badge()).toBeNull();
    });

    it('back after a long time with the channel away, reconnects with the frame kept, no notice and no button', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(new FakeConnection());
      turn(harness, 'hidden');
      vi.advanceTimersByTime(31_000);
      harness.parent.set(null);
      turn(harness, 'visible');
      expect(harness.root.querySelector('.notice')).toBeNull();
      expect(harness.badge()).not.toBeNull();
      expect(harness.canvas().width).toBe(640);

      vi.advanceTimersByTime(5_000);
      harness.parent.set('sessao-pc-2');
      harness.fixture.detectChanges();
      await flush(60);
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
    });

    it('back after a long time with a channel that stays away, ends in the icon', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = await warmLive();
      turn(harness, 'hidden');
      vi.advanceTimersByTime(31_000);
      harness.parent.set(null);
      turn(harness, 'visible');
      vi.advanceTimersByTime(RECONNECT_LIMIT_MS);
      harness.fixture.detectChanges();
      expect(harness.badge()).toBeNull();
      expect(harness.root.querySelector('.note')).toBeNull();
      expect(harness.icon()).not.toBeNull();
    });

    it('back without the permission, reconnects nothing', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = await warmLive();
      turn(harness, 'hidden');
      vi.advanceTimersByTime(31_000);
      harness.allowed.set(false);
      turn(harness, 'visible');
      expect(harness.fixture.componentInstance['reconnecting']()).toBe(false);
    });

    it('the reconnecting status waits before it shows', async () => {
      const harness = await warmLive();
      harness.parent.set(null);
      harness.fixture.detectChanges();
      const style = getComputedStyle(harness.badge()!);
      expect(style.animationDelay).toBe('1.2s');
      expect(style.animationFillMode).toBe('backwards');
    });

    it('a reconnect under way stops in the background and opens at once on return', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = await warmLive();
      harness.createPeer.mockReturnValueOnce(new FakeConnection());
      harness.peer.channel.dispatchEvent(new Event('close'));
      harness.fixture.detectChanges();
      expect(harness.badge()).not.toBeNull();

      const visibility = vi.spyOn(document, 'visibilityState', 'get');
      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(60_000);
      harness.fixture.detectChanges();
      await flush(60);
      expect(harness.badge()).toBeNull();
      expect(harness.createPeer).toHaveBeenCalledOnce();

      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      await flush(60);
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
    });

    it('asks for a whole image when the canvas loses its content and keeps its size', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { canvas, peer, requests } = await warmLive({ blocks: true });
      vi.advanceTimersByTime(1_000);
      expect(requests().at(-1)).toMatchObject({ reset: false, base: 1 });

      // Lost with a request under way: the PC may still answer that nothing changed.
      canvas().dispatchEvent(new Event('contextlost'));
      peer.channel.receive(JSON.stringify({ k: 's.same', crc: 1 }));
      vi.advanceTimersByTime(0);
      expect(requests()).toHaveLength(3);
      expect(requests().at(-1)).toMatchObject({ reset: true });
      expect(requests().at(-1)).not.toHaveProperty('base');

      // What was drawn before the canvas came back is not on it.
      peer.channel.receive(jpegFrame(2));
      await flush();
      canvas().dispatchEvent(new Event('contextrestored'));
      expect(requests()).toHaveLength(4);
      expect(requests().at(-1)).toMatchObject({ reset: true });
      expect(requests().at(-1)).not.toHaveProperty('base');

      peer.channel.receive(jpegFrame(3));
      await flush();
      vi.advanceTimersByTime(1_000);
      expect(requests().at(-1)).toMatchObject({ reset: false, base: 3 });
      expect([canvas().width, canvas().height]).toEqual([640, 360]);
    });

    it('has no tips button between the switch and the screen controls', async () => {
      const harness = await warmLive();
      expect(harness.root.querySelector('app-quick-tour')).toBeNull();
      expect(harness.root.querySelector('button.info')).toBeNull();
    });
  });
});
