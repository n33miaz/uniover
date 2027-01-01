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
import { PcScreenAccess } from '../data/screen-access';
import { ScreenExtension } from '../data/screen-extension';
import { createFakePcStore } from '../pc-test-kit';
import { ScreenPage } from './screen.page';
import { vi } from 'vitest';

const OLD_SERVER = new HttpErrorResponse({ status: 404 });

export class FakeChannel extends EventTarget {
  readonly send = vi.fn<(message: string) => void>();
  readonly close = vi.fn();
  binaryType = '';

  receive(data: string | ArrayBuffer): void {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }
}

export class FakeConnection extends EventTarget {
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
export const LAYOUT = 0x1234_abcd;
/** O que o PC manda assim que a sessão autoriza: o tamanho do monitor. */
export const MONITOR = {
  k: 's.mon',
  monitors: [{ id: 7, width: 1920, height: 1080, primary: true }],
  layout: LAYOUT,
};
export const TWO_MONITORS = {
  k: 's.mon',
  monitors: [
    { id: 3, width: 1280, height: 1024, primary: false },
    { id: 7, width: 1920, height: 1080, primary: true },
  ],
  layout: 0x0bad_cafe,
};

/** Um quadro com cabeçalho `UOSF` e SOF de 640 × 360 para o decodificador simulado. */
export function jpegFrame(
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

export async function flush(times = 12): Promise<void> {
  for (let n = 0; n < times; n++) await Promise.resolve();
}

/** A conta de um convidado, para exercitar a regra real de acesso em vez do dublê. */
export interface GuestAccess {
  readonly permissions: readonly string[];
}

export function setup({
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

/** O jsdom não decodifica nem desenha imagem: os dublês devolvem o `drawImage` observado. */
export function stubScreenImage(): ReturnType<typeof vi.fn> {
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ width: 640, height: 360, close: vi.fn() })),
  );
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
    drawImage,
  })) as never);
  return drawImage;
}

export function restoreScreenStubs(): void {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'wakeLock');
}
