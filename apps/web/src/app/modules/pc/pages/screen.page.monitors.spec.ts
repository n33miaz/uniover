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

function setup({ connected = true }: { connected?: boolean } = {}) {
  const direct = {
    pcSessionId: signal<string | null>(connected ? 'sessao-pc' : null),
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
  const requests = () =>
    peer.channel.send.mock.calls
      .map(([text]) => JSON.parse(text) as Record<string, unknown>)
      .filter((message) => message['k'] === 's.get');
  async function open() {
    action().click();
    await flush();
    peer.channel.receive(JSON.stringify(MONITOR));
    fixture.detectChanges();
  }
  return { fixture, root, peer, createPeer, signaling, action, requests, open };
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
});
