import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  DirectChannel,
  DirectSignaling,
  PC_RTC_FACTORY,
} from '../../../core/direct/direct-channel';
import { BrowserFileDownload } from '../../../core/download/browser-file-download';
import { NativeShell } from '../../../core/native/native-shell';
import { AccountScope } from '../../../core/session/account-scope';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { PcPrefs } from '../data/pc-prefs';
import { PcStore } from '../data/pc-store';
import { PcScreenAccess } from '../data/screen-access';
import { ScreenExtension } from '../data/screen-extension';
import { createFakePcStore } from '../pc-test-kit';
import { ScreenPage } from './screen.page';

const MONITOR = {
  k: 's.mon',
  monitors: [{ id: 7, width: 1920, height: 1080, primary: true }],
  layout: 0x1234_abcd,
};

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

function setup({ native = false }: { native?: boolean } = {}) {
  const download = { save: vi.fn<(blob: Blob, filename: string) => void>() };
  const direct = {
    pcSessionId: signal<string | null>('sessao-pc'),
    pcOfferRefusal: signal<ReturnType<DirectChannel['pcOfferRefusal']>>(null),
    pcOpenFailure: signal<ReturnType<DirectChannel['pcOpenFailure']>>(null),
    renewing: signal(false),
    retryNow: vi.fn(),
    command: vi.fn(async () => undefined),
    accepts: vi.fn(() => true),
    sendAbsolute: vi.fn(),
  };
  const peer = new FakeConnection();
  const signaling = {
    offer: vi.fn(async () => ({
      sessionId: 'sessao-tela',
      sdp: 'RESPOSTA',
      token: 'autorizacao-tela',
      scopes: ['screen'],
    })),
    close: vi.fn(async () => undefined),
  };
  const access = {
    allowed: signal(true),
    accountCanView: signal(true),
    touch: signal(false),
    blocks: () => false,
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: ClientTelemetry, useValue: { record: vi.fn() } },
      { provide: PcPrefs, useValue: { keepAwake: signal(true) } },
      { provide: BrowserFileDownload, useValue: download },
      { provide: NativeShell, useValue: { isNativeShell: native } },
      { provide: DirectChannel, useValue: direct },
      { provide: PcStore, useValue: createFakePcStore() },
      { provide: DirectSignaling, useValue: signaling },
      // A server from before the extension: the session is renewed with a new offer.
      { provide: ScreenExtension, useValue: { extend: async () => Promise.reject(OLD_SERVER) } },
      { provide: PC_RTC_FACTORY, useValue: () => peer },
      { provide: AccountScope, useValue: { id: signal('conta-1') } },
      { provide: PcScreenAccess, useValue: access },
    ],
  });
  const fixture = TestBed.createComponent(ScreenPage);
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;
  const requests = () =>
    peer.channel.send.mock.calls
      .map(([text]) => JSON.parse(text) as Record<string, unknown>)
      .filter((message) => message['k'] === 's.get');
  async function open() {
    root.querySelector<HTMLButtonElement>('button.ask')!.click();
    await flush();
    peer.channel.receive(JSON.stringify(MONITOR));
    fixture.detectChanges();
  }
  return { fixture, root, peer, requests, open, download };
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
});
