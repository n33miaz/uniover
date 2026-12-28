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

/** O que o PC manda assim que a sessão autoriza: o tamanho do monitor. */
const MONITOR = {
  k: 's.mon',
  monitors: [{ id: 7, width: 1920, height: 1080, primary: true }],
  layout: 0x1234_abcd,
};

/** Um quadro com cabeçalho `UOSF` e SOF de 640 × 360 para o decodificador simulado. */
function jpegFrame(sequence: number): ArrayBuffer {
  const [width, height] = [640, 360];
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
    width >> 8,
    width & 0xff,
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

function setup({ connected = true }: { connected?: boolean } = {}) {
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
  TestBed.configureTestingModule({
    providers: [
      { provide: ClientTelemetry, useValue: { record: vi.fn() } },
      { provide: PcPrefs, useValue: { keepAwake: signal(true) } },
      { provide: BrowserFileDownload, useValue: { save: vi.fn() } },
      { provide: NativeShell, useValue: { isNativeShell: false } },
      { provide: DirectChannel, useValue: direct },
      { provide: PcStore, useValue: createFakePcStore() },
      { provide: DirectSignaling, useValue: signaling },
      // A server from before the extension: the session is renewed with a new offer.
      { provide: ScreenExtension, useValue: { extend: async () => Promise.reject(OLD_SERVER) } },
      { provide: PC_RTC_FACTORY, useValue: createPeer },
      { provide: AccountScope, useValue: { id: signal<string | null>('conta-1') } },
      {
        provide: PcScreenAccess,
        useValue: {
          allowed: signal(true),
          accountCanView: signal(true),
          touch: signal(false),
          blocks: () => false,
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(ScreenPage);
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;
  /** The screen area itself, while it has no image. */
  const action = () => root.querySelector<HTMLButtonElement>('button.ask')!;
  const icon = () => root.querySelector('button.ask svg');
  /** What the screen reader hears about the image. */
  const status = () => root.querySelector('.ui-visually-hidden[role="status"]')!.textContent.trim();
  async function open() {
    action().click();
    await flush();
    peer.channel.receive(JSON.stringify(MONITOR));
    fixture.detectChanges();
  }
  return { fixture, root, peer, createPeer, signaling, parent, action, icon, status, open, direct };
}

describe('Tela do PC (página)', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 640, height: 360, close: vi.fn() })),
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
      drawImage: vi.fn(),
    })) as never);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'wakeLock');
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
});
