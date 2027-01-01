import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, vi } from 'vitest';
import { AuthApi } from '../auth-api';
import { AuthService } from '../auth.service';
import { QR_PANEL_CONFIG, QrLoginPanel, QrPanelConfig } from './qr-login-panel';

export const approved = {
  status: 'approved',
  account: { displayName: 'Ana Souza', email: 'ana@exemplo.com' },
};
// Com validade de 10 s e margem de 2 s, cada QR fica 8 s na tela antes da troca.
export const config: QrPanelConfig = {
  autoStart: true,
  pollMs: 1_000,
  backoffMs: 5_000,
  renewLeadMs: 2_000,
  fallbackLifetimeMs: 20_000,
  retryBaseMs: 1_000,
  retryMaxMs: 4_000,
  quietFailures: 2,
  tickMs: 1_000,
  confirmWindowMs: 60_000,
};

export const started = (code: string, secret: string, expiresIn = 10) => ({
  code,
  pollSecret: secret,
  expiresAt: '2026-10-24T12:00:00Z',
  expiresIn,
});

/** Computador com mouse (ponteiro preciso com `hover`). */
function stubMedia() {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
}

export const buttonNamed = (el: HTMLElement, name: string) =>
  [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === name);

export async function settle(fixture: { detectChanges: () => void }, ms = 0) {
  await vi.advanceTimersByTimeAsync(ms);
  fixture.detectChanges();
}

export const text = (el: HTMLElement) => el.textContent?.replace(/\s+/g, ' ').trim() ?? '';
export const bar = (el: HTMLElement) => el.querySelector<HTMLElement>('[role="progressbar"]');
export const barValue = (el: HTMLElement) => Number(bar(el)?.getAttribute('aria-valuenow'));
export const qrLink = (el: HTMLElement) =>
  el.querySelector('app-qr-code svg path')?.getAttribute('d') ?? null;

export function setVisibility(state: 'hidden' | 'visible') {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  document.dispatchEvent(new Event('visibilitychange'));
}

/** Registers the mocks and hooks of one `describe`; call it first inside it. */
export function setupQrPanel() {
  const api = { qrStart: vi.fn(), qrPoll: vi.fn(), qrConfirm: vi.fn() };
  const status = signal<'anonymous' | 'pending' | 'authenticated'>('anonymous');
  const auth = {
    init: vi.fn(),
    status,
    signInWithTokens: vi.fn(),
    renew: vi.fn(),
    finishSignOut: vi.fn(),
  };

  beforeEach(() => {
    vi.useFakeTimers({ toNotFake: ['setImmediate', 'clearImmediate'] });
    stubMedia();
    api.qrStart.mockReset();
    api.qrPoll.mockReset().mockResolvedValue({ status: 'pending' });
    api.qrConfirm
      .mockReset()
      .mockResolvedValue({ status: 'approved', accessToken: 'jwt', expiresIn: 600 });
    auth.renew.mockReset().mockResolvedValue('renewed');
    auth.finishSignOut.mockReset().mockResolvedValue(true);
    auth.init.mockReset().mockResolvedValue(undefined);
    auth.signInWithTokens.mockReset().mockResolvedValue(undefined);
    status.set('anonymous');
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthApi, useValue: api },
        { provide: AuthService, useValue: auth },
        { provide: QR_PANEL_CONFIG, useValue: config },
      ],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Abre a tela: o primeiro QR é pedido sozinho, sem toque. */
  async function render() {
    const fixture = TestBed.createComponent(QrLoginPanel);
    const signedIn = vi.fn();
    fixture.componentInstance.signedIn.subscribe(signedIn);
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, el, signedIn };
  }

  return { api, auth, status, render };
}
