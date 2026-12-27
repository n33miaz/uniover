import { HttpErrorResponse } from '@angular/common/http';
import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  DirectChannel,
  DirectSignaling,
  PC_RTC_FACTORY,
} from '../../../core/direct/direct-channel';
import { DirectScreenSign } from '../../../core/direct/direct-screen-sign';
import { BrowserFileDownload } from '../../../core/download/browser-file-download';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { NativeShell } from '../../../core/native/native-shell';
import { AccountScope } from '../../../core/session/account-scope';
import { SessionState } from '../../../core/session/session-state';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { safeCode } from '../../../core/telemetry/telemetry-sanitize';
import { PcInput } from '../data/pc-input';
import { PcPrefs } from '../data/pc-prefs';
import { PcStore } from '../data/pc-store';
import {
  LOCKED_RETRY_DELAYS_MS,
  RECONNECT_LIMIT_MS,
  RENEW_MS,
  START_TIMEOUT_MS,
} from '../data/screen-connection-state';
import { PcScreenAccess } from '../data/screen-access';
import { ScreenExtension } from '../data/screen-extension';
import { PcScreenProbeLease } from '../data/screen-probe-lease';
import { LONG_PRESS_MS } from '../input/pad-gesture';
import { PC_SWITCH_AWAY, PcSwitchAway } from '../input/switch-away';
import { createFakePcStore } from '../pc-test-kit';
import { SENTINEL } from '../ui/live-keyboard';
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
const TWO_MONITORS = {
  k: 's.mon',
  monitors: [
    { id: 3, width: 1280, height: 1024, primary: false },
    { id: 7, width: 1920, height: 1080, primary: true },
  ],
  layout: 0x0bad_cafe,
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

  describe('the time of the last image, for the direct channel', () => {
    async function heard() {
      vi.useFakeTimers();
      const harness = setup();
      await harness.open();
      const lastHeard = () => TestBed.inject(DirectScreenSign).lastHeard('sessao-pc');
      expect(lastHeard()).toBe(Date.now());
      return { ...harness, lastHeard };
    }

    it('is forgotten when the view closes', async () => {
      const { stop, lastHeard } = await heard();
      stop();
      expect(lastHeard()).toBe(0);
    });

    it('is forgotten when the page goes away', async () => {
      const { fixture, lastHeard } = await heard();
      fixture.destroy();
      expect(lastHeard()).toBe(0);
    });

    it('is forgotten when the owner stops the view on the PC', async () => {
      const { peer, lastHeard } = await heard();
      peer.channel.receive(JSON.stringify({ k: 's.state', state: 'stopped' }));
      expect(lastHeard()).toBe(0);
    });

    it('stays when the screen drops by itself', async () => {
      const { peer, lastHeard } = await heard();
      peer.channel.dispatchEvent(new Event('close'));
      expect(peer.close).toHaveBeenCalledOnce();
      expect(lastHeard()).toBe(Date.now());
    });
  });

  describe('saves the picture of the PC screen', () => {
    const button = (root: HTMLElement) => root.querySelector<HTMLButtonElement>('button.save');
    async function live(options?: Parameters<typeof setup>[0]) {
      const harness = setup(options);
      await harness.open();
      harness.peer.channel.receive(jpegFrame(1));
      await flush();
      harness.fixture.detectChanges();
      return harness;
    }
    function fakeToBlob(blob: Blob | null) {
      const sizes: number[][] = [];
      const toBlob = vi.fn(function (this: HTMLCanvasElement, ...[done]: [BlobCallback, string?]) {
        sizes.push([this.width, this.height]);
        done(blob);
      });
      Object.defineProperty(HTMLCanvasElement.prototype, 'toBlob', {
        value: toBlob,
        configurable: true,
        writable: true,
      });
      return { toBlob, sizes };
    }

    it('saves the current frame as an image', async () => {
      const png = new Blob(['png'], { type: 'image/png' });
      const { toBlob, sizes } = fakeToBlob(png);
      const { root, download, requests, fixture } = await live();
      const before = requests().length;

      button(root)!.click();
      fixture.detectChanges();

      expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/png');
      expect(sizes).toEqual([[640, 360]]);
      expect(download.save).toHaveBeenCalledExactlyOnceWith(
        png,
        expect.stringMatching(/^uniover-tela-\d{4}-\d{2}-\d{2}-\d{6}\.png$/),
      );
      expect(requests()).toHaveLength(before);
    });

    it('cannot save before the first frame', async () => {
      const harness = setup();
      await harness.open();
      expect(button(harness.root)?.disabled ?? true).toBe(true);
    });

    it('shows a notice and saves nothing when the picture cannot be produced', async () => {
      fakeToBlob(null);
      const { root, download, fixture } = await live();

      button(root)!.click();
      fixture.detectChanges();

      expect(download.save).not.toHaveBeenCalled();
      expect(root.textContent).toContain('Não foi possível salvar a imagem.');
      expect(button(root)!.disabled).toBe(false);
    });

    it('shows a notice when the download fails', async () => {
      fakeToBlob(new Blob(['png'], { type: 'image/png' }));
      const { root, download, fixture } = await live();
      download.save.mockImplementation(() => {
        throw new Error('falhou');
      });

      button(root)!.click();
      fixture.detectChanges();

      expect(root.textContent).toContain('Não foi possível salvar a imagem.');
    });

    describe('inside the Android app', () => {
      type ShellWindow = Window & { Capacitor?: unknown };
      afterEach(() => delete (window as ShellWindow).Capacitor);

      it('saves through the download helper when the app can save files', async () => {
        (window as ShellWindow).Capacitor = { Plugins: { UniOverFiles: { save: vi.fn() } } };
        const png = new Blob(['png'], { type: 'image/png' });
        fakeToBlob(png);
        const { root, download } = await live({ native: true });

        button(root)!.click();

        expect(download.save).toHaveBeenCalledExactlyOnceWith(png, expect.stringMatching(/\.png$/));
      });

      it('offers no save in an app version that cannot save files', async () => {
        const { root } = await live({ native: true });
        expect(button(root)).toBeNull();
      });
    });
  });

  describe('keeps the phone awake', () => {
    function fakeWakeLock() {
      const release = vi.fn(() => Promise.resolve());
      const request = vi.fn(async () => ({ release, addEventListener: vi.fn() }));
      Object.defineProperty(navigator, 'wakeLock', { value: { request }, configurable: true });
      return { request, release };
    }
    async function live(harness: ReturnType<typeof setup>) {
      await harness.open();
      harness.peer.channel.receive(jpegFrame(1));
      await flush();
      harness.fixture.detectChanges();
    }

    it('keeps the phone awake while the screen is live and releases on leave', async () => {
      const { request, release } = fakeWakeLock();
      const harness = setup();
      expect(request).not.toHaveBeenCalled();
      await live(harness);
      expect(request).toHaveBeenCalledTimes(1);

      // Another tab of the module: the layer stays mounted, only hidden.
      harness.fixture.componentRef.setInput('active', false);
      harness.fixture.detectChanges();
      expect(release).toHaveBeenCalledTimes(1);
    });

    it('releases when the page is destroyed', async () => {
      const { release } = fakeWakeLock();
      const harness = setup();
      await live(harness);
      harness.fixture.destroy();
      expect(release).toHaveBeenCalledTimes(1);
    });

    it('holds through an automatic reconnect and releases once the page gives up', async () => {
      const { request, release } = fakeWakeLock();
      const harness = setup();
      harness.fixture.componentRef.setInput('warm', true);
      harness.fixture.componentRef.setInput('reconnectDelaysMs', [60_000]);
      harness.fixture.detectChanges();
      await flush();
      harness.peer.channel.receive(JSON.stringify(MONITOR));
      harness.peer.channel.receive(jpegFrame(1));
      await flush();
      harness.fixture.detectChanges();
      expect(request).toHaveBeenCalledTimes(1);

      harness.peer.connectionState = 'failed';
      harness.peer.dispatchEvent(new Event('connectionstatechange'));
      await flush();
      harness.fixture.detectChanges();
      expect(harness.root.querySelector('.reconnecting')).not.toBeNull();
      expect(release).not.toHaveBeenCalled();

      harness.allowed.set(false);
      harness.fixture.componentRef.setInput('warm', false);
      harness.fixture.componentRef.setInput('active', false);
      harness.fixture.detectChanges();
      expect(release).toHaveBeenCalledTimes(1);
      expect(request).toHaveBeenCalledTimes(1);
    });

    it('does not let go during the 75 s session renewal', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { request, release } = fakeWakeLock();
      const harness = setup();
      harness.createPeer
        .mockReturnValueOnce(harness.peer)
        .mockReturnValueOnce(new FakeConnection());
      harness.fixture.componentRef.setInput('warm', true);
      harness.fixture.detectChanges();
      await flush();
      harness.peer.channel.receive(JSON.stringify(MONITOR));
      for (let second = 1; second < 77; second++) {
        vi.advanceTimersByTime(1_000);
        harness.peer.channel.receive(jpegFrame(second));
        await flush();
        harness.fixture.detectChanges();
      }
      await flush(60);
      harness.fixture.detectChanges();
      expect(harness.signaling.offer).toHaveBeenCalledTimes(2);
      expect(request).toHaveBeenCalledTimes(1);
      expect(release).not.toHaveBeenCalled();
    });

    it('asks for nothing with the preference off', async () => {
      const { request } = fakeWakeLock();
      const harness = setup();
      harness.keepAwake.set(false);
      await live(harness);
      expect(request).not.toHaveBeenCalled();
    });
  });

  it('warm, steps aside while the latency probe holds the screen and opens again after it', async () => {
    const harness = setup();
    harness.fixture.componentRef.setInput('warm', true);
    harness.fixture.detectChanges();
    await flush();
    expect(harness.createPeer).toHaveBeenCalledTimes(1);

    const lease = TestBed.inject(PcScreenProbeLease);
    lease.begin();
    harness.fixture.detectChanges();
    await flush();
    expect(harness.signaling.close).toHaveBeenCalledWith('sessao-tela', true);
    expect(harness.createPeer).toHaveBeenCalledTimes(1);

    lease.end();
    harness.fixture.detectChanges();
    await flush();
    expect(harness.createPeer).toHaveBeenCalledTimes(2);
  });

  it('warm, does not open a new session while the page is being left, and opens again if it comes back', async () => {
    const harness = setup();
    harness.fixture.componentRef.setInput('warm', true);
    harness.fixture.detectChanges();
    await flush();
    expect(harness.createPeer).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event('pagehide'));
    harness.fixture.detectChanges();
    await flush();
    expect(harness.signaling.close).toHaveBeenCalled();
    expect(harness.createPeer).toHaveBeenCalledTimes(1);

    // Restored from the back-forward cache: the warm screen is wanted again.
    window.dispatchEvent(new Event('pageshow'));
    harness.fixture.detectChanges();
    await flush();
    expect(harness.createPeer).toHaveBeenCalledTimes(2);
  });

  it('explains that an account without the permission cannot view the screen', () => {
    const { root } = setup({ authorized: false });
    expect(root.querySelector('button')).toBeNull();
    expect(root.textContent).toContain('não foi liberada para esta conta');
  });

  it('shows only the explanation to a guest with the PC control but not the screen permission', () => {
    const { root } = setup({ guest: { permissions: ['module:pc'] } });
    expect(root.querySelector('button')).toBeNull();
    expect(root.textContent).toContain('não foi liberada para esta conta');
  });

  it('shows only the explanation to a guest without the screen permission', () => {
    const { root } = setup({ guest: { permissions: ['pc:mouse'] } });
    expect(root.querySelector('button')).toBeNull();
    expect(root.textContent).toContain('não foi liberada para esta conta');
  });

  it('does not suggest an approval when the PC lacks screen support', () => {
    const { root } = setup({ screenAvailable: false });
    expect(root.textContent).toContain('não está disponível');
    expect(root.textContent).not.toContain('permissão pendente');
    expect(root.querySelector('button')).toBeNull();
  });

  it('explains a pending device approval while waiting for the direct channel', () => {
    const { store, parent, action, fixture, root } = setup();
    parent.set(null);
    store.notice.set({ kind: 'device-pending', message: '' });
    fixture.detectChanges();
    expect(root.querySelector('.note')?.textContent).toContain('aprove este aparelho no PC');
    store.notice.set(null);
    fixture.detectChanges();
    // Still waiting for the channel: no note.
    expect(root.querySelector('.note')).toBeNull();
    expect(action()).not.toBeNull();
    expect(root.textContent).not.toContain('rede local');
  });

  it.each<NonNullable<ReturnType<DirectChannel['pcOpenFailure']>>>([
    'setup',
    'offer-network',
    'offer-session',
    'offer-unavailable',
    'offer-failed',
    'access-lost',
    'start-timeout',
    'clock-timeout',
    'connection-failed',
    'open-timeout',
  ])('writes nothing when the direct channel did not open (%s)', (cause) => {
    const { direct, parent, fixture, root, telemetry } = setup();
    parent.set(null);
    direct.pcOpenFailure.set(cause);
    fixture.detectChanges();
    expect(root.querySelector('.note')).toBeNull();
    // O canal direto já registra a causa: a página não conta a mesma falha outra vez.
    expect(telemetry.record).not.toHaveBeenCalled();
  });

  it('keeps the refusal guidance ahead of the direct channel failure', () => {
    const { direct, parent, fixture, root } = setup();
    parent.set(null);
    direct.pcOfferRefusal.set('device-pending');
    direct.pcOpenFailure.set('open-timeout');
    fixture.detectChanges();
    expect(root.querySelector('.note')?.textContent).toContain('aprove este aparelho no PC');
    expect(root.textContent).not.toContain('Não foi possível abrir o canal direto');
  });

  it.each([
    ['device-pending', 'Para ver a tela, aprove este aparelho no PC.'],
    [
      'device-unknown',
      'O PC ainda não reconheceu este aparelho. Toque na tela para tentar de novo.',
    ],
    ['device-denied', 'O PC não permitiu este aparelho a ver a tela.'],
    ['forbidden', 'O servidor não liberou a visualização da tela'],
  ] as const)('shows the guidance for a direct offer refused as %s', (kind, text) => {
    const { direct, parent, icon, status, fixture, root } = setup();
    parent.set(null);
    direct.pcOfferRefusal.set(kind);
    fixture.detectChanges();

    expect(root.querySelector('.note[role="status"]')?.textContent).toContain(text);
    // One announcement at a time, and no button other than the screen area.
    expect(status()).toBe('');
    expect(root.querySelectorAll('.shell > button')).toHaveLength(0);
    expect(icon()).not.toBeNull();
  });

  it.each([
    ['device-pending', 'Para ver a tela, aprove este aparelho no PC.'],
    ['device-denied', 'O PC não permitiu este aparelho a ver a tela.'],
  ] as const)(
    'gives a guest with the screen permission the same guidance when this device is %s on the PC',
    (kind, text) => {
      const { direct, parent, fixture, root } = setup({
        guest: { permissions: ['module:pc', 'pc:screen'] },
      });
      parent.set(null);
      direct.pcOfferRefusal.set(kind);
      fixture.detectChanges();

      expect(root.querySelector('.note[role="status"]')?.textContent).toContain(text);
    },
  );

  it('a tap asks the PC for the approval once, and the image opens alone when it arrives', async () => {
    const { direct, parent, store, action, createPeer, fixture, root } = setup({
      connected: false,
    });
    fixture.componentRef.setInput('warm', true);
    let approve!: () => void;
    store.requestApproval.mockReturnValueOnce(
      new Promise<null>((resolve) => {
        approve = () => resolve(null);
      }),
    );
    direct.pcOfferRefusal.set('device-pending');
    fixture.detectChanges();

    action().click();
    action().click();
    fixture.detectChanges();
    expect(store.requestApproval).toHaveBeenCalledTimes(1);
    expect(createPeer).not.toHaveBeenCalled();

    approve();
    direct.pcOfferRefusal.set(null);
    parent.set('sessao-aprovada');
    fixture.detectChanges();
    await flush();
    fixture.detectChanges();
    expect(root.querySelector('.note')).toBeNull();
    expect(createPeer).toHaveBeenCalledOnce();
  });

  it('opens the screen channel, authenticates and asks for the first frame as soon as the monitor size arrives', async () => {
    const { peer, signaling, requests, open } = setup();
    await open();

    expect(peer.createDataChannel).toHaveBeenCalledWith('screen', { ordered: true });
    expect(signaling.offer).toHaveBeenCalledWith('OFERTA', {
      scopes: ['screen'],
      tvId: null,
      parentSessionId: 'sessao-pc',
    });
    expect(peer.channel.send).toHaveBeenCalledWith(
      JSON.stringify({ k: 'auth', token: 'autorizacao-tela' }),
    );
    expect(requests()).toEqual([
      { k: 's.get', monitor: 7, width: 1280, fps: 6, marker: 0, reset: true },
    ]);
  });

  it('pulls the next frame only after drawing the previous one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { peer, requests, open } = setup();
    await open();
    vi.advanceTimersByTime(2_000);
    expect(requests()).toHaveLength(1);

    peer.channel.receive(jpegFrame(1));
    await flush();
    vi.advanceTimersByTime(250);
    expect(requests()).toHaveLength(2);
    expect(requests()[1]['reset']).toBe(false);
  });

  describe('asks for images faster right after a touch or key', () => {
    /** The first image is on show and the next request waits for its time. */
    async function waiting() {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      const harness = setup();
      harness.touchOn.set(true);
      await harness.open();
      harness.peer.channel.receive(jpegFrame(1));
      await flush();
      harness.fixture.detectChanges();
      vi.advanceTimersByTime(110);
      expect(harness.requests()).toHaveLength(1);
      const asked = () => {
        vi.advanceTimersByTime(0);
        return harness.requests().slice(1);
      };
      return { ...harness, asked };
    }

    it('after a touch on the image', async () => {
      const { fixture, root, store, asked } = await waiting();
      fixture.componentInstance['toggleMode']();
      const frame = root.querySelector<HTMLElement>('.frame')!;
      frame.setPointerCapture = vi.fn();
      frame.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
      frame.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
      expect(store.click).toHaveBeenCalledOnce();
      expect(asked()).toEqual([expect.objectContaining({ fps: 10, reset: false })]);
    });

    it('after text typed on the phone, before the PC answers', async () => {
      const { root, store, asked } = await waiting();
      store.sendText.mockReturnValue(new Promise(() => undefined));
      const field = root.querySelector<HTMLTextAreaElement>('textarea.field')!;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      expect(asked()).toHaveLength(0);
      field.value = SENTINEL + 'a';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      expect(store.sendText).toHaveBeenCalledOnce();
      expect(asked()).toEqual([expect.objectContaining({ fps: 10 })]);
    });

    it('after a key from any part of the app, until the page goes away', async () => {
      const { fixture, asked } = await waiting();
      TestBed.inject(PcInput).sendKey('ENTER');
      await flush();
      expect(asked()).toEqual([expect.objectContaining({ fps: 10 })]);
      fixture.destroy();
      TestBed.inject(PcInput).sendKey('ENTER');
      await flush();
      expect(asked()).toHaveLength(1);
    });

    it('not while another area is on show', async () => {
      const { fixture, asked } = await waiting();
      fixture.componentRef.setInput('active', false);
      TestBed.inject(PcInput).sendKey('ENTER');
      await flush();
      expect(asked()).toHaveLength(0);
    });

    it('not while the page is hidden', async () => {
      const { asked } = await waiting();
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      TestBed.inject(PcInput).sendKey('ENTER');
      await flush();
      expect(asked()).toHaveLength(0);
    });
  });

  it('does not ask again while the frame is still being decoded, and asks after drawing it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let decoded!: (bitmap: { width: number; height: number; close: () => void }) => void;
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(
        () =>
          new Promise((resolve) => {
            decoded = resolve;
          }),
      ),
    );
    const { peer, requests, open } = setup();
    await open();

    peer.channel.receive(jpegFrame(1));
    await flush();
    vi.advanceTimersByTime(5_000);
    expect(requests()).toHaveLength(1);
    expect(drawImage).not.toHaveBeenCalled();

    decoded({ width: 640, height: 360, close: vi.fn() });
    await flush();
    expect(drawImage).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(250);
    expect(requests()).toHaveLength(2);
  });

  it.each([
    { width: 1080, height: 1920, frameWidth: 1080, frameHeight: 1920 },
    { width: 1920, height: 1200, frameWidth: 1280, frameHeight: 800 },
    { width: 320, height: 600, frameWidth: 320, frameHeight: 600 },
  ])(
    'draws the pending frame after the monitor changes to $width × $height',
    async ({ width, height, frameWidth, frameHeight }) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const bitmap = { width: frameWidth, height: frameHeight, close: vi.fn() };
      vi.mocked(createImageBitmap).mockResolvedValue(bitmap as ImageBitmap);
      const { peer, requests, open } = setup();
      await open();
      peer.channel.receive(
        JSON.stringify({
          ...MONITOR,
          layout: LAYOUT + 1,
          monitors: [{ ...MONITOR.monitors[0], width, height }],
        }),
      );
      vi.advanceTimersByTime(2_000);
      expect(requests().map((r) => r['width'])).toEqual([1280]);

      peer.channel.receive(jpegFrame(1, { width: frameWidth, height: frameHeight }));
      await flush();

      expect(createImageBitmap).toHaveBeenCalledTimes(1);
      expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0);
      expect(peer.close).not.toHaveBeenCalled();
      vi.advanceTimersByTime(0);
      expect(requests().map((r) => r['width'])).toEqual([1280, frameWidth]);
    },
  );

  it.each([
    { width: 641, height: 400 },
    { width: 640, height: 401 },
  ])('rejects a pending frame of $width × $height after a monitor resize', async (size) => {
    const { fixture, peer, requests, open } = setup();
    await open({ ...MONITOR, monitors: [{ ...MONITOR.monitors[0], width: 640, height: 360 }] });
    peer.channel.receive(
      JSON.stringify({
        ...MONITOR,
        layout: LAYOUT + 1,
        monitors: [{ ...MONITOR.monitors[0], height: 1200 }],
      }),
    );
    expect(requests().map((r) => r['width'])).toEqual([640]);

    peer.channel.receive(jpegFrame(1, size));
    await flush();
    fixture.detectChanges();

    expect(createImageBitmap).not.toHaveBeenCalled();
    expect(fixture.componentInstance['phase']()).toBe('failed');
  });

  it('shows no selector with a single monitor', async () => {
    const { root, open } = setup();
    await open();
    expect(root.querySelector('.monitors')).toBeNull();
  });

  it('reconnects without leaving the tab: closes the session and opens a new one on the chosen monitor', async () => {
    const { fixture, peer, root, requests, action, signaling, createPeer } = setup();
    action().click();
    await flush();
    peer.channel.receive(JSON.stringify(TWO_MONITORS));
    peer.channel.receive(jpegFrame(1));
    await flush();
    fixture.detectChanges();
    root.querySelectorAll<HTMLButtonElement>('.monitors button')[0].click();
    fixture.detectChanges();
    expect(fixture.componentInstance.canReconnect()).toBe(true);

    fixture.componentInstance.reconnect();
    fixture.detectChanges();
    await flush();
    expect(signaling.close).toHaveBeenCalledWith('sessao-tela', true);
    expect(createPeer).toHaveBeenCalledTimes(2);
    expect(root.querySelector('.loading')).not.toBeNull();
    const before = requests().length;
    peer.channel.receive(JSON.stringify(TWO_MONITORS));
    fixture.detectChanges();
    expect(requests().slice(before)[0]['monitor']).toBe(3);
  });

  it('does not reconnect while the direct channel to the PC is down', () => {
    const { fixture, signaling, createPeer } = setup({ connected: false });
    expect(fixture.componentInstance.canReconnect()).toBe(false);
    fixture.componentInstance.reconnect();
    expect(signaling.close).not.toHaveBeenCalled();
    expect(createPeer).not.toHaveBeenCalled();
  });

  it('lists the monitors in an accessible group, starting on the primary one', async () => {
    const { fixture, peer, root, requests, action } = setup();
    action().click();
    await flush();
    peer.channel.receive(JSON.stringify(TWO_MONITORS));
    peer.channel.receive(jpegFrame(1));
    await flush();
    fixture.detectChanges();

    const group = root.querySelector('.monitors')!;
    expect(group.getAttribute('role')).toBe('group');
    expect(group.getAttribute('aria-label')).toBe('Monitores');
    const buttons = [...group.querySelectorAll<HTMLButtonElement>('button')];
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['1', '2']);
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Monitor 1', 'Monitor 2']);
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    expect(requests()[0]['monitor']).toBe(7);
  });

  it('shows the monitor dots only with the image: nothing else stands in the area without one', async () => {
    const { fixture, peer, root, action } = setup();
    action().click();
    await flush();
    peer.channel.receive(JSON.stringify(TWO_MONITORS));
    fixture.detectChanges();
    expect(root.querySelector('.monitors')).toBeNull();

    peer.channel.receive(jpegFrame(1));
    await flush();
    fixture.detectChanges();
    expect(root.querySelector('button.ask')).toBeNull();
    expect(root.querySelectorAll('.monitors')).toHaveLength(1);
    expect(root.querySelector('.frame > .corner > .monitors')).not.toBeNull();
  });

  it('switching monitor resets the frame, uses that monitor width and keeps a single request in flight', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, peer, requests, action } = setup();
    action().click();
    await flush();
    peer.channel.receive(JSON.stringify(TWO_MONITORS));
    fixture.detectChanges();

    fixture.componentInstance['selectMonitor'](3);
    fixture.detectChanges();
    vi.advanceTimersByTime(2_000);
    expect(requests()).toHaveLength(1);
    expect(fixture.componentInstance['monitorId']()).toBe(3);

    peer.channel.receive(jpegFrame(1));
    await flush();
    vi.advanceTimersByTime(0);
    expect(requests()).toHaveLength(2);
    expect(requests()[1]).toEqual({
      k: 's.get',
      monitor: 3,
      width: 1280,
      fps: 6,
      marker: 0,
      reset: true,
    });
  });

  it('falls back to the primary monitor when the chosen one disappears', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, peer, root, requests, action } = setup();
    action().click();
    await flush();
    peer.channel.receive(JSON.stringify(TWO_MONITORS));
    fixture.detectChanges();
    fixture.componentInstance['selectMonitor'](3);
    peer.channel.receive(JSON.stringify(MONITOR));
    fixture.detectChanges();
    peer.channel.receive(jpegFrame(1));
    await flush();
    vi.advanceTimersByTime(0);
    expect(requests()[requests().length - 1]['monitor']).toBe(7);
    expect(root.querySelector('.monitors')).toBeNull();
  });

  it('ends the session when a frame arrives while the previous one is still being decoded', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => new Promise(() => undefined)),
    );
    const { peer, open } = setup();
    await open();
    peer.channel.receive(jpegFrame(1));
    await flush();
    peer.channel.receive(jpegFrame(2));
    expect(peer.close).toHaveBeenCalled();
  });

  it('draws the cursor from s.cur as a share of the monitor', async () => {
    const { fixture, peer, root, open } = setup();
    await open();
    peer.channel.receive('{"k":"s.cur","x":960,"y":270}');
    fixture.detectChanges();
    const cursor = root.querySelector<SVGElement>('.cursor')!;
    expect(cursor.style.left).toBe('50%');
    expect(cursor.style.top).toBe('25%');
  });

  it('positions cursor relative to the secondary monitor when selected', async () => {
    const { fixture, peer, root, action } = setup();
    action().click();
    await flush();
    peer.channel.receive(
      JSON.stringify({
        k: 's.mon',
        monitors: [
          { id: 0, width: 1920, height: 1080, primary: true, x: 0, y: 0 },
          { id: 1, width: 1920, height: 1080, primary: false, x: 1920, y: 0 },
        ],
        layout: 0x1234,
      }),
    );
    fixture.detectChanges();
    fixture.componentInstance['selectMonitor'](1);
    fixture.detectChanges();

    peer.channel.receive('{"k":"s.cur","x":2880,"y":540}');
    fixture.detectChanges();

    const cursor = root.querySelector<SVGElement>('.cursor')!;
    expect(cursor).not.toBeNull();
    expect(cursor.style.left).toBe('50%');
    expect(cursor.style.top).toBe('50%');
  });

  it('hides the cursor when it is located outside the selected monitor', async () => {
    const { fixture, peer, root, action } = setup();
    action().click();
    await flush();
    peer.channel.receive(
      JSON.stringify({
        k: 's.mon',
        monitors: [
          { id: 0, width: 1920, height: 1080, primary: true, x: 0, y: 0 },
          { id: 1, width: 1920, height: 1080, primary: false, x: 1920, y: 0 },
        ],
        layout: 0x1234,
      }),
    );
    fixture.detectChanges();
    fixture.componentInstance['selectMonitor'](1);
    fixture.detectChanges();

    peer.channel.receive('{"k":"s.cur","x":960,"y":540}');
    fixture.detectChanges();

    expect(root.querySelector<SVGElement>('.cursor')).toBeNull();

    peer.channel.receive('{"k":"s.cur","x":2400,"y":540}');
    fixture.detectChanges();

    expect(root.querySelector<SVGElement>('.cursor')).not.toBeNull();
  });

  it('calculates cursor position and visibility with negative monitor coordinates', async () => {
    const { fixture, peer, root, action } = setup();
    action().click();
    await flush();
    peer.channel.receive(
      JSON.stringify({
        k: 's.mon',
        monitors: [
          { id: 1, width: 1920, height: 1080, primary: false, x: -1920, y: 0 },
          { id: 0, width: 1920, height: 1080, primary: true, x: 0, y: 0 },
        ],
        layout: 0x5678,
      }),
    );
    fixture.detectChanges();
    fixture.componentInstance['selectMonitor'](1);
    fixture.detectChanges();

    peer.channel.receive('{"k":"s.cur","x":-960,"y":270}');
    fixture.detectChanges();

    const cursor = root.querySelector<SVGElement>('.cursor')!;
    expect(cursor).not.toBeNull();
    expect(cursor.style.left).toBe('50%');
    expect(cursor.style.top).toBe('25%');

    peer.channel.receive('{"k":"s.cur","x":500,"y":500}');
    fixture.detectChanges();

    expect(root.querySelector<SVGElement>('.cursor')).toBeNull();

    fixture.componentInstance['selectMonitor'](0);
    fixture.detectChanges();

    const primaryCursor = root.querySelector<SVGElement>('.cursor')!;
    expect(primaryCursor).not.toBeNull();
    // O jsdom 31 arredonda as porcentagens do estilo para seis casas.
    expect(parseFloat(primaryCursor.style.left)).toBeCloseTo((500 / 1920) * 100, 4);
  });

  it('shows the locked notice without touching the pending request', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, peer, root, requests, open } = setup();
    await open();

    peer.channel.receive('{"k":"s.state","state":"locked"}');
    fixture.detectChanges();
    // No notice for the lock: the loading light stays until the first frame.
    expect(root.querySelector('.notice')).toBeNull();
    expect(root.querySelector('.loading')).not.toBeNull();
    // O estado não responde ao pedido: nenhum segundo `s.get` sai com o primeiro ainda em andamento.
    vi.advanceTimersByTime(1_100);
    expect(requests()).toHaveLength(1);

    peer.channel.receive(jpegFrame(1));
    await flush();
    fixture.detectChanges();
    expect(root.querySelector('.notice')).toBeNull();
    vi.advanceTimersByTime(250);
    expect(requests()).toHaveLength(2);
  });

  it('keeps the locked notice stable, not a failure, when the PC closes the session after locking', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { accountId, fixture, peer, root, open } = setup();
    await open();

    peer.channel.receive('{"k":"s.state","state":"locked"}');
    peer.channel.dispatchEvent(new Event('close'));
    fixture.detectChanges();
    expect(root.querySelector('.notice')).toBeNull();
    expect(root.textContent).not.toContain('Não foi possível');
    // Reopening by itself: the loading light instead of a button or a technical notice.
    expect(root.querySelector('.loading')).not.toBeNull();

    // Before the first automatic reopen nothing changes on screen.
    vi.advanceTimersByTime(LOCKED_RETRY_DELAYS_MS[0] - 1);
    fixture.detectChanges();
    expect(root.querySelector('.notice')).toBeNull();
    expect(root.querySelector('.loading')).not.toBeNull();

    accountId.set('conta-2');
    fixture.detectChanges();
    expect(root.querySelector('.notice')).toBeNull();
  });

  describe('Windows secure desktop (lock screen, UAC or password prompt)', () => {
    /** Reopening by itself: the loading light, with no notice and no button. */
    const expectReopening = (root: HTMLElement) => {
      expect(root.querySelector('.notice')).toBeNull();
      expect(root.querySelector('.loading')).not.toBeNull();
    };

    async function lockedAfterOpen() {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = setup();
      await harness.open();
      harness.peer.channel.receive('{"k":"s.state","state":"locked"}');
      harness.peer.channel.dispatchEvent(new Event('close'));
      harness.fixture.detectChanges();
      return harness;
    }

    it('reopens the screen by itself once the secure desktop goes away', async () => {
      const harness = await lockedAfterOpen();
      const { fixture, root, signaling, createPeer } = harness;
      expectReopening(root);
      const next = new FakeConnection();
      createPeer.mockImplementation(() => next);

      await vi.advanceTimersByTimeAsync(LOCKED_RETRY_DELAYS_MS[0] - 1);
      expect(signaling.offer).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await flush();
      fixture.detectChanges();
      expect(signaling.offer).toHaveBeenCalledTimes(2);
      // The attempt keeps the same loading light instead of flashing a notice.
      expectReopening(root);

      next.channel.receive(JSON.stringify(MONITOR));
      fixture.detectChanges();
      expectReopening(root);
      next.channel.receive(jpegFrame(1));
      await flush();
      fixture.detectChanges();
      expect(root.querySelector('.notice')).toBeNull();
      expect(root.querySelector('button.ask')).toBeNull();
    });

    it('waits longer between attempts while the PC stays on the secure desktop', async () => {
      const harness = await lockedAfterOpen();
      const { signaling, createPeer } = harness;
      const peers: FakeConnection[] = [];
      createPeer.mockImplementation(() => {
        const peer = new FakeConnection();
        peers.push(peer);
        return peer;
      });

      await vi.advanceTimersByTimeAsync(LOCKED_RETRY_DELAYS_MS[0]);
      await flush();
      expect(signaling.offer).toHaveBeenCalledTimes(2);
      peers[0].channel.receive('{"k":"s.state","state":"locked"}');
      peers[0].channel.dispatchEvent(new Event('close'));

      await vi.advanceTimersByTimeAsync(LOCKED_RETRY_DELAYS_MS[1] - 1);
      expect(signaling.offer).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      await flush();
      expect(signaling.offer).toHaveBeenCalledTimes(3);
    });

    it('never gives up: it goes on trying at the longest wait, with only the icon on show', async () => {
      const harness = await lockedAfterOpen();
      const { fixture, root, signaling, createPeer } = harness;
      createPeer.mockImplementation(() => {
        const peer = new FakeConnection();
        // Still on the secure desktop: every attempt is answered as locked and closed.
        peer.setRemoteDescription = async () => {
          peer.channel.dispatchEvent(new Event('open'));
          queueMicrotask(() => {
            peer.channel.receive('{"k":"s.state","state":"locked"}');
            peer.channel.dispatchEvent(new Event('close'));
          });
        };
        return peer;
      });

      await vi.advanceTimersByTimeAsync(LONG_MS + 60_000);
      await flush();
      const attempts = signaling.offer.mock.calls.length;
      await vi.advanceTimersByTimeAsync(LONG_MS);
      await flush();
      expect(signaling.offer.mock.calls.length).toBeGreaterThanOrEqual(
        attempts + Math.floor(LONG_MS / 20_000) - 1,
      );
      fixture.detectChanges();
      expect(harness.icon()).not.toBeNull();
      expect(root.querySelector('.notice')).toBeNull();
    });

    const setVisibility = (state: DocumentVisibilityState) => {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
      document.dispatchEvent(new Event('visibilitychange'));
    };

    it('stops while the page is hidden and tries at once when it comes back', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { fixture, root, peer: first, signaling, createPeer, open } = setup();
      await open(TWO_MONITORS);
      first.channel.receive(jpegFrame(1));
      await flush();
      fixture.detectChanges();
      root.querySelectorAll<HTMLButtonElement>('.monitors button')[0].click();
      first.channel.receive('{"k":"s.state","state":"locked"}');
      first.channel.dispatchEvent(new Event('close'));
      createPeer.mockImplementation(() => {
        const peer = new FakeConnection();
        peer.setRemoteDescription = async () => {
          peer.channel.dispatchEvent(new Event('open'));
          queueMicrotask(() => {
            peer.channel.receive('{"k":"s.state","state":"locked"}');
            peer.channel.dispatchEvent(new Event('close'));
          });
        };
        return peer;
      });
      await vi.advanceTimersByTimeAsync(LONG_MS + 60_000);
      await flush();
      const attempts = signaling.offer.mock.calls.length;

      setVisibility('hidden');
      await vi.advanceTimersByTimeAsync(LONG_MS);
      expect(signaling.offer).toHaveBeenCalledTimes(attempts);

      const next = new FakeConnection();
      createPeer.mockImplementation(() => next);
      setVisibility('visible');
      await vi.advanceTimersByTimeAsync(0);
      await flush();
      expect(signaling.offer).toHaveBeenCalledTimes(attempts + 1);
      next.channel.receive(JSON.stringify(TWO_MONITORS));
      expect(JSON.parse(next.channel.send.mock.calls.at(-1)![0])).toMatchObject({ monitor: 3 });
    });

    it('keeps the chosen monitor when the page comes back while still locked', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { fixture, root, peer, createPeer, open } = setup();
      await open(TWO_MONITORS);
      peer.channel.receive(jpegFrame(1));
      await flush();
      fixture.detectChanges();
      root.querySelectorAll<HTMLButtonElement>('.monitors button')[0].click();
      peer.channel.receive('{"k":"s.state","state":"locked"}');
      peer.channel.dispatchEvent(new Event('close'));
      fixture.detectChanges();
      const next = new FakeConnection();
      createPeer.mockImplementation(() => next);

      setVisibility('hidden');
      setVisibility('visible');
      await vi.advanceTimersByTimeAsync(LOCKED_RETRY_DELAYS_MS[0]);
      await flush();
      next.channel.receive(JSON.stringify(TWO_MONITORS));

      expect(JSON.parse(next.channel.send.mock.calls.at(-1)![0])).toMatchObject({
        k: 's.get',
        monitor: 3,
      });
    });

    it('tries at once when the direct channel that went away with the lock is back', async () => {
      const harness = await lockedAfterOpen();
      const { fixture, parent, signaling } = harness;
      parent.set(null);
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(LONG_MS);
      fixture.detectChanges();
      expect(signaling.offer).toHaveBeenCalledTimes(1);

      parent.set('sessao-pc-2');
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(0);
      await flush();
      expect(signaling.offer).toHaveBeenCalledTimes(2);
    });

    it('cancels the recovery when the page is left after coming back', async () => {
      const harness = await lockedAfterOpen();
      const { signaling } = harness;

      setVisibility('hidden');
      setVisibility('visible');
      window.dispatchEvent(new Event('pagehide'));
      setVisibility('hidden');
      setVisibility('visible');
      await vi.advanceTimersByTimeAsync(LONG_MS);

      expect(signaling.offer).toHaveBeenCalledTimes(1);
    });

    it('does not reopen after the owner stopped sharing on the PC', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { peer, signaling, open } = setup();
      await open();
      peer.channel.receive('{"k":"s.state","state":"stopped"}');
      peer.channel.dispatchEvent(new Event('close'));

      await vi.advanceTimersByTimeAsync(LONG_MS);
      expect(signaling.offer).toHaveBeenCalledTimes(1);
    });

    it('stops trying when the screen is stopped during an automatic attempt', async () => {
      const harness = await lockedAfterOpen();
      const { signaling, createPeer, stop } = harness;
      createPeer.mockImplementation(() => new FakeConnection());

      await vi.advanceTimersByTimeAsync(LOCKED_RETRY_DELAYS_MS[0]);
      await flush();
      stop();

      await vi.advanceTimersByTimeAsync(LONG_MS);
      expect(signaling.offer).toHaveBeenCalledTimes(2);
    });
  });

  it('respects a stop made at the PC: only the icon, no new session by itself, and a tap asks again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, peer, root, action, icon, status, signaling, open } = setup();
    fixture.componentRef.setInput('warm', true);
    await open();

    peer.channel.receive('{"k":"s.state","state":"stopped"}');
    peer.channel.dispatchEvent(new Event('close'));
    fixture.detectChanges();
    expect(root.querySelector('.note')).toBeNull();
    expect(icon()).not.toBeNull();
    expect(status()).toContain('encerrada no PC');
    expect(signaling.close).toHaveBeenCalledWith('sessao-tela', true);

    // A renovação automática não sai depois da parada.
    vi.advanceTimersByTime(LONG_MS);
    window.dispatchEvent(new Event('online'));
    fixture.detectChanges();
    await flush();
    expect(signaling.offer).toHaveBeenCalledTimes(1);

    // Pedir de novo é uma visualização nova, sem o aviso antigo.
    action().click();
    await flush();
    fixture.detectChanges();
    expect(signaling.offer).toHaveBeenCalledTimes(2);
    expect(status()).not.toContain('encerrada no PC');
  });

  it('treats a renewal that the PC tray already stopped as stopped, even before any monitor list', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, peer, action, status, signaling } = setup();
    action().click();
    await flush();

    // A renovação de uma visualização parada só traz o aviso, sem `s.mon`, e o PC fecha a sessão.
    peer.channel.receive('{"k":"s.state","state":"stopped"}');
    fixture.detectChanges();
    expect(status()).toContain('encerrada no PC');
    vi.advanceTimersByTime(30_000);
    await flush();
    fixture.detectChanges();
    expect(status()).toContain('encerrada no PC');
    expect(signaling.offer).toHaveBeenCalledTimes(1);
  });

  it('still fails when the session closes without a locked state', async () => {
    const { fixture, peer, root, open } = setup();
    await open();
    peer.channel.dispatchEvent(new Event('close'));
    fixture.detectChanges();
    expect(fixture.componentInstance['phase']()).toBe('failed');
    expect(root.querySelector('.note')).toBeNull();
  });

  it('treats the pending request as lost when the monitor in use disappears from s.mon', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, peer, requests, action } = setup();
    action().click();
    await flush();
    peer.channel.receive(JSON.stringify(TWO_MONITORS));
    fixture.detectChanges();
    expect(requests().map((r) => r['monitor'])).toEqual([7]);

    // O monitor 7 sumiu: o PC descarta o pedido sem responder e o cliente não espera por ele.
    peer.channel.receive(
      JSON.stringify({
        k: 's.mon',
        monitors: [{ id: 3, width: 1280, height: 1024, primary: true }],
      }),
    );
    expect(requests().map((r) => r['monitor'])).toEqual([7, 3]);
    expect(requests()[1]['reset']).toBe(true);

    peer.channel.receive(jpegFrame(1));
    await flush();
    fixture.detectChanges();
    vi.advanceTimersByTime(9_000);
    expect(requests().length).toBeGreaterThanOrEqual(2);
    expect(peer.close).not.toHaveBeenCalled();
  });

  it.each([
    {
      outcome: 'keeps the selected secondary monitor',
      announcement: {
        ...TWO_MONITORS,
        monitors: [TWO_MONITORS.monitors[1], { ...TWO_MONITORS.monitors[0], width: 1024 }],
      },
      expectedMonitor: 3,
      expectedWidth: 1024,
    },
    {
      outcome: 'falls back to the primary monitor when the selected one is gone',
      announcement: {
        ...MONITOR,
        monitors: [{ id: 5, width: 1024, height: 768, primary: false }, ...MONITOR.monitors],
      },
      expectedMonitor: 7,
      expectedWidth: 1280,
    },
  ])('reopens the session before the 90 s limit and $outcome', async (scenario) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, peer, createPeer, root, signaling, action, requests } = setup();
    const renewedPeer = new FakeConnection();
    createPeer.mockReturnValueOnce(peer).mockReturnValueOnce(renewedPeer);
    action().click();
    await flush();
    peer.channel.receive(JSON.stringify(TWO_MONITORS));
    fixture.detectChanges();
    fixture.componentInstance['selectMonitor'](3);

    // O PC responde aos pedidos até a renovação automática aos 75 s.
    for (let second = 0; second < 74; second++) {
      vi.advanceTimersByTime(1_000);
      peer.channel.receive(jpegFrame(second));
      await flush();
    }
    expect(requests().at(-1)?.['monitor']).toBe(3);
    expect(signaling.offer).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    await flush(60);
    fixture.detectChanges();
    // A sessão em uso só fecha depois de a nova pintar.
    expect(signaling.close).not.toHaveBeenCalled();
    expect(signaling.offer).toHaveBeenCalledTimes(2);
    expect(root.textContent).not.toContain('Não foi possível');
    expect(requests(renewedPeer)).toHaveLength(0);

    renewedPeer.channel.receive(JSON.stringify(scenario.announcement));
    fixture.detectChanges();
    expect(requests(renewedPeer)).toEqual([
      expect.objectContaining({ monitor: scenario.expectedMonitor, width: scenario.expectedWidth }),
    ]);
    expect(root.querySelector('.notice')).toBeNull();
  });

  it('counts the 75 s renewal from the accepted offer, not from the first s.mon', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { peer, signaling, action } = setup();
    action().click();
    await flush();
    // O primeiro s.mon demora 18 s (dentro dos 20 s de espera inicial).
    vi.advanceTimersByTime(18_000);
    peer.channel.receive(JSON.stringify(MONITOR));
    for (let second = 18; second < 74; second++) {
      vi.advanceTimersByTime(1_000);
      peer.channel.receive(jpegFrame(second));
      await flush();
    }
    expect(signaling.offer).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    await flush(60);
    expect(signaling.offer).toHaveBeenCalledTimes(2);
  });

  it('judges a lost request by the requested monitor, not the selected one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, peer, requests, action } = setup();
    action().click();
    await flush();
    peer.channel.receive(JSON.stringify(TWO_MONITORS));
    fixture.detectChanges();
    expect(requests().map((r) => r['monitor'])).toEqual([7]);

    // Pedido pendente do monitor 7; o usuário escolhe o 3, que some: o pedido do 7 continua valendo.
    fixture.componentInstance['selectMonitor'](3);
    peer.channel.receive(
      JSON.stringify({
        k: 's.mon',
        monitors: [{ id: 7, width: 1920, height: 1080, primary: true }],
      }),
    );
    expect(requests()).toHaveLength(1);
    peer.channel.receive(jpegFrame(1));
    await flush();
    vi.advanceTimersByTime(0);
    expect(requests().map((r) => r['monitor'])).toEqual([7, 7]);
  });

  it('drops the pending request when the requested monitor disappears even if another is selected', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, peer, requests, action } = setup();
    action().click();
    await flush();
    peer.channel.receive(JSON.stringify(TWO_MONITORS));
    fixture.detectChanges();

    // Pedido pendente do monitor 7; o usuário escolhe o 3 e o 7 some: o PC descartou o pedido, que é dado como perdido.
    fixture.componentInstance['selectMonitor'](3);
    peer.channel.receive(
      JSON.stringify({
        k: 's.mon',
        monitors: [{ id: 3, width: 1280, height: 1024, primary: true }],
      }),
    );
    expect(requests().map((r) => r['monitor'])).toEqual([7, 3]);
    expect(requests()[1]['reset']).toBe(true);
  });

  it('does not reopen after the screen was stopped', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { signaling, stop, open } = setup();
    await open();
    stop();
    vi.advanceTimersByTime(120_000);
    await flush();
    expect(signaling.offer).toHaveBeenCalledTimes(1);
  });

  it('refuses an image whose size differs from the frame header', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 8000, height: 6000, close: vi.fn() })),
    );
    const { fixture, peer, open } = setup();
    await open();
    peer.channel.receive(jpegFrame(1));
    await flush();
    fixture.detectChanges();
    expect(drawImage).not.toHaveBeenCalled();
    expect(fixture.componentInstance['phase']()).toBe('failed');
  });

  it('recusa dimensões divergentes no SOF antes de chamar o decodificador', async () => {
    const { fixture, peer, open } = setup();
    await open();
    peer.channel.receive(jpegFrame(1, { jpegWidth: 641 }));
    await flush();
    fixture.detectChanges();
    expect(createImageBitmap).not.toHaveBeenCalled();
    expect(fixture.componentInstance['phase']()).toBe('failed');
  });

  it.each([
    { monitorWidth: 1920, monitorHeight: 1081, width: 1280, height: 722 },
    { monitorWidth: 100, monitorHeight: 400, width: 101, height: 400 },
    { monitorWidth: 100, monitorHeight: 400, width: 100, height: 401 },
  ])(
    'rejects $width × $height before decoding for a $monitorWidth × $monitorHeight monitor',
    async ({ monitorWidth, monitorHeight, width, height }) => {
      const { fixture, peer, action } = setup();
      action().click();
      await flush();
      peer.channel.receive(
        JSON.stringify({
          ...MONITOR,
          monitors: [{ ...MONITOR.monitors[0], width: monitorWidth, height: monitorHeight }],
        }),
      );
      fixture.detectChanges();
      peer.channel.receive(jpegFrame(1, { width, height }));
      await flush();
      fixture.detectChanges();

      expect(createImageBitmap).not.toHaveBeenCalled();
      expect(drawImage).not.toHaveBeenCalled();
      expect(fixture.componentInstance['phase']()).toBe('failed');
    },
  );

  it('decodes and paints a frame at the rounded height limit of the requested width', async () => {
    const width = 1280;
    const height = 721;
    const bitmap = { width, height, close: vi.fn() };
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => bitmap),
    );
    const { fixture, peer, root, action } = setup();
    action().click();
    await flush();
    peer.channel.receive(
      JSON.stringify({
        ...MONITOR,
        monitors: [{ ...MONITOR.monitors[0], height: 1081 }],
      }),
    );
    fixture.detectChanges();
    peer.channel.receive(jpegFrame(1, { width, height }));
    await flush();

    expect(createImageBitmap).toHaveBeenCalledTimes(1);
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0);
    expect(root.querySelector('.notice')).toBeNull();
  });

  it('shows the elevated window notice', async () => {
    const { fixture, peer, root, open } = setup();
    await open();
    peer.channel.receive('{"k":"s.state","state":"elevated"}');
    fixture.detectChanges();
    // Nothing is written because the image did not open yet.
    expect(root.querySelector('.note')).toBeNull();
    peer.channel.receive(jpegFrame(1));
    await flush();
    fixture.detectChanges();
    expect(root.querySelector('.notice')?.textContent).toContain('administrador');
  });

  it('stops pulling and closes the session when the page is hidden, with no grace', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, peer, signaling, requests, open } = setup();
    fixture.componentRef.setInput('hiddenGraceMs', 0);
    await open();

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(peer.channel.close).toHaveBeenCalled();
    expect(peer.close).toHaveBeenCalled();
    expect(signaling.close).toHaveBeenCalledWith('sessao-tela', true);

    peer.channel.receive(jpegFrame(1));
    await flush();
    vi.advanceTimersByTime(5_000);
    expect(requests()).toHaveLength(1);
  });

  it('keeps the loading light until the first frame arrives, not just the monitor list', async () => {
    const { root, peer, fixture, open } = setup();
    await open();
    expect(root.querySelector('.loading')).not.toBeNull();
    peer.channel.receive(jpegFrame(1));
    await flush();
    fixture.detectChanges();
    expect(root.querySelector('button.ask')).toBeNull();
  });

  describe('the area without an image', () => {
    it('shows only the light at first, and the icon when the image takes longer than openingPatienceMs', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { root, fixture, parent, peer, createPeer, action, icon, status } = setup({
        connected: false,
      });
      fixture.componentRef.setInput('warm', true);
      fixture.detectChanges();
      vi.advanceTimersByTime(3_999);
      fixture.detectChanges();
      expect(icon()).toBeNull();
      expect(root.querySelector('.ui-sweep.sweep')).not.toBeNull();
      expect(status()).toBe('Abrindo a tela do PC');

      vi.advanceTimersByTime(1);
      fixture.detectChanges();
      expect(icon()).not.toBeNull();
      expect(action().getAttribute('aria-label')).toBe('Tentar abrir a tela do PC');
      expect(status()).toContain('continua tentando');
      // Nothing to read and nothing else to press.
      expect(root.querySelector('.frame')!.textContent.trim()).toBe('');
      expect(root.querySelectorAll('.shell button')).toHaveLength(1);
      expect(root.querySelector('.note')).toBeNull();

      parent.set('sessao-pc');
      fixture.detectChanges();
      await flush();
      expect(createPeer).toHaveBeenCalledOnce();
      peer.channel.receive(JSON.stringify(MONITOR));
      peer.channel.receive(jpegFrame(1));
      await flush();
      fixture.detectChanges();
      expect(root.querySelector('.loading')).toBeNull();
      expect(status()).toBe('');
    });

    it('a quick opening never shows the icon', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { fixture, peer, icon, open } = setup();
      await open();
      vi.advanceTimersByTime(3_000);
      fixture.detectChanges();
      expect(icon()).toBeNull();
      peer.channel.receive(jpegFrame(1));
      await flush();
      vi.advanceTimersByTime(3_000);
      fixture.detectChanges();
      expect(icon()).toBeNull();
    });

    it('a tap replaces the attempt that does not answer, at once and with the wait back to the start', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = setup();
      const { fixture, signaling, action } = harness;
      signaling.offer.mockRejectedValue(new HttpErrorResponse({ status: 503 }));
      fixture.componentRef.setInput('warm', true);
      fixture.componentRef.setInput('reconnectDelaysMs', [1_000, 15_000]);
      const step = async (ms: number) => {
        vi.advanceTimersByTime(ms);
        fixture.detectChanges();
        await flush(60);
      };
      await step(0);
      await step(1_000);
      expect(signaling.offer).toHaveBeenCalledTimes(2);
      await step(5_000);
      expect(signaling.offer).toHaveBeenCalledTimes(2);

      action().click();
      await flush(60);
      expect(signaling.offer).toHaveBeenCalledTimes(3);
      await step(1_000);
      expect(signaling.offer).toHaveBeenCalledTimes(4);
    });

    it('a tap with the channel away asks for the channel now', () => {
      const { action, direct } = setup({ connected: false });
      action().click();
      expect(direct.retryNow).toHaveBeenCalledOnce();
    });

    it('a tap gives a whole lap of the light even when the image comes at once', async () => {
      const { root, fixture, peer, action } = setup();
      const light = () => root.querySelector<HTMLElement>('.loading .edge .ui-sweep');
      action().click();
      await flush();
      peer.channel.receive(JSON.stringify(MONITOR));
      peer.channel.receive(jpegFrame(1));
      await flush();
      fixture.detectChanges();
      expect(action()).toBeNull();
      expect(light()!.classList).toContain('sweep');

      const event = new Event('animationend');
      Object.defineProperty(event, 'animationName', { value: 'ring-sweep-out' });
      light()!.dispatchEvent(event);
      fixture.detectChanges();
      expect(light()).toBeNull();
    });
  });

  it('rests the loading light for sweepGapMs after each lap and then starts the next lap', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { root, fixture, open } = setup();
    fixture.componentRef.setInput('sweepGapMs', 250);
    await open();
    const light = () => root.querySelector<HTMLElement>('.loading .edge .ui-sweep')!;
    const lapEnd = (name: string) => {
      const event = new Event('animationend');
      Object.defineProperty(event, 'animationName', { value: name });
      light().dispatchEvent(event);
      fixture.detectChanges();
    };
    expect(light().classList).toContain('sweep');
    // The fade-in phase ending is not the end of a lap.
    lapEnd('ring-sweep-in');
    expect(light().classList).toContain('sweep');
    lapEnd('ring-sweep-out');
    expect(light().classList).not.toContain('sweep');
    vi.advanceTimersByTime(249);
    fixture.detectChanges();
    expect(light().classList).not.toContain('sweep');
    vi.advanceTimersByTime(1);
    fixture.detectChanges();
    expect(light().classList).toContain('sweep');
  });

  it('fills the free height on show with the keys open or closed; only the closed arrow needs room', () => {
    const { root, fixture } = setup();
    const shell = () => root.querySelector('.shell')!.classList;
    fixture.componentRef.setInput('warm', true);
    fixture.detectChanges();
    expect(shell()).toContain('grow');
    expect(shell()).not.toContain('under-arrow');
    fixture.componentRef.setInput('grow', true);
    fixture.detectChanges();
    expect(shell()).toContain('under-arrow');
    // Lying sideways the image has its own fit.
    fixture.componentRef.setInput('grow', false);
    fixture.componentRef.setInput('fit', true);
    fixture.detectChanges();
    expect(shell()).not.toContain('grow');
  });

  it('grows the screen area only when the host asks for it', () => {
    const { root, fixture } = setup();
    const shell = () => root.querySelector('.shell')!;
    expect(shell().classList).not.toContain('grow');
    fixture.componentRef.setInput('grow', true);
    fixture.detectChanges();
    expect(shell().classList).toContain('grow');
  });

  it('reopens after the background even when the direct channel is still reconnecting at that moment', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, createPeer, parent, open } = setup();
    fixture.componentRef.setInput('hiddenGraceMs', 0);
    await open();
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    parent.set(null);
    fixture.detectChanges();
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(createPeer).toHaveBeenCalledOnce();

    parent.set('sessao-pc');
    fixture.detectChanges();
    await flush();
    expect(createPeer).toHaveBeenCalledTimes(2);
  });

  it('does not reopen after the background once the latency probe stopped it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, createPeer, parent, open } = setup();
    await open();
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    parent.set(null);
    fixture.detectChanges();
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    // While it waits to reopen, the owner's latency probe takes the screen. Once stopped, neither the channel coming back nor
    // the probe ending reopens it.
    fixture.detectChanges();
    const lease = TestBed.inject(PcScreenProbeLease);
    lease.begin();
    fixture.detectChanges();
    parent.set('sessao-pc');
    fixture.detectChanges();
    await flush();
    lease.end();
    fixture.detectChanges();
    await flush();
    expect(createPeer).toHaveBeenCalledOnce();
  });

  it('stops pulling and closes the session when the page is destroyed', async () => {
    const { fixture, peer, signaling, open } = setup();
    await open();
    fixture.destroy();
    expect(peer.close).toHaveBeenCalled();
    expect(signaling.close).toHaveBeenCalledWith('sessao-tela', true);
  });

  it('closes the screen when the permission is lost', async () => {
    const { fixture, allowed, peer, open } = setup();
    await open();
    allowed.set(false);
    fixture.detectChanges();
    expect(peer.close).toHaveBeenCalled();
  });

  it('fails, with nothing written, when the PC does not answer in time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fixture, root, open } = setup();
    await open();
    vi.advanceTimersByTime(10_500);
    fixture.detectChanges();
    expect(fixture.componentInstance['phase']()).toBe('failed');
    expect(root.querySelector('.note')).toBeNull();
  });

  describe('failure causes', () => {
    type Harness = ReturnType<typeof setup>;

    const codes = ({ telemetry }: Harness) => telemetry.record.mock.calls.map(([e]) => e.code);
    const notice = ({ fixture, root }: Harness) => {
      fixture.detectChanges();
      return root.querySelector('.notice')?.textContent ?? '';
    };
    function connection({ peer }: Harness, state: RTCPeerConnectionState): void {
      peer.connectionState = state;
      peer.dispatchEvent(new Event('connectionstatechange'));
    }
    async function click(harness: Harness): Promise<void> {
      harness.action().click();
      await flush();
    }

    function expectFailure(
      harness: Harness,
      code: string,
      transport: 'cloud' | 'direct' = 'direct',
    ): void {
      expect(harness.telemetry.record.mock.calls).toEqual([
        [{ kind: 'command-failure', module: 'pc', code, transport }],
      ]);
      expect(safeCode(code)).toBe(code);
      // The cause goes to the telemetry; on the page only the icon says it.
      expect(notice(harness)).toBe('');
      expect(harness.icon()).not.toBeNull();
    }

    it.each<[string, (h: Harness) => void]>([
      ['screen.channel-closed', (h) => emit(h, 'close')],
      ['screen.channel-error', (h) => emit(h, 'error')],
      ['screen.connection-failed', (h) => connection(h, 'failed')],
      ['screen.invalid-message', (h) => h.peer.channel.receive('SEGREDO')],
      [
        'screen.direct-lost',
        (h) => {
          h.parent.set(null);
          h.fixture.detectChanges();
        },
      ],
    ])('reports %s once for the active session', async (code, breakIt) => {
      const harness = setup();
      await harness.open();
      breakIt(harness);
      emit(harness, 'error');
      emit(harness, 'close');
      connection(harness, 'failed');

      expectFailure(harness, code);
    });

    it.each([
      ['device-pending', 'Para ver a tela, aprove este aparelho no PC.'],
      [
        'device-unknown',
        'O PC ainda não reconheceu este aparelho. Toque na tela para tentar de novo.',
      ],
    ] as const)(
      'says what to do when the reopen after a drop is refused as %s',
      async (kind, text) => {
        const harness = setup();
        await harness.open();
        harness.parent.set(null);
        harness.fixture.detectChanges();
        harness.direct.pcOfferRefusal.set(kind);
        harness.direct.pcOpenFailure.set(kind);

        expect(notice(harness)).toContain(text);
        harness.fixture.detectChanges();
        harness.action().click();
        expect(harness.store.requestApproval).toHaveBeenCalledTimes(1);
        expect(codes(harness)).toEqual(['screen.direct-lost']);
      },
    );

    it('says what to do when the screen channel drops before the refused reopen', async () => {
      const harness = setup();
      await harness.open();
      emit(harness, 'close');
      harness.parent.set(null);
      harness.fixture.detectChanges();
      harness.direct.pcOfferRefusal.set('device-pending');
      harness.direct.pcOpenFailure.set('device-pending');

      expect(notice(harness)).toContain('Para ver a tela, aprove este aparelho no PC.');
      expect(codes(harness)).toEqual(['screen.channel-closed']);
    });

    it.each([
      ['stopped', 'device-pending', 'aprove este aparelho no PC'],
      ['stopped', 'device-unknown', 'ainda não reconheceu este aparelho'],
      ['locked', 'device-pending', 'aprove este aparelho no PC'],
      ['locked', 'device-unknown', 'ainda não reconheceu este aparelho'],
    ] as const)(
      'a tap asks for the approval when %s and the reopen is refused as %s',
      async (state, kind, text) => {
        const harness = setup();
        await harness.open();
        harness.peer.channel.receive(JSON.stringify({ k: 's.state', state }));
        emit(harness, 'close');
        harness.parent.set(null);
        harness.direct.pcOfferRefusal.set(kind);
        harness.direct.pcOpenFailure.set(kind);

        expect(notice(harness)).toContain(text);
        harness.action().click();
        expect(harness.store.requestApproval).toHaveBeenCalledTimes(1);
      },
    );

    function emit({ peer }: Harness, type: 'close' | 'error'): void {
      peer.channel.dispatchEvent(new Event(type));
    }

    it('reports the permission lost while the screen is open', async () => {
      const harness = setup();
      await harness.open();
      harness.allowed.set(false);
      harness.fixture.detectChanges();
      expect(codes(harness)).toEqual(['screen.access-lost']);
    });

    it.each<[string, number]>([
      ['screen.start-timeout', 20_000],
      ['screen.frame-timeout', 10_000],
    ])('reports %s', async (code, wait) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = setup();
      if (code === 'screen.frame-timeout') await harness.open();
      else await click(harness);
      vi.advanceTimersByTime(wait + 500);
      expectFailure(harness, code);
    });

    it('reports a frame that cannot be drawn without the decoder message', async () => {
      vi.mocked(createImageBitmap).mockRejectedValueOnce(new Error('SEGREDO'));
      const harness = setup();
      await harness.open();
      harness.peer.channel.receive(jpegFrame(1));
      await flush();
      expectFailure(harness, 'screen.frame-paint');
    });

    it.each<[string, string, (h: Harness) => void]>([
      [
        'screen.setup',
        'factory',
        (h) =>
          h.createPeer.mockImplementationOnce(() => {
            throw new Error('SEGREDO');
          }),
      ],
      [
        'screen.local-offer',
        'offer creation',
        (h) => vi.spyOn(h.peer, 'createOffer').mockRejectedValueOnce(new Error('SEGREDO')),
      ],
      [
        'screen.scope-missing',
        'granted scopes',
        (h) =>
          h.signaling.offer.mockResolvedValueOnce({
            sessionId: 'sessao-tela',
            sdp: 'RESPOSTA',
            token: 'autorizacao-tela',
            scopes: ['pc'],
          }),
      ],
      [
        'screen.remote-answer',
        'remote answer',
        (h) => vi.spyOn(h.peer, 'setRemoteDescription').mockRejectedValueOnce(new Error('SEGREDO')),
      ],
      [
        'screen.auth-send',
        'authorization',
        (h) =>
          h.peer.channel.send.mockImplementationOnce(() => {
            throw new Error('SEGREDO');
          }),
      ],
    ])('reports %s when the %s step fails', async (code, _step, arrange) => {
      const harness = setup();
      arrange(harness);
      await click(harness);
      expectFailure(harness, code);
    });

    it('reports a frame request that cannot be sent', async () => {
      const harness = setup();
      await click(harness);
      harness.peer.channel.send.mockImplementationOnce(() => {
        throw new Error('SEGREDO');
      });
      harness.peer.channel.receive(JSON.stringify(MONITOR));
      expectFailure(harness, 'screen.request-send');
    });

    it.each<[string, number]>([
      ['screen.offer-offline', 503],
      ['screen.offer-network', 0],
    ])('reports %s when the offer request fails', async (code, status) => {
      const harness = setup();
      harness.signaling.offer.mockRejectedValueOnce(
        new HttpErrorResponse({ status, error: { detail: 'SEGREDO' } }),
      );
      await click(harness);
      expectFailure(harness, code, 'cloud');
    });

    it.each<[string, string]>([
      ['pc-direct-forbidden', 'screen.forbidden'],
      ['pc-device-pending', 'screen.device-pending'],
      ['pc-device-denied', 'screen.device-denied'],
      ['pc-device-unknown', 'screen.device-unknown'],
    ])('reports the known refusal %s', async (kind, code) => {
      const harness = setup();
      harness.signaling.offer.mockRejectedValueOnce(
        new HttpErrorResponse({
          status: 403,
          error: { type: `https://uniover.dev/problems/${kind}`, title: 'recusada', status: 403 },
        }),
      );
      await click(harness);
      expect(harness.telemetry.record.mock.calls).toEqual([
        [{ kind: 'command-failure', module: 'pc', code, transport: 'cloud' }],
      ]);
      expect(safeCode(code)).toBe(code);
    });

    it('counts each new session that fails', async () => {
      const harness = setup();
      harness.signaling.offer.mockRejectedValue(new HttpErrorResponse({ status: 0 }));
      await click(harness);
      await click(harness);
      expect(codes(harness)).toEqual(['screen.offer-network', 'screen.offer-network']);
    });

    it('ignores an offer that fails after the screen was stopped', async () => {
      const harness = setup();
      let reject!: (error: unknown) => void;
      harness.signaling.offer.mockReturnValueOnce(
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
      );
      await click(harness);
      harness.stop();
      reject(new HttpErrorResponse({ status: 503 }));
      await flush();
      expect(harness.telemetry.record).not.toHaveBeenCalled();
      expect(notice(harness)).toBe('');
    });

    it.each<[string, (h: Harness) => void]>([
      ['the screen is stopped', (h) => h.stop()],
      ['the page is destroyed', (h) => h.fixture.destroy()],
      ['the page is left', () => window.dispatchEvent(new Event('pagehide'))],
      [
        'the page is hidden',
        () => {
          vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
          document.dispatchEvent(new Event('visibilitychange'));
        },
      ],
      [
        'the account changes',
        (h) => {
          h.accountId.set('conta-2');
          h.parent.set(null);
          h.fixture.detectChanges();
        },
      ],
      [
        'the PC closes a locked session',
        (h) => h.peer.channel.receive('{"k":"s.state","state":"locked"}'),
      ],
    ])('reports nothing when %s', async (_name, end) => {
      const harness = setup();
      await harness.open();
      end(harness);
      emit(harness, 'error');
      emit(harness, 'close');
      connection(harness, 'failed');
      expect(harness.telemetry.record).not.toHaveBeenCalled();
    });

    it('reports nothing on the scheduled renewal', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const harness = setup();
      await harness.open();
      for (let elapsed = 0; elapsed < 75_000; elapsed += 5_000) {
        harness.peer.channel.receive(jpegFrame(1));
        await flush();
        vi.advanceTimersByTime(5_000);
      }
      await flush();
      expect(harness.createPeer).toHaveBeenCalledTimes(2);
      expect(harness.telemetry.record).not.toHaveBeenCalled();
    });

    it('stays live through a transient disconnected state and keeps drawing', async () => {
      const harness = setup();
      await harness.open();
      connection(harness, 'disconnected');
      expect(harness.peer.close).not.toHaveBeenCalled();
      connection(harness, 'connected');
      harness.peer.channel.receive(jpegFrame(1));
      await flush();

      expect(drawImage).toHaveBeenCalledTimes(1);
      expect(notice(harness)).toBe('');
      expect(harness.fixture.componentInstance['phase']()).toBe('live');
      expect(harness.telemetry.record).not.toHaveBeenCalled();
    });
  });

  describe('offer refused by the API', () => {
    function refusal(status: number, kind: string): HttpErrorResponse {
      return new HttpErrorResponse({
        status,
        error: { type: `https://uniover.dev/problems/${kind}`, title: 'recusada', status },
      });
    }

    async function openRefused(error: unknown) {
      const harness = setup();
      harness.signaling.offer.mockRejectedValueOnce(error);
      harness.action().click();
      await flush();
      harness.fixture.detectChanges();
      return harness;
    }

    const notice = (root: HTMLElement) => root.querySelector('.notice')?.textContent ?? '';

    it('says the server did not release the screen on pc-direct-forbidden', async () => {
      const { root, peer } = await openRefused(refusal(403, 'pc-direct-forbidden'));
      expect(notice(root)).toContain('O servidor não liberou a visualização da tela');
      expect(peer.close).toHaveBeenCalled();
    });

    it.each([
      ['pc-device-denied', 'O PC não permitiu este aparelho'],
      ['pc-device-pending', 'Para ver a tela, aprove este aparelho no PC.'],
      [
        'pc-device-unknown',
        'O PC ainda não reconheceu este aparelho. Toque na tela para tentar de novo.',
      ],
      ['forbidden', 'O servidor não liberou a visualização da tela'],
    ])('explains the device approval state on %s', async (kind, text) => {
      const { root } = await openRefused(refusal(403, kind));
      expect(notice(root)).toContain(text);
    });

    it('clears a screen offer refusal when switching accounts', async () => {
      const { accountId, fixture, parent, root } = await openRefused(
        refusal(403, 'pc-direct-forbidden'),
      );
      accountId.set('conta-2');
      parent.set(null);
      fixture.detectChanges();
      expect(notice(root)).toBe('');
      expect(root.textContent).not.toContain('rede local');
    });

    it.each([
      ['a 409 revoked', refusal(409, 'pc-direct-revoked')],
      ['a 503', refusal(503, 'agent-offline')],
      ['a network error', new HttpErrorResponse({ status: 0 })],
      ['a non-HTTP error', new Error('falhou')],
    ])('writes nothing on %s', async (_name, error) => {
      const { root, icon } = await openRefused(error);
      expect(notice(root)).toBe('');
      expect(icon()).not.toBeNull();
    });

    it('clears the refusal when the screen is opened again and fails for another reason', async () => {
      const { fixture, root, signaling, action } = await openRefused(
        refusal(403, 'pc-direct-forbidden'),
      );
      signaling.offer.mockRejectedValueOnce(refusal(503, 'agent-offline'));
      action().click();
      await flush();
      fixture.detectChanges();
      expect(notice(root)).toBe('');
    });
  });

  describe('touch on the image', () => {
    /** Dá ao quadro o tamanho de 400 x 225 na tela (o jsdom não mede nada) e devolve o disparo de dedos. */
    function stageOf(root: HTMLElement) {
      const stage = root.querySelector<HTMLElement>('.stage')!;
      const size = (width: number, height: number) => {
        Object.defineProperty(stage, 'clientWidth', { value: width, configurable: true });
        Object.defineProperty(stage, 'clientHeight', { value: height, configurable: true });
      };
      size(400, 225);
      stage.getBoundingClientRect = () => ({ left: 10, top: 20 }) as DOMRect;
      // O jsdom recusa capturar um ponteiro que não está ativo; os dedos aqui são sintéticos.
      stage.closest<HTMLElement>('.frame')!.setPointerCapture = () => undefined;
      const fire = (type: string, x: number, y: number, pointer = 1) => {
        const event = new MouseEvent(type, { clientX: 10 + x, clientY: 20 + y, bubbles: true });
        Object.defineProperty(event, 'pointerId', { value: pointer });
        stage.dispatchEvent(event);
      };
      return { stage, fire, size };
    }

    async function touching() {
      const kit = setup();
      kit.touchOn.set(true);
      await kit.open();
      // O primeiro quadro desenhado é o que mostra a imagem (e a barra de toque).
      kit.peer.channel.receive(jpegFrame(1));
      await flush();
      kit.fixture.detectChanges();
      return { ...kit, ...stageOf(kit.root) };
    }

    beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));

    describe('the Mouse/Screen switch', () => {
      const backMs = () => TestBed.inject(PC_SWITCH_AWAY).backMs;
      const away = () => TestBed.inject(PcSwitchAway).away();
      const touchpad = (root: HTMLElement) =>
        root.querySelector<HTMLButtonElement>('.corner .mouse')!.click();

      it('never moves in direct touch, with one finger or two', async () => {
        const { fire, fixture } = await touching();
        expect(fixture.componentInstance.padOn()).toBe(false);
        fire('pointerdown', 200, 100);
        fire('pointermove', 260, 100);
        fire('pointerdown', 100, 100, 2);
        fire('pointermove', 260, 160);
        fire('pointermove', 100, 160, 2);
        expect(away()).toBe(false);
      });

      it('steps aside for a movement on the touchpad, and comes back after the wait', async () => {
        const { fire, fixture, root } = await touching();
        touchpad(root);
        expect(fixture.componentInstance.padOn()).toBe(true);
        fire('pointerdown', 200, 100);
        fire('pointermove', 203, 100);
        expect(away()).toBe(false);
        fire('pointermove', 240, 100);
        expect(away()).toBe(true);
        fire('pointerup', 240, 100);
        vi.advanceTimersByTime(backMs() - 1);
        expect(away()).toBe(true);
        vi.advanceTimersByTime(1);
        expect(away()).toBe(false);
      });

      it('comes back after the wait when the system takes the touch', async () => {
        const { fire, root } = await touching();
        touchpad(root);
        fire('pointerdown', 200, 100);
        fire('pointermove', 240, 100);
        fire('pointercancel', 240, 100);
        vi.advanceTimersByTime(backMs());
        expect(away()).toBe(false);
      });

      it('is needed over a sheet and in full screen, and not by the phone that types', async () => {
        const { fixture, root } = await touching();
        touchpad(root);
        const page = fixture.componentInstance as unknown as {
          needsSwitch(): boolean;
          typing: WritableSignal<boolean>;
          tipsOpen: WritableSignal<boolean>;
          fullscreen: WritableSignal<string>;
        };
        expect(page.needsSwitch()).toBe(false);
        page.typing.set(true);
        expect(page.needsSwitch()).toBe(false);
        page.typing.set(false);
        page.tipsOpen.set(true);
        expect(page.needsSwitch()).toBe(true);
        page.tipsOpen.set(false);
        page.fullscreen.set('css');
        expect(page.needsSwitch()).toBe(true);
        page.fullscreen.set('off');
        expect(page.needsSwitch()).toBe(false);
      });

      it('the touchpad gesture goes on, with no step lost or added, when the area changes under it', async () => {
        const { fire, fixture, root, stage, size, store } = await touching();
        touchpad(root);
        fire('pointerdown', 200, 100);
        fire('pointermove', 220, 100);
        // The area grows upwards and the image inside it moves and changes size: the finger is where it was.
        stage.getBoundingClientRect = () => ({ left: 10, top: -42 }) as DOMRect;
        size(200, 112);
        (
          fixture.componentInstance as unknown as { screenInput: { syncStage(): void } }
        ).screenInput.syncStage();
        fire('pointermove', 230, 105);
        const sum = store.movePointer.mock.calls.reduce(
          (all, [dx, dy]) => [all[0] + dx, all[1] + dy],
          [0, 0],
        );
        expect(sum).toEqual([30, 5]);
      });
    });

    it('shows the zoom value while the fingers pinch and hides it zoomBadgeMs after the last move', async () => {
      const { fire, fixture, root } = await touching();
      fixture.componentRef.setInput('zoomBadgeMs', 500);
      fixture.detectChanges();
      const badge = () => root.querySelector<HTMLElement>('.stage .zoom-badge');
      expect(badge()).toBeNull();
      // Opening the fingers from 100 to 200 px apart: 2x.
      fire('pointerdown', 300, 200, 1);
      fire('pointerdown', 400, 200, 2);
      fire('pointermove', 250, 200, 1);
      fire('pointermove', 200, 200, 1);
      fixture.detectChanges();
      expect(badge()?.textContent?.trim()).toMatch(/^2[.,]0x$/);
      expect(badge()?.getAttribute('aria-hidden')).toBe('true');
      fire('pointerup', 200, 200, 1);
      fire('pointerup', 400, 200, 2);
      vi.advanceTimersByTime(499);
      fixture.detectChanges();
      expect(badge()).not.toBeNull();
      vi.advanceTimersByTime(1);
      fixture.detectChanges();
      expect(badge()).toBeNull();
    });

    it('warm, a tap waits while the screen reconnects and works again with the new frame', async () => {
      const kit = setup();
      kit.touchOn.set(true);
      kit.fixture.componentRef.setInput('warm', true);
      kit.fixture.detectChanges();
      await flush();
      kit.peer.channel.receive(JSON.stringify(MONITOR));
      kit.peer.channel.receive(jpegFrame(1));
      await flush();
      kit.fixture.detectChanges();
      const next = new FakeConnection();
      kit.createPeer.mockReturnValueOnce(next);
      const { fire } = stageOf(kit.root);

      kit.peer.channel.dispatchEvent(new Event('close'));
      kit.fixture.detectChanges();
      fire('pointerdown', 200, 112.5);
      fire('pointerup', 200, 112.5);
      vi.advanceTimersByTime(400);
      expect(kit.direct.command).not.toHaveBeenCalledWith('pc.tap.v1', expect.anything());

      vi.advanceTimersByTime(1_000);
      await flush(60);
      next.channel.receive(JSON.stringify(MONITOR));
      next.channel.receive(jpegFrame(2));
      await flush();
      kit.fixture.detectChanges();
      fire('pointerdown', 200, 112.5);
      fire('pointerup', 200, 112.5);
      vi.advanceTimersByTime(400);
      expect(kit.direct.command).toHaveBeenCalledWith('pc.tap.v1', expect.anything());
    });

    it('a tap sends one tap at the point, relative to the monitor and with the size the app saw', async () => {
      const { fire, direct } = await touching();
      fire('pointerdown', 200, 112.5);
      fire('pointerup', 200, 112.5);
      expect(direct.command).not.toHaveBeenCalled();
      vi.advanceTimersByTime(400);
      expect(direct.command).toHaveBeenCalledOnce();
      expect(direct.command).toHaveBeenCalledWith('pc.tap.v1', {
        m: 7,
        l: LAYOUT,
        u: 32768,
        v: 32768,
        w: 1920,
        h: 1080,
        button: 'LEFT',
        action: 'CLICK',
      });
    });

    it('a tap still waiting for its double-tap window is dropped when the screen leaves the area on show', async () => {
      const { fire, direct, fixture } = await touching();
      fire('pointerdown', 200, 112.5);
      fire('pointerup', 200, 112.5);
      fixture.componentRef.setInput('active', false);
      fixture.detectChanges();
      vi.advanceTimersByTime(400);
      expect(direct.command).not.toHaveBeenCalled();
    });

    it('has only the mouse key over the image, with one monitor too, and nothing above it', async () => {
      const { root } = await touching();
      expect(root.querySelector('.tools')).toBeNull();
      expect(root.textContent).not.toMatch(/Toque direto|Rolar|Zoom 1x/);
      const keys = [...root.querySelectorAll<HTMLButtonElement>('.frame button')];
      expect(keys.map((key) => key.getAttribute('aria-label'))).toEqual(['Touchpad']);
      expect(root.querySelector('.monitors')).toBeNull();
    });

    it('the mouse key turns the touchpad on, tints the whole frame and turns it off again', async () => {
      const { fixture, root } = await touching();
      const key = mouseKey(root);
      const frame = root.querySelector('.frame')!;
      expect(key.getAttribute('aria-pressed')).toBe('false');
      expect(frame.classList).not.toContain('touchpad');
      key.click();
      fixture.detectChanges();
      expect(key.getAttribute('aria-pressed')).toBe('true');
      expect(frame.classList).toContain('touchpad');
      key.click();
      fixture.detectChanges();
      expect(key.getAttribute('aria-pressed')).toBe('false');
      expect(frame.classList).not.toContain('touchpad');
    });

    it('does nothing when the PC does not declare the touch (the screen is only for viewing)', async () => {
      const kit = setup();
      await kit.open();
      kit.peer.channel.receive(jpegFrame(1));
      await flush();
      kit.fixture.detectChanges();
      const { fire } = stageOf(kit.root);
      fire('pointerdown', 20, 20);
      fire('pointerup', 20, 20);
      vi.advanceTimersByTime(400);
      expect(kit.direct.command).not.toHaveBeenCalled();
      expect(kit.root.querySelector('.mouse')).toBeNull();
    });

    it('does not send the tap to an agent whose channel did not list it', async () => {
      const { fire, direct, fixture, root } = await touching();
      direct.accepts.mockReturnValue(false);
      fire('pointerdown', 20, 20);
      fire('pointerup', 20, 20);
      vi.advanceTimersByTime(400);
      fixture.detectChanges();
      expect(direct.command).not.toHaveBeenCalled();
      expect(root.querySelector('.notice')?.textContent).toContain('canal direto');
    });

    it('a changed monitor layout is told to the person, who waits for the new image', async () => {
      const { fire, direct, fixture, root } = await touching();
      direct.command.mockRejectedValueOnce(
        new HttpErrorResponse({ status: 502, error: { agentError: 'stale_layout' } }),
      );
      fire('pointerdown', 20, 20);
      fire('pointerup', 20, 20);
      vi.advanceTimersByTime(400);
      await flush();
      fixture.detectChanges();
      expect(root.querySelector('.notice')?.textContent).toContain('monitores do PC mudaram');
    });

    it('an administrator window says why the click did not happen', async () => {
      const { fire, direct, fixture, root } = await touching();
      direct.command.mockRejectedValueOnce(
        new HttpErrorResponse({ status: 502, error: { agentError: 'elevated_window' } }),
      );
      fire('pointerdown', 20, 20);
      fire('pointerup', 20, 20);
      vi.advanceTimersByTime(400);
      await flush();
      fixture.detectChanges();
      expect(root.querySelector('.notice')?.textContent).toContain('janela de administrador');
    });

    it('a drag sends DOWN, absolute positions and UP, and the UP goes even if the page closes in the middle', async () => {
      const { fire, direct, fixture } = await touching();
      fire('pointerdown', 100, 100);
      fire('pointerup', 100, 100);
      vi.advanceTimersByTime(50);
      fire('pointerdown', 100, 100);
      vi.advanceTimersByTime(250);
      fire('pointermove', 200, 150);
      expect(direct.command).toHaveBeenCalledWith(
        'pc.tap.v1',
        expect.objectContaining({ action: 'DOWN', button: 'LEFT' }),
      );
      expect(direct.sendAbsolute).toHaveBeenLastCalledWith({
        m: 7,
        l: LAYOUT,
        u: 32768,
        v: 43690,
        w: 1920,
        h: 1080,
      });
      fixture.destroy();
      expect(direct.command).toHaveBeenLastCalledWith(
        'pc.tap.v1',
        expect.objectContaining({ action: 'UP', button: 'LEFT' }),
      );
    });

    it('a layout change drops the tap that was waiting for its second touch', async () => {
      const { fire, direct, peer } = await touching();
      fire('pointerdown', 100, 100);
      fire('pointerup', 100, 100);
      peer.channel.receive(
        JSON.stringify({
          k: 's.mon',
          monitors: [{ id: 7, width: 800, height: 600, primary: true }],
        }),
      );
      vi.advanceTimersByTime(1000);
      expect(direct.command).not.toHaveBeenCalled();
    });

    it('after switching monitor the old image takes no tap, not even when a late frame of the old monitor arrives', async () => {
      const kit = setup();
      kit.touchOn.set(true);
      kit.action().click();
      await flush();
      kit.peer.channel.receive(JSON.stringify(TWO_MONITORS));
      kit.fixture.detectChanges();
      kit.peer.channel.receive(jpegFrame(1));
      await flush();
      kit.fixture.detectChanges();
      const { fire } = stageOf(kit.root);
      // O pedido seguinte (do monitor 7) sai e fica em andamento.
      vi.advanceTimersByTime(200);
      expect(kit.requests().at(-1)?.['monitor']).toBe(7);
      kit.root.querySelectorAll<HTMLButtonElement>('.monitors button')[0].click();
      kit.fixture.detectChanges();
      const tap = () => {
        fire('pointerdown', 200, 112.5);
        fire('pointerup', 200, 112.5);
        vi.advanceTimersByTime(400);
      };
      // A imagem na tela ainda é a do monitor 7: o toque nela não sai.
      tap();
      expect(kit.direct.command).not.toHaveBeenCalled();
      // Chega o quadro do pedido antigo (monitor 7): continua sem toque.
      kit.peer.channel.receive(jpegFrame(2));
      await flush();
      tap();
      expect(kit.direct.command).not.toHaveBeenCalled();
      // O pedido do monitor 3 sai e o quadro dele é pintado: agora o toque vai, com o monitor e o tamanho dele.
      vi.advanceTimersByTime(0);
      expect(kit.requests().at(-1)?.['monitor']).toBe(3);
      kit.peer.channel.receive(jpegFrame(3));
      await flush();
      tap();
      expect(kit.direct.command).toHaveBeenCalledExactlyOnceWith('pc.tap.v1', {
        m: 3,
        l: 0x0bad_cafe,
        u: 32768,
        v: 32768,
        w: 1280,
        h: 1024,
        button: 'LEFT',
        action: 'CLICK',
      });
    });

    it('a new arrangement with the same monitor number and size takes no tap until its own frame is drawn', async () => {
      const { fire, direct, peer } = await touching();
      // Dois monitores iguais, o primeiro desligado: o mesmo número e tamanho, outra impressão.
      peer.channel.receive(JSON.stringify({ ...MONITOR, layout: LAYOUT + 1 }));
      fire('pointerdown', 200, 112.5);
      fire('pointerup', 200, 112.5);
      vi.advanceTimersByTime(400);
      expect(direct.command).not.toHaveBeenCalled();
      peer.channel.receive(jpegFrame(2));
      await flush();
      vi.advanceTimersByTime(0);
      peer.channel.receive(jpegFrame(3));
      await flush();
      fire('pointerdown', 200, 112.5);
      fire('pointerup', 200, 112.5);
      vi.advanceTimersByTime(400);
      expect(direct.command).toHaveBeenCalledWith(
        'pc.tap.v1',
        expect.objectContaining({ m: 7, l: LAYOUT + 1 }),
      );
    });

    it('an older PC without the layout print never gets a tap on the image', async () => {
      const kit = setup();
      kit.touchOn.set(true);
      kit.action().click();
      await flush();
      kit.peer.channel.receive(JSON.stringify({ k: 's.mon', monitors: MONITOR.monitors }));
      kit.fixture.detectChanges();
      kit.peer.channel.receive(jpegFrame(1));
      await flush();
      kit.fixture.detectChanges();
      const { fire } = stageOf(kit.root);
      fire('pointerdown', 200, 112.5);
      fire('pointerup', 200, 112.5);
      vi.advanceTimersByTime(400);
      expect(kit.direct.command).not.toHaveBeenCalled();
    });

    it('a stage resize applies the clamped zoom at once, and the touch after it maps with the transform on screen', async () => {
      let resized: (() => void) | undefined;
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(callback: () => void) {
            resized = callback;
          }
          readonly observe = vi.fn();
          readonly disconnect = vi.fn();
        },
      );
      const { fire, direct, fixture, root, size } = await touching();
      const view = () => root.querySelector<HTMLElement>('.view')!.style.transform;
      // Pinça abrindo perto do canto de baixo à direita: 2x, e a imagem desliza até o limite (-400, -225).
      fire('pointerdown', 300, 200, 1);
      fire('pointerdown', 400, 200, 2);
      fire('pointermove', 200, 200, 1);
      fire('pointerup', 200, 200, 1);
      fire('pointerup', 400, 200, 2);
      fixture.detectChanges();
      const before = view();
      expect(before).toContain('scale(');
      // O palco encolhe (o aparelho girou): o observador ajusta o deslocamento e a imagem na tela muda já.
      size(200, 112.5);
      resized?.();
      fixture.detectChanges();
      expect(view()).not.toBe(before);
      // O toque seguinte usa a transformação que está na tela.
      vi.advanceTimersByTime(1000);
      direct.command.mockClear();
      fire('pointerdown', 100, 56.25);
      fire('pointerup', 100, 56.25);
      vi.advanceTimersByTime(400);
      expect(direct.command).toHaveBeenCalledOnce();
      const sent = direct.command.mock.calls[0][1] as { u: number; v: number };
      // O que a pessoa vê sob o dedo: o ponto da imagem pela transformação aplicada ao elemento.
      const match = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/.exec(view())!;
      const [panX, panY, scale] = match.slice(1).map(Number);
      expect(sent.u).toBe(Math.round(Math.min(1, Math.max(0, (100 - panX) / scale / 200)) * 65535));
      expect(sent.v).toBe(
        Math.round(Math.min(1, Math.max(0, (56.25 - panY) / scale / 112.5)) * 65535),
      );
    });

    it('in touchpad mode the finger moves the pointer by steps and never sends a tap on the image', async () => {
      const { fire, direct, store, fixture, root } = await touching();
      mouseKey(root).click();
      fixture.detectChanges();
      fire('pointerdown', 100, 100);
      fire('pointermove', 140, 100);
      fire('pointerup', 140, 100);
      expect(store.movePointer).toHaveBeenCalled();
      expect(store.beginGesture).toHaveBeenCalledOnce();
      expect(store.endGesture).toHaveBeenCalledOnce();
      expect(direct.command).not.toHaveBeenCalled();
      expect(direct.sendAbsolute).not.toHaveBeenCalled();
    });

    for (const end of ['pointerup', 'pointercancel']) {
      it(`a drag in touchpad mode releases with retries on ${end}`, async () => {
        const { fire, store, fixture, root } = await touching();
        mouseKey(root).click();
        fixture.detectChanges();
        fire('pointerdown', 100, 100);
        vi.advanceTimersByTime(LONG_PRESS_MS);
        expect(store.startDrag).toHaveBeenCalledOnce();
        fire(end, 100, 100);
        expect(store.release).toHaveBeenCalledExactlyOnceWith({ persistent: true });
      });
    }

    /** A frame of 400 x 600 around the image of 400 x 225: the rest is the empty part. */
    function tallFrame(root: HTMLElement): HTMLElement {
      const frame = root.querySelector<HTMLElement>('.frame')!;
      Object.defineProperty(frame, 'clientWidth', { value: 400, configurable: true });
      Object.defineProperty(frame, 'clientHeight', { value: 600, configurable: true });
      return frame;
    }
    const mouseKey = (root: HTMLElement) =>
      root.querySelector<HTMLButtonElement>('.corner .mouse')!;

    for (const mode of ['direct', 'pad'] as const) {
      const what =
        mode === 'direct'
          ? 'moves the image and sends nothing to the PC'
          : 'moves the pointer and leaves the image in its place';
      it(`a finger on the empty part ${what} (${mode})`, async () => {
        const { fire, direct, store, fixture, root } = await touching();
        const frame = tallFrame(root);
        expect(frame.classList).toContain('live');
        const view = root.querySelector<HTMLElement>('.view')!;
        if (mode === 'pad') {
          mouseKey(root).click();
          fire('pointerdown', 200, 300);
          fire('pointermove', 240, 450);
          fire('pointerup', 240, 450);
          vi.advanceTimersByTime(1000);
          fixture.detectChanges();
          expect(store.beginGesture).toHaveBeenCalledOnce();
          expect(store.movePointer).toHaveBeenCalled();
          expect(store.endGesture).toHaveBeenCalledOnce();
          expect(store.click).not.toHaveBeenCalled();

          // A tap there is a click, as on the image.
          fire('pointerdown', 200, 500);
          fire('pointerup', 200, 500);
          vi.advanceTimersByTime(1000);
          fixture.detectChanges();
          expect(store.click).toHaveBeenCalledExactlyOnceWith('LEFT');
          expect(view.style.transform).toBe('');
          expect(direct.command).not.toHaveBeenCalled();
          expect(direct.sendAbsolute).not.toHaveBeenCalled();
          return;
        }
        fire('pointerdown', 200, 300);
        fire('pointerup', 200, 300);
        vi.advanceTimersByTime(1000);
        fire('pointerdown', 200, 300);
        fire('pointermove', 240, 450);
        fire('pointerup', 240, 450);
        vi.advanceTimersByTime(1000);
        fixture.detectChanges();
        expect(view.style.transform).toBe('translate(40px, 150px) scale(1)');
        expect(direct.command).not.toHaveBeenCalled();
        expect(direct.sendAbsolute).not.toHaveBeenCalled();
        expect(store.movePointer).not.toHaveBeenCalled();
        expect(store.beginGesture).not.toHaveBeenCalled();
        expect(store.click).not.toHaveBeenCalled();

        // Two taps on the part that is empty now bring the image back, and the PC gets nothing of it either.
        for (let tap = 0; tap < 2; tap++) {
          fire('pointerdown', 200, 500);
          fire('pointerup', 200, 500);
        }
        vi.advanceTimersByTime(1000);
        fixture.detectChanges();
        expect(view.style.transform).toBe('');
        expect(direct.command).not.toHaveBeenCalled();
        expect(store.click).not.toHaveBeenCalled();
      });
    }

    it('a tap on the moved image sends the pixel under the finger', async () => {
      const { fire, direct, root } = await touching();
      tallFrame(root);
      fire('pointerdown', 200, 300);
      fire('pointermove', 240, 450);
      fire('pointerup', 240, 450);
      fire('pointerdown', 40 + 100, 150 + 112.5);
      fire('pointerup', 40 + 100, 150 + 112.5);
      vi.advanceTimersByTime(400);
      expect(direct.command).toHaveBeenCalledOnce();
      expect(direct.command.mock.calls[0][1]).toMatchObject({
        u: 16384,
        v: 32768,
        action: 'CLICK',
      });
    });

    /** Opens two fingers on the image from 100 to 200 px apart: 2x. */
    function zoomIn(fire: ReturnType<typeof stageOf>['fire']): void {
      fire('pointerdown', 100, 100, 1);
      fire('pointerdown', 200, 100, 2);
      fire('pointermove', 250, 100, 2);
      fire('pointermove', 300, 100, 2);
      fire('pointerup', 100, 100, 1);
      fire('pointerup', 300, 100, 2);
    }

    it('a double tap on the zoomed image brings it back, and at rest it is a double click on the PC', async () => {
      const { fire, direct, fixture, root } = await touching();
      const view = () => root.querySelector<HTMLElement>('.view')!.style.transform;
      const doubleTap = () => {
        for (let tap = 0; tap < 2; tap++) {
          fire('pointerdown', 200, 100);
          fire('pointerup', 200, 100);
        }
        vi.advanceTimersByTime(1000);
        fixture.detectChanges();
      };
      zoomIn(fire);
      fixture.detectChanges();
      expect(view()).toContain('scale(2)');
      doubleTap();
      expect(view()).toBe('');
      expect(direct.command).not.toHaveBeenCalled();
      doubleTap();
      expect(direct.command).toHaveBeenCalledExactlyOnceWith(
        'pc.tap.v1',
        expect.objectContaining({ button: 'LEFT', action: 'DOUBLE' }),
      );
    });

    it('pinching back to the normal size puts the image where it rests', async () => {
      const { fire, direct, fixture, root } = await touching();
      const view = () => root.querySelector<HTMLElement>('.view')!.style.transform;
      zoomIn(fire);
      fixture.detectChanges();
      expect(view()).toContain('scale(2)');
      fire('pointerdown', 50, 100, 1);
      fire('pointerdown', 350, 100, 2);
      fire('pointermove', 200, 160, 1);
      fire('pointermove', 260, 160, 2);
      fire('pointerup', 200, 160, 1);
      fire('pointerup', 260, 160, 2);
      vi.advanceTimersByTime(1000);
      fixture.detectChanges();
      expect(view()).toBe('');
      expect(direct.command).not.toHaveBeenCalled();
    });

    it('a two-finger tap sends one right click at the point between the fingers', async () => {
      const { fire, direct } = await touching();
      fire('pointerdown', 150, 112.5, 1);
      fire('pointerdown', 250, 112.5, 2);
      fire('pointerup', 150, 112.5, 1);
      fire('pointerup', 250, 112.5, 2);
      vi.advanceTimersByTime(1000);
      expect(direct.command).toHaveBeenCalledExactlyOnceWith(
        'pc.tap.v1',
        expect.objectContaining({ u: 32768, v: 32768, button: 'RIGHT', action: 'CLICK' }),
      );
    });

    it('two fingers moving together scroll the PC without zooming the image', async () => {
      const { fire, direct, store, fixture, root } = await touching();
      fire('pointerdown', 100, 100, 1);
      fire('pointerdown', 200, 100, 2);
      fire('pointermove', 100, 140, 1);
      fire('pointermove', 200, 140, 2);
      fire('pointerup', 100, 140, 1);
      fire('pointerup', 200, 140, 2);
      vi.advanceTimersByTime(1000);
      fixture.detectChanges();
      expect(store.scrollPointer).toHaveBeenCalled();
      expect(root.querySelector<HTMLElement>('.view')!.style.transform).toBe('');
      expect(direct.command).not.toHaveBeenCalled();
    });

    it('zooming and panning with two fingers never click nor move the PC pointer, not even a tap still waiting', async () => {
      const { fire, direct, store, fixture, root } = await touching();
      // Um toque que ainda espera o segundo e, logo depois, a pinça: o toque que esperava é descartado.
      fire('pointerdown', 100, 100, 1);
      fire('pointerup', 100, 100, 1);
      vi.advanceTimersByTime(50);
      fire('pointerdown', 100, 100, 1);
      fire('pointerdown', 200, 100, 2);
      fire('pointermove', 300, 100, 2);
      // Os dois dedos andam juntos: só desloca a imagem ampliada.
      fire('pointermove', 80, 60, 1);
      fire('pointermove', 280, 60, 2);
      fire('pointerup', 80, 60, 1);
      fire('pointerup', 280, 60, 2);
      vi.advanceTimersByTime(1000);
      fixture.detectChanges();
      expect(root.querySelector<HTMLElement>('.view')!.style.transform).toContain('scale(');
      expect(direct.command).not.toHaveBeenCalled();
      expect(direct.sendAbsolute).not.toHaveBeenCalled();
      expect(store.click).not.toHaveBeenCalled();
      expect(store.movePointer).not.toHaveBeenCalled();
    });
  });

  describe('typing and full screen', () => {
    async function live({ touch = true } = {}) {
      const kit = setup();
      kit.touchOn.set(touch);
      await kit.open(TWO_MONITORS);
      kit.peer.channel.receive(jpegFrame(1));
      await flush();
      kit.fixture.detectChanges();
      const keyboardButton = () => kit.root.querySelector<HTMLButtonElement>('button.keyboard');
      const fullscreenButton = () =>
        kit.root.querySelector<HTMLButtonElement>('button.fullscreen')!;
      const shell = () => kit.root.querySelector<HTMLElement>('.shell')!;
      const field = () => kit.root.querySelector<HTMLTextAreaElement>('textarea')!;
      const click = (button: HTMLButtonElement) => {
        button.click();
        kit.fixture.detectChanges();
      };
      return { ...kit, keyboardButton, fullscreenButton, shell, field, click };
    }

    /** O jsdom não tem a Fullscreen API: o teste a instala e a tira. */
    function installFullscreen({ refuse = false } = {}) {
      let element: Element | null = null;
      const grant = (target: Element) => {
        if (refuse) return Promise.reject(new Error('recusada'));
        element = target;
        document.dispatchEvent(new Event('fullscreenchange'));
        return Promise.resolve();
      };
      const request = vi.fn(function (this: Element) {
        return grant(this);
      });
      const exit = vi.fn(() => {
        element = null;
        document.dispatchEvent(new Event('fullscreenchange'));
        return Promise.resolve();
      });
      Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
        value: request,
        configurable: true,
      });
      Object.defineProperty(document, 'exitFullscreen', { value: exit, configurable: true });
      Object.defineProperty(document, 'fullscreenElement', {
        get: () => element,
        configurable: true,
      });
      /** O navegador saiu sozinho (Esc, voltar do Android). */
      const leaveBySystem = () => {
        element = null;
        document.dispatchEvent(new Event('fullscreenchange'));
      };
      return { request, exit, leaveBySystem };
    }

    /** Fullscreen API que só atende o pedido quando o teste manda, como um navegador que demora a conceder. */
    function installPendingFullscreen() {
      let element: Element | null = null;
      let waiting: (() => void) | null = null;
      const hold = (target: Element, resolve: () => void) => {
        waiting = () => {
          waiting = null;
          element = target;
          document.dispatchEvent(new Event('fullscreenchange'));
          resolve();
        };
      };
      const request = vi.fn(function (this: Element) {
        return new Promise<void>((resolve) => hold(this, resolve));
      });
      const exit = vi.fn(() => {
        element = null;
        document.dispatchEvent(new Event('fullscreenchange'));
        return Promise.resolve();
      });
      Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
        value: request,
        configurable: true,
      });
      Object.defineProperty(document, 'exitFullscreen', { value: exit, configurable: true });
      Object.defineProperty(document, 'fullscreenElement', {
        get: () => element,
        configurable: true,
      });
      /** O navegador concede o pedido que estava pendente. */
      const grant = () => waiting?.();
      return { request, exit, grant };
    }

    afterEach(() => {
      delete (HTMLElement.prototype as { requestFullscreen?: unknown }).requestFullscreen;
      delete (document as { exitFullscreen?: unknown }).exitFullscreen;
      delete (document as { fullscreenElement?: unknown }).fullscreenElement;
    });

    it('the keyboard button opens the phone keyboard and what is typed goes to the PC at once', async () => {
      const { keyboardButton, field, click, store } = await live();
      const button = keyboardButton()!;
      expect(button.textContent).toContain('Teclado');
      expect(button.getAttribute('aria-pressed')).toBe('false');
      click(button);
      expect(document.activeElement).toBe(field());
      expect(button.getAttribute('aria-pressed')).toBe('true');
      field().value = SENTINEL + 'olá';
      field().dispatchEvent(new Event('input', { bubbles: true }));
      expect(store.sendText.mock.calls).toEqual([['olá']]);
      // Tocar de novo fecha o teclado.
      click(button);
      expect(document.activeElement).not.toBe(field());
      expect(button.getAttribute('aria-pressed')).toBe('false');
    });

    it('keeps the typed text out of the page and out of storage', async () => {
      const { keyboardButton, field, click, root } = await live();
      click(keyboardButton()!);
      field().value = SENTINEL + 'segredo123';
      field().dispatchEvent(new Event('input', { bubbles: true }));
      await flush();
      expect(root.textContent).not.toContain('segredo123');
      const stored = [localStorage, sessionStorage].flatMap((area) =>
        Array.from({ length: area.length }, (_, index) => area.getItem(area.key(index)!) ?? ''),
      );
      expect(stored.some((value) => value.includes('segredo123'))).toBe(false);
    });

    describe('the place where the person types', () => {
      const FRAME = { top: 100, height: 600 };
      const IMAGE_HEIGHT = 900;

      /** Gives the frame and the enlarged image a box, and the PC cursor a place at `percent` of the image. */
      async function typingAt(percent: number) {
        const kit = await live();
        const { root, fixture, peer } = kit;
        const cursorY = Math.round((1080 * percent) / 100);
        peer.channel.receive(JSON.stringify({ k: 's.cur', x: 960, y: cursorY }));
        const host = root.querySelector('.shell')!.parentElement!;
        const lift = () => Number.parseFloat(host.style.getPropertyValue('--pc-image-lift')) || 0;
        let height = FRAME.height;
        root.querySelector('.frame')!.getBoundingClientRect = () =>
          ({ top: FRAME.top, bottom: FRAME.top + height, height }) as DOMRect;
        root.querySelector('canvas')!.getBoundingClientRect = () =>
          ({ top: FRAME.top - lift(), height: IMAGE_HEIGHT }) as DOMRect;
        const keyboard = (left: number) => {
          height = left;
          window.dispatchEvent(new Event('resize'));
        };
        const typing = (on: boolean) => {
          (fixture.componentInstance as unknown as { typing: WritableSignal<boolean> }).typing.set(
            on,
          );
          fixture.detectChanges();
        };
        const spot = () => FRAME.top - lift() + (IMAGE_HEIGHT * percent) / 100;
        return { ...kit, host, lift, keyboard, typing, spot };
      }

      it('rises above the keyboard, and the image goes back when it closes', async () => {
        const { typing, keyboard, lift, spot, host } = await typingAt(50);
        typing(true);
        expect(host.hasAttribute('data-typing')).toBe(true);
        keyboard(300);
        expect(spot()).toBeLessThan(FRAME.top + 300);
        expect(spot()).toBeGreaterThan(FRAME.top);
        const risen = lift();
        // Measured again with nothing new, it stays.
        keyboard(300);
        expect(lift()).toBe(risen);
        typing(false);
        expect(lift()).toBe(0);
        expect(host.hasAttribute('data-typing')).toBe(false);
      });

      it('leaves the image where it is when that place is in sight anyway', async () => {
        const { typing, keyboard, lift } = await typingAt(10);
        typing(true);
        keyboard(300);
        expect(lift()).toBe(0);
      });

      it('does not chase a place the person had moved out of sight', async () => {
        const { typing, keyboard, lift } = await typingAt(90);
        typing(true);
        keyboard(300);
        expect(lift()).toBe(0);
      });
    });

    it('typing follows the input access: no keyboard while the PC cannot take input', async () => {
      const { keyboardButton, field, store, fixture } = await live();
      store.phase.set('offline');
      fixture.detectChanges();
      expect(keyboardButton()!.disabled).toBe(true);
      expect(field().disabled).toBe(true);
    });

    it('offers the keyboard without the touch capability, since typing is the usual PC input', async () => {
      const { keyboardButton, root } = await live({ touch: false });
      expect(root.querySelector('.mouse')).toBeNull();
      expect(keyboardButton()).not.toBeNull();
    });

    it('enters and leaves full screen through the API, keeping the session, the monitor and the zoom', async () => {
      const api = installFullscreen();
      const { fullscreenButton, shell, click, root, createPeer, signaling, requests } =
        await live();
      // Escolhe o monitor que não é o principal.
      const monitorButtons = root.querySelectorAll<HTMLButtonElement>('.monitors button');
      click(monitorButtons[0]);
      expect(monitorButtons[0].getAttribute('aria-pressed')).toBe('true');
      const asked = requests().length;
      click(fullscreenButton());
      expect(api.request).toHaveBeenCalledOnce();
      expect(api.request.mock.contexts[0]).toBe(shell());
      expect(shell().classList).toContain('full');
      expect(shell().classList).not.toContain('pseudo');
      expect(fullscreenButton().textContent).toContain('Sair da Tela Cheia');
      expect(fullscreenButton().getAttribute('aria-pressed')).toBe('true');
      // A sessão segue a mesma: nenhuma oferta nova, nenhum fechamento, o monitor escolhido continua.
      expect(createPeer).toHaveBeenCalledOnce();
      expect(signaling.close).not.toHaveBeenCalled();
      expect(monitorButtons[0].getAttribute('aria-pressed')).toBe('true');
      expect(requests().length).toBe(asked);
      click(fullscreenButton());
      expect(api.exit).toHaveBeenCalledOnce();
      expect(shell().classList).not.toContain('full');
      expect(fullscreenButton().textContent).toContain('Tela Cheia');
      expect(monitorButtons[0].getAttribute('aria-pressed')).toBe('true');
      expect(createPeer).toHaveBeenCalledOnce();
    });

    it('follows the browser when it leaves full screen by itself', async () => {
      const api = installFullscreen();
      const { fullscreenButton, shell, click, fixture } = await live();
      click(fullscreenButton());
      api.leaveBySystem();
      fixture.detectChanges();
      expect(shell().classList).not.toContain('full');
      expect(fullscreenButton().getAttribute('aria-pressed')).toBe('false');
    });

    it('falls back to the CSS full screen without the API (iPhone) and leaves it with the button or Escape', async () => {
      const { fullscreenButton, shell, click, fixture, createPeer } = await live();
      click(fullscreenButton());
      expect(shell().classList).toContain('full');
      expect(shell().classList).toContain('pseudo');
      shell().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      fixture.detectChanges();
      expect(shell().classList).not.toContain('full');
      click(fullscreenButton());
      expect(shell().classList).toContain('pseudo');
      click(fullscreenButton());
      expect(shell().classList).not.toContain('full');
      expect(createPeer).toHaveBeenCalledOnce();
    });

    it('in full screen the failure of a key that did not reach the PC still shows', async () => {
      const { fullscreenButton, click, root, store, fixture } = await live();
      store.notice.set({ kind: 'network', message: 'Sem conexão com o PC.' });
      fixture.detectChanges();
      // Fora da tela cheia o aviso é da casca do módulo, não desta página.
      expect(root.querySelector('.fullscreen-notice')).toBeNull();
      click(fullscreenButton());
      expect(root.querySelector('.fullscreen-notice')?.textContent).toContain(
        'Sem conexão com o PC.',
      );
      expect(root.querySelector('.fullscreen-notice')?.getAttribute('role')).toBe('alert');
    });

    it('uses the CSS full screen when the browser says full screen is not allowed', async () => {
      installFullscreen();
      Object.defineProperty(document, 'fullscreenEnabled', { value: false, configurable: true });
      try {
        const { fullscreenButton, shell, click } = await live();
        click(fullscreenButton());
        expect(shell().classList).toContain('pseudo');
        expect(HTMLElement.prototype.requestFullscreen).not.toHaveBeenCalled();
      } finally {
        delete (document as { fullscreenEnabled?: unknown }).fullscreenEnabled;
      }
    });

    it('falls back to the CSS full screen when the browser refuses the API', async () => {
      installFullscreen({ refuse: true });
      const { fullscreenButton, shell, click, fixture } = await live();
      click(fullscreenButton());
      await flush();
      fixture.detectChanges();
      expect(shell().classList).toContain('pseudo');
    });

    it('leaves the CSS-covered full screen with Escape when the browser accepts the request and never enters', async () => {
      // Navegador que resolve o pedido sem entrar: o elemento nunca é o da tela cheia dele, e o Esc não vem do navegador.
      Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
        value: vi.fn(() => Promise.resolve()),
        configurable: true,
      });
      const { fullscreenButton, shell, click, fixture } = await live();
      click(fullscreenButton());
      await flush();
      fixture.detectChanges();
      expect(shell().classList).toContain('full');
      expect(shell().classList).not.toContain('pseudo');
      shell().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      fixture.detectChanges();
      expect(shell().classList).not.toContain('full');
      expect(fullscreenButton().textContent).toContain('Tela Cheia');
      expect(fullscreenButton().getAttribute('aria-pressed')).toBe('false');
    });

    it('exits a full screen the browser grants after the page already left it', async () => {
      const api = installPendingFullscreen();
      const { fullscreenButton, shell, click } = await live();
      click(fullscreenButton());
      expect(shell().classList).toContain('full');
      // Sai antes de o pedido ser atendido: ainda não há tela cheia nativa a desfazer.
      click(fullscreenButton());
      expect(shell().classList).not.toContain('full');
      expect(api.exit).not.toHaveBeenCalled();
      // O navegador concede tarde: a página, que marcou a saída, desfaz a tela cheia.
      api.grant();
      await flush();
      expect(api.exit).toHaveBeenCalledOnce();
      expect(document.fullscreenElement).toBeNull();
    });

    it('exits a full screen the browser grants after the page was left', async () => {
      const api = installPendingFullscreen();
      const { fullscreenButton, click, fixture } = await live();
      click(fullscreenButton());
      fixture.destroy();
      expect(api.exit).not.toHaveBeenCalled();
      // O pedido pendente se resolve depois de a página sair: a tela cheia concedida tarde é desfeita.
      api.grant();
      await flush();
      expect(api.exit).toHaveBeenCalledOnce();
      expect(document.fullscreenElement).toBeNull();
    });

    it('the zoom survives entering full screen', async () => {
      installFullscreen();
      const { fullscreenButton, click, root, fixture } = await live();
      const stage = root.querySelector<HTMLElement>('.stage')!;
      Object.defineProperty(stage, 'clientWidth', { value: 400, configurable: true });
      Object.defineProperty(stage, 'clientHeight', { value: 225, configurable: true });
      stage.getBoundingClientRect = () => ({ left: 0, top: 0 }) as DOMRect;
      stage.closest<HTMLElement>('.frame')!.setPointerCapture = () => undefined;
      const fire = (type: string, x: number, pointer: number) => {
        const event = new MouseEvent(type, { clientX: x, clientY: 100, bubbles: true });
        Object.defineProperty(event, 'pointerId', { value: pointer });
        stage.dispatchEvent(event);
      };
      fire('pointerdown', 150, 1);
      fire('pointerdown', 250, 2);
      fire('pointermove', 350, 2);
      fire('pointerup', 150, 1);
      fire('pointerup', 350, 2);
      fixture.detectChanges();
      const zoomed = root.querySelector<HTMLElement>('.view')!.style.transform;
      expect(zoomed).toContain('scale(');
      click(fullscreenButton());
      expect(root.querySelector<HTMLElement>('.view')!.style.transform).toBe(zoomed);
    });

    it('keeps the way out of full screen when the screen stops', async () => {
      const { fullscreenButton, shell, click, stop } = await live();
      click(fullscreenButton());
      stop();
      expect(shell().classList).toContain('full');
      click(fullscreenButton());
      expect(shell().classList).not.toContain('full');
    });

    it('leaving the page ends the API full screen', async () => {
      const api = installFullscreen();
      const { fullscreenButton, click, fixture } = await live();
      click(fullscreenButton());
      fixture.destroy();
      expect(api.exit).toHaveBeenCalledOnce();
      expect(document.fullscreenElement).toBeNull();
    });

    it('leaving the area on show ends the API full screen of the hidden screen layer', async () => {
      const api = installFullscreen();
      const { fullscreenButton, shell, click, fixture } = await live();
      click(fullscreenButton());
      expect(document.fullscreenElement).toBe(shell());
      fixture.componentRef.setInput('active', false);
      fixture.detectChanges();
      expect(api.exit).toHaveBeenCalledOnce();
      expect(document.fullscreenElement).toBeNull();
      expect(shell().classList).not.toContain('full');
    });

    it('leaving the area on show ends the CSS full screen, which does not come back on the next visit', async () => {
      Object.defineProperty(document, 'fullscreenEnabled', { value: false, configurable: true });
      try {
        const { fullscreenButton, shell, click, fixture } = await live();
        click(fullscreenButton());
        expect(shell().classList).toContain('pseudo');
        fixture.componentRef.setInput('active', false);
        fixture.detectChanges();
        fixture.componentRef.setInput('active', true);
        fixture.detectChanges();
        expect(shell().classList).not.toContain('full');
        expect(shell().classList).not.toContain('pseudo');
      } finally {
        delete (document as { fullscreenEnabled?: unknown }).fullscreenEnabled;
      }
    });

    it('leaving the page does not touch a full screen that belongs to someone else', async () => {
      const api = installFullscreen();
      const { fixture } = await live();
      await document.body.requestFullscreen();
      fixture.destroy();
      expect(api.exit).not.toHaveBeenCalled();
    });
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
