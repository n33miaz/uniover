import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  DirectChannel,
  DirectSignaling,
  PC_RTC_FACTORY,
} from '../../../core/direct/direct-channel';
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

function setup() {
  const allowed = signal(true);
  const keepAwake = signal(true);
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
      { provide: PcPrefs, useValue: { keepAwake } },
      { provide: NativeShell, useValue: { isNativeShell: false } },
      { provide: DirectChannel, useValue: direct },
      { provide: PcStore, useValue: createFakePcStore() },
      { provide: DirectSignaling, useValue: signaling },
      // A server from before the extension: the session is renewed with a new offer.
      { provide: ScreenExtension, useValue: { extend: async () => Promise.reject(OLD_SERVER) } },
      { provide: PC_RTC_FACTORY, useValue: createPeer },
      { provide: AccountScope, useValue: { id: signal('conta-1') } },
      {
        provide: PcScreenAccess,
        useValue: {
          allowed,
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
  async function open() {
    root.querySelector<HTMLButtonElement>('button.ask')!.click();
    await flush();
    peer.channel.receive(JSON.stringify(MONITOR));
    fixture.detectChanges();
  }
  return { fixture, root, peer, createPeer, signaling, allowed, keepAwake, open };
}

describe('Tela do PC (página): keeps the phone awake', () => {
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
    harness.createPeer.mockReturnValueOnce(harness.peer).mockReturnValueOnce(new FakeConnection());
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
