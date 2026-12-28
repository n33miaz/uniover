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

describe('Tela do PC (página): offer refused by the API', () => {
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
