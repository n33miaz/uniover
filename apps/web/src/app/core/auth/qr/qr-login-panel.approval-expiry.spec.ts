import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { ApiProblem } from '../api-problem';
import { AuthApi } from '../auth-api';
import { AuthService } from '../auth.service';
import { QR_PANEL_CONFIG, QrLoginPanel, QrPanelConfig } from './qr-login-panel';

describe('QrLoginPanel', () => {
  const api = { qrStart: vi.fn(), qrPoll: vi.fn(), qrConfirm: vi.fn() };
  const status = signal<'anonymous' | 'pending' | 'authenticated'>('anonymous');
  const auth = {
    init: vi.fn(),
    status,
    signInWithTokens: vi.fn(),
    renew: vi.fn(),
    finishSignOut: vi.fn(),
  };
  const approved = {
    status: 'approved',
    account: { displayName: 'Ana Souza', email: 'ana@exemplo.com' },
  };
  // Com validade de 10 s e margem de 2 s, cada QR fica 8 s na tela antes da troca.
  const config: QrPanelConfig = {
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

  const started = (code: string, secret: string, expiresIn = 10) => ({
    code,
    pollSecret: secret,
    expiresAt: '2026-10-24T12:00:00Z',
    expiresIn,
  });

  /** Computador com mouse (ponteiro preciso com `hover`). */
  function stubMedia() {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
  }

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

  const buttonNamed = (el: HTMLElement, name: string) =>
    [...el.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === name,
    );

  async function settle(fixture: { detectChanges: () => void }, ms = 0) {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
  }

  const text = (el: HTMLElement) => el.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  function setVisibility(state: 'hidden' | 'visible') {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
    document.dispatchEvent(new Event('visibilitychange'));
  }

  describe('when nobody confirms before the approval expires', () => {
    const windowOf = (expiresIn?: number) => ({ ...approved, expiresIn });

    /** The phone approved the first QR; the second one is what replaces it. */
    async function renderApproved(expiresIn?: number) {
      api.qrStart
        .mockResolvedValueOnce(started('CODE1234CODE1234', 'primeiro', 120))
        .mockResolvedValue(started('OTHER567OTHER567', 'segundo', 120));
      api.qrPoll.mockResolvedValueOnce(windowOf(expiresIn));
      const view = await render();
      await settle(view.fixture, 1_000);
      expect(text(view.el)).toContain('Ana Souza');
      return view;
    }

    function expectAccountGone(el: HTMLElement) {
      expect(el.innerHTML).not.toContain('Ana Souza');
      expect(el.innerHTML).not.toContain('ana@exemplo.com');
    }

    it('takes the name and e-mail off the screen and shows a fresh QR', async () => {
      const { fixture, el, signedIn } = await renderApproved(40);
      await settle(fixture, 39_000);
      expect(text(el)).toContain('ana@exemplo.com');

      await settle(fixture, 1_000);
      expectAccountGone(el);
      expect(el.querySelector('app-qr-code svg path')).not.toBeNull();
      expect(api.qrStart).toHaveBeenCalledTimes(2);
      expect(api.qrConfirm).not.toHaveBeenCalled();
      expect(signedIn).not.toHaveBeenCalled();
      await settle(fixture, 1_000);
      expect(api.qrPoll).toHaveBeenLastCalledWith('segundo');
    });

    it('uses the configured window when the API does not say how long is left', async () => {
      const { fixture, el } = await renderApproved();
      await settle(fixture, 59_000);
      expect(text(el)).toContain('Ana Souza');
      await settle(fixture, 1_000);
      expectAccountGone(el);
    });

    it('takes the account off even when the fresh QR cannot be requested', async () => {
      const { fixture, el } = await renderApproved(40);
      api.qrStart.mockRejectedValue(new ApiProblem(0, 'network', 'x'));
      await settle(fixture, 40_000);
      expectAccountGone(el);
    });

    it('keeps the keyboard focus inside the panel', async () => {
      const { fixture, el } = await renderApproved(40);
      buttonNamed(el, 'Confirmar Entrada')!.focus();
      await settle(fixture, 40_000);
      expect(buttonNamed(el, 'Confirmar Entrada')).toBeUndefined();
      expect(el.contains(document.activeElement)).toBe(true);
    });

    it('expires in a hidden tab too, and asks for the fresh QR only when it is seen', async () => {
      const { fixture, el } = await renderApproved(40);
      setVisibility('hidden');
      await settle(fixture, 40_000);
      expectAccountGone(el);
      expect(api.qrStart).toHaveBeenCalledTimes(1);

      setVisibility('visible');
      await settle(fixture);
      expect(api.qrStart).toHaveBeenCalledTimes(2);
      expect(el.querySelector('app-qr-code svg path')).not.toBeNull();
    });

    it('checks the clock as soon as a suspended tab comes back', async () => {
      const { fixture, el } = await renderApproved(40);
      setVisibility('hidden');
      // The timers of a suspended page do not run while the clock moves on.
      vi.setSystemTime(Date.now() + 41_000);
      setVisibility('visible');
      await settle(fixture);
      expectAccountGone(el);
      expect(api.qrStart).toHaveBeenCalledTimes(2);
    });

    it('does not interrupt a confirmation on its way, and drops the account if it then fails', async () => {
      const { fixture, el } = await renderApproved(40);
      let fail: (reason: unknown) => void = () => undefined;
      api.qrConfirm.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
      await settle(fixture, 39_000);
      buttonNamed(el, 'Confirmar Entrada')!.click();
      await settle(fixture, 5_000);
      expect(text(el)).toContain('Pronto, entrando');
      expect(api.qrStart).toHaveBeenCalledTimes(1);

      fail(new ApiProblem(0, 'network', 'x'));
      await settle(fixture);
      expectAccountGone(el);
      expect(api.qrStart).toHaveBeenCalledTimes(2);
    });

    it('still expires after a confirmation that failed in time', async () => {
      const { fixture, el } = await renderApproved(40);
      api.qrConfirm.mockRejectedValueOnce(new ApiProblem(0, 'network', 'x'));
      buttonNamed(el, 'Confirmar Entrada')!.click();
      await settle(fixture);
      expect(text(el)).toContain('Ana Souza');
      await settle(fixture, 40_000);
      expectAccountGone(el);
    });

    it('leaves no timer behind when the screen goes away', async () => {
      const idle = vi.getTimerCount();
      const { fixture } = await renderApproved(40);
      fixture.destroy();
      expect(vi.getTimerCount()).toBe(idle);
      await settle({ detectChanges: () => undefined }, 60_000);
      expect(api.qrStart).toHaveBeenCalledTimes(1);
    });
  });
});
