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
import { PcAvailability } from '../../../core/modules/pc-availability';
import { SessionState } from '../../../core/session/session-state';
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

async function flush(times = 12): Promise<void> {
  for (let n = 0; n < times; n++) await Promise.resolve();
}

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
});
