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
}: {
  authorized?: boolean;
  screenAvailable?: boolean;
  guest?: GuestAccess;
  connected?: boolean;
} = {}) {
  const allowed = signal(authorized && screenAvailable);
  const accountCanView = signal(authorized);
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
      { provide: PcPrefs, useValue: { keepAwake: signal(true) } },
      { provide: BrowserFileDownload, useValue: { save: vi.fn() } },
      { provide: NativeShell, useValue: { isNativeShell: false } },
      { provide: DirectChannel, useValue: direct },
      { provide: PcStore, useValue: store },
      { provide: DirectSignaling, useValue: signaling },
      // A server from before the extension: the session is renewed with a new offer.
      { provide: ScreenExtension, useValue: { extend: async () => Promise.reject(OLD_SERVER) } },
      { provide: PC_RTC_FACTORY, useValue: createPeer },
      { provide: AccountScope, useValue: { id: signal<string | null>('conta-1') } },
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
            useValue: { allowed, accountCanView, touch: signal(false), blocks: () => false },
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
  return { fixture, root, createPeer, parent, action, icon, status, direct, store, telemetry };
}

describe('Tela do PC (página)', () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
      drawImage: vi.fn(),
    })) as never);
  });
  afterEach(() => {
    vi.restoreAllMocks();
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
});
