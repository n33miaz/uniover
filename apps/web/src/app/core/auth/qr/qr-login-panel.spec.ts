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
  const bar = (el: HTMLElement) => el.querySelector<HTMLElement>('[role="progressbar"]');
  const barValue = (el: HTMLElement) => Number(bar(el)?.getAttribute('aria-valuenow'));
  const qrLink = (el: HTMLElement) =>
    el.querySelector('app-qr-code svg path')?.getAttribute('d') ?? null;

  function setVisibility(state: 'hidden' | 'visible') {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
    document.dispatchEvent(new Event('visibilitychange'));
  }

  it('shows the QR with the link to the phone page and never puts the poll secret in it', async () => {
    api.qrStart.mockResolvedValue(started('CODE1234CODE1234', 'segredo-de-consulta'));
    const { el } = await render();

    expect(el.querySelector('app-qr-code svg path')).not.toBeNull();
    expect(el.querySelector('app-qr-code svg')?.getAttribute('aria-label')).toBe(
      'QR para entrar pelo celular',
    );
    // O texto do QR é só o link com o código público.
    expect(el.innerHTML).not.toContain('segredo-de-consulta');
  });

  it('asks for the QR by itself, with no tap, and shows one caption above it', async () => {
    api.qrStart.mockResolvedValue(started('CODE1234CODE1234', 'segredo-de-consulta'));
    const { fixture, el } = await render();

    expect(fixture.componentInstance.visible()).toBe(true);
    expect(api.qrStart).toHaveBeenCalledTimes(1);
    expect(el.querySelector('app-qr-code svg path')).not.toBeNull();
    expect(el.querySelectorAll('button')).toHaveLength(0);
    expect(text(el)).toBe('Entre com o QR');
    const caption = el.querySelector('.caption')!;
    const code = el.querySelector('app-qr-code')!;
    expect(caption.compareDocumentPosition(code) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('has no start button, no close button and no hint', async () => {
    api.qrStart.mockResolvedValue(started('CODE1234CODE1234', 'segredo-de-consulta'));
    const { el } = await render();
    expect(text(el)).not.toContain('Fechar');
    expect(text(el)).not.toContain('Entrar com o Celular');
    expect(text(el)).not.toContain('Escaneie');
    expect(el.querySelector('.hint')).toBeNull();
  });

  it('shows the caption and a skeleton while the first QR is on its way', async () => {
    api.qrStart.mockReturnValue(new Promise(() => undefined));
    const { el } = await render();
    expect(el.querySelector('app-loading-skeleton')).not.toBeNull();
    expect(el.querySelector('.caption')?.textContent?.trim()).toBe('Entre com o QR');
    expect(el.querySelector('.timer')).not.toBeNull();
  });

  it('does not take the focus from the field when the QR starts', async () => {
    api.qrStart.mockResolvedValue(started('CODE1234CODE1234', 'segredo-de-consulta'));
    const field = document.body.appendChild(document.createElement('input'));
    try {
      field.focus();
      const { el } = await render();
      expect(el.querySelector('app-qr-code')).not.toBeNull();
      expect(document.activeElement).toBe(field);
    } finally {
      field.remove();
    }
  });

  it('stays hidden and asks nothing when automatic start is off', async () => {
    TestBed.overrideProvider(QR_PANEL_CONFIG, { useValue: { ...config, autoStart: false } });
    const { fixture, el } = await render();
    await settle(fixture, 30_000);
    expect(api.qrStart).not.toHaveBeenCalled();
    expect(text(el)).toBe('');
  });

  it('asks nothing while the tab is hidden, and asks once when it is seen', async () => {
    api.qrStart.mockResolvedValue(started('CODE1234CODE1234', 'segredo-de-consulta'));
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const { fixture, el } = await render();
    await settle(fixture, 30_000);
    expect(api.qrStart).not.toHaveBeenCalled();
    expect(api.qrPoll).not.toHaveBeenCalled();

    setVisibility('visible');
    await settle(fixture);
    expect(api.qrStart).toHaveBeenCalledTimes(1);
    expect(el.querySelector('app-qr-code svg path')).not.toBeNull();
  });

  it('stays out of the way on a phone (no fine pointer) and for someone who already has a session', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const phone = await render();
    await settle(phone.fixture, 30_000);
    expect(api.qrStart).not.toHaveBeenCalled();
    expect(text(phone.el)).toBe('');

    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    status.set('authenticated');
    const signedAlready = await render();
    expect(api.qrStart).not.toHaveBeenCalled();
    expect(text(signedAlready.el)).toBe('');
  });

  it('still shows the QR while the session check is unresolved (pending), and drops it once the session turns out to be open', async () => {
    api.qrStart.mockResolvedValue(started('CODE1234CODE1234', 'segredo'));
    status.set('pending');
    const { fixture, el } = await render();
    expect(api.qrStart).toHaveBeenCalledTimes(1);
    expect(el.querySelector('app-qr-code svg path')).not.toBeNull();

    status.set('authenticated');
    await settle(fixture, 1_000);
    expect(el.querySelector('app-qr-code')).toBeNull();
    expect(text(el)).toBe('');
    const polls = api.qrPoll.mock.calls.length;
    await settle(fixture, 30_000);
    expect(api.qrStart).toHaveBeenCalledTimes(1);
    expect(api.qrPoll.mock.calls.length).toBe(polls);
  });

  it('comes back with a fresh QR when a session that opened elsewhere ends again', async () => {
    api.qrStart
      .mockResolvedValueOnce(started('CODE1234CODE1234', 'primeiro'))
      .mockResolvedValueOnce(started('OTHER567OTHER567', 'segundo'));
    status.set('pending');
    const { fixture, el } = await render();
    expect(api.qrStart).toHaveBeenCalledTimes(1);

    status.set('authenticated');
    await settle(fixture);
    expect(text(el)).toBe('');

    // A later refresh is refused: the page stays on sign-in, so the QR comes back by itself.
    status.set('anonymous');
    await settle(fixture);
    expect(api.qrStart).toHaveBeenCalledTimes(2);
    expect(el.querySelector('app-qr-code svg path')).not.toBeNull();
    await settle(fixture, 1_000);
    expect(api.qrPoll).toHaveBeenLastCalledWith('segundo');
  });

  it('asks for one QR only when the first session check ends signed out', async () => {
    api.qrStart.mockResolvedValue(started('CODE1234CODE1234', 'segredo'));
    status.set('pending');
    let checked: () => void = () => undefined;
    auth.init.mockReturnValue(new Promise<void>((resolve) => (checked = resolve)));
    const { fixture } = await render();
    expect(api.qrStart).not.toHaveBeenCalled();

    status.set('anonymous');
    checked();
    await settle(fixture);
    expect(api.qrStart).toHaveBeenCalledTimes(1);
  });

  it('polls with the secret and, on approval, shows the account and opens nothing until the computer confirms', async () => {
    api.qrStart.mockResolvedValue(started('CODE1234CODE1234', 'segredo-de-consulta'));
    const idle = vi.getTimerCount();
    const { fixture, el, signedIn } = await render();

    await settle(fixture, 1_000);
    expect(api.qrPoll).toHaveBeenCalledWith('segredo-de-consulta');

    api.qrPoll.mockResolvedValue(approved);
    await settle(fixture, 1_000);

    // Who approved is on the screen; no session yet, no more polls or new QRs while the person reads it.
    expect(text(el)).toContain('Ana Souza');
    expect(text(el)).toContain('ana@exemplo.com');
    expect(el.querySelector('app-qr-code')).toBeNull();
    expect(api.qrConfirm).not.toHaveBeenCalled();
    expect(auth.signInWithTokens).not.toHaveBeenCalled();
    expect(signedIn).not.toHaveBeenCalled();
    const polls = api.qrPoll.mock.calls.length;
    await settle(fixture, 50_000);
    expect(api.qrPoll.mock.calls.length).toBe(polls);
    expect(api.qrStart).toHaveBeenCalledTimes(1);

    buttonNamed(el, 'Confirmar Entrada')!.click();
    await settle(fixture);

    expect(api.qrConfirm).toHaveBeenCalledExactlyOnceWith('segredo-de-consulta');
    expect(auth.signInWithTokens).toHaveBeenCalledExactlyOnceWith({
      accessToken: 'jwt',
      expiresIn: 600,
    });
    expect(signedIn).toHaveBeenCalledTimes(1);
    expect(text(el)).toContain('Pronto, entrando');
    expect(vi.getTimerCount()).toBe(idle);
  });

  it('"Não Sou Eu" opens nothing and shows a fresh QR', async () => {
    api.qrStart
      .mockResolvedValueOnce(started('CODE1234CODE1234', 'primeiro'))
      .mockResolvedValueOnce(started('OTHER567OTHER567', 'segundo'));
    api.qrPoll.mockResolvedValueOnce(approved);
    const { fixture, el, signedIn } = await render();
    await settle(fixture, 1_000);

    buttonNamed(el, 'Não Sou Eu')!.click();
    await settle(fixture);

    expect(api.qrConfirm).not.toHaveBeenCalled();
    expect(signedIn).not.toHaveBeenCalled();
    expect(api.qrStart).toHaveBeenCalledTimes(2);
    expect(el.querySelector('app-qr-code svg path')).not.toBeNull();
    await settle(fixture, 1_000);
    expect(api.qrPoll).toHaveBeenLastCalledWith('segundo');
  });

  it('"Não Sou Eu" keeps the keyboard focus inside the panel', async () => {
    api.qrStart
      .mockResolvedValueOnce(started('CODE1234CODE1234', 'primeiro'))
      .mockResolvedValueOnce(started('OTHER567OTHER567', 'segundo'));
    api.qrPoll.mockResolvedValueOnce(approved);
    const { fixture, el } = await render();
    await settle(fixture, 1_000);

    const decline = buttonNamed(el, 'Não Sou Eu')!;
    decline.focus();
    expect(document.activeElement).toBe(decline);
    decline.click();
    await settle(fixture);

    expect(buttonNamed(el, 'Não Sou Eu')).toBeUndefined();
    expect(el.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
  });

  it('when the browser already holds a session, the confirmation opens nothing and the session is re-read', async () => {
    api.qrStart.mockResolvedValue(started('CODE1234CODE1234', 'segredo'));
    api.qrPoll.mockResolvedValueOnce(approved);
    api.qrConfirm.mockRejectedValue(new ApiProblem(409, 'qr-session-open', 'x'));
    const { fixture, el, signedIn } = await render();
    await settle(fixture, 1_000);

    buttonNamed(el, 'Confirmar Entrada')!.click();
    await settle(fixture);

    expect(auth.signInWithTokens).not.toHaveBeenCalled();
    expect(signedIn).not.toHaveBeenCalled();
    expect(auth.renew).toHaveBeenCalledTimes(1);
    expect(text(el)).toBe('');
    await settle(fixture, 30_000);
    expect(api.qrStart).toHaveBeenCalledTimes(1);
  });

  it('ends an unconfirmed sign-out before confirming; when it cannot, says so and lets the person try again', async () => {
    api.qrStart.mockResolvedValue(started('CODE1234CODE1234', 'segredo'));
    api.qrPoll.mockResolvedValueOnce(approved);
    auth.finishSignOut.mockResolvedValueOnce(false);
    const { fixture, el, signedIn } = await render();
    await settle(fixture, 1_000);

    buttonNamed(el, 'Confirmar Entrada')!.click();
    await settle(fixture);
    expect(api.qrConfirm).not.toHaveBeenCalled();
    expect(text(el)).toContain('Não foi possível confirmar. Tente de novo.');
    expect(text(el)).toContain('Ana Souza');

    buttonNamed(el, 'Confirmar Entrada')!.click();
    await settle(fixture);
    expect(auth.finishSignOut).toHaveBeenCalledTimes(2);
    expect(api.qrConfirm).toHaveBeenCalledTimes(1);
    expect(signedIn).toHaveBeenCalledTimes(1);
  });

  describe('after a 409 on confirmation, when the re-read finds no open session', () => {
    async function refusedConfirmation() {
      api.qrStart
        .mockResolvedValueOnce(started('CODE1234CODE1234', 'primeiro'))
        .mockResolvedValue(started('OTHER567OTHER567', 'segundo'));
      api.qrPoll.mockResolvedValueOnce(approved);
      api.qrConfirm.mockRejectedValue(new ApiProblem(409, 'qr-session-open', 'x'));
      const screen = await render();
      await settle(screen.fixture, 1_000);
      return screen;
    }

    async function confirm({ fixture, el }: Awaited<ReturnType<typeof render>>) {
      buttonNamed(el, 'Confirmar Entrada')!.click();
      await settle(fixture);
    }

    /** The re-read stays in flight until the test answers it. */
    function heldRenew() {
      let answer: (outcome: string) => void = () => undefined;
      auth.renew.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      return (outcome: string) => answer(outcome);
    }

    it('shows a fresh QR when the browser was already signed out and stays so', async () => {
      // The other session ended in between: the 401 leaves the status at `anonymous`, with no change to react to.
      auth.renew.mockResolvedValue('unauthenticated');
      const screen = await refusedConfirmation();
      await confirm(screen);

      expect(api.qrStart).toHaveBeenCalledTimes(2);
      expect(screen.el.querySelector('app-qr-code svg path')).not.toBeNull();
      await settle(screen.fixture, 1_000);
      expect(api.qrPoll).toHaveBeenLastCalledWith('segundo');
      expect(screen.signedIn).not.toHaveBeenCalled();
    });

    it('shows a fresh QR when the re-read gets no answer, and drops it once the session opens', async () => {
      auth.renew.mockImplementation(async () => {
        status.set('pending');
        return 'unavailable';
      });
      const screen = await refusedConfirmation();
      await confirm(screen);

      expect(api.qrStart).toHaveBeenCalledTimes(2);
      expect(screen.el.querySelector('app-qr-code svg path')).not.toBeNull();

      status.set('authenticated');
      await settle(screen.fixture);
      expect(text(screen.el)).toBe('');
    });

    it('stays out of the way when the re-read opens the session', async () => {
      auth.renew.mockImplementation(async () => {
        status.set('authenticated');
        return 'renewed';
      });
      const screen = await refusedConfirmation();
      await confirm(screen);
      await settle(screen.fixture, 30_000);

      expect(api.qrStart).toHaveBeenCalledTimes(1);
      expect(text(screen.el)).toBe('');
    });

    it('asks for one QR only when the status change already brought it back', async () => {
      status.set('pending');
      const answer = heldRenew();
      const screen = await refusedConfirmation();
      await confirm(screen);

      status.set('anonymous');
      await settle(screen.fixture);
      answer('unauthenticated');
      await settle(screen.fixture);

      expect(api.qrStart).toHaveBeenCalledTimes(2);
    });

    it('asks for nothing when the screen is gone before the re-read answers', async () => {
      const answer = heldRenew();
      const screen = await refusedConfirmation();
      await confirm(screen);

      screen.fixture.destroy();
      answer('unauthenticated');
      await vi.advanceTimersByTimeAsync(30_000);

      expect(api.qrStart).toHaveBeenCalledTimes(1);
    });
  });

  it('says so when the confirmation fails, keeps the account on screen and clears the notice on the next try', async () => {
    api.qrStart.mockResolvedValue(started('CODE1234CODE1234', 'segredo'));
    api.qrPoll.mockResolvedValueOnce(approved);
    api.qrConfirm.mockRejectedValueOnce(new ApiProblem(0, 'network', 'x'));
    const { fixture, el, signedIn } = await render();
    await settle(fixture, 1_000);

    buttonNamed(el, 'Confirmar Entrada')!.click();
    await settle(fixture);

    expect(signedIn).not.toHaveBeenCalled();
    expect(el.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
      'Não foi possível confirmar. Tente de novo.',
    );
    expect(text(el)).toContain('Ana Souza');

    buttonNamed(el, 'Confirmar Entrada')!.click();
    await settle(fixture);
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(signedIn).toHaveBeenCalledTimes(1);
  });

  it('a confirmation that comes too late gets a fresh QR instead of a dead end', async () => {
    api.qrStart
      .mockResolvedValueOnce(started('CODE1234CODE1234', 'primeiro'))
      .mockResolvedValueOnce(started('OTHER567OTHER567', 'segundo'));
    api.qrPoll.mockResolvedValueOnce(approved);
    api.qrConfirm.mockResolvedValue({ status: 'expired' });
    const { fixture, el, signedIn } = await render();
    await settle(fixture, 1_000);

    buttonNamed(el, 'Confirmar Entrada')!.click();
    await settle(fixture);

    expect(signedIn).not.toHaveBeenCalled();
    expect(api.qrStart).toHaveBeenCalledTimes(2);
    expect(el.querySelector('app-qr-code svg path')).not.toBeNull();
  });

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

  describe('automatic renewal', () => {
    it('swaps the QR shortly before each expiry, cycle after cycle, with a new secret each time', async () => {
      api.qrStart
        .mockResolvedValueOnce(started('CODE1234CODE1234', 'primeiro'))
        .mockResolvedValueOnce(started('OTHER567OTHER567', 'segundo'))
        .mockResolvedValueOnce(started('THIRD890THIRD890', 'terceiro'));
      const { fixture, el } = await render();
      const first = qrLink(el);

      await settle(fixture, 7_000);
      expect(api.qrStart).toHaveBeenCalledTimes(1);

      // Faltando a margem (2 s) para os 10 s de validade, o QR é trocado sem nenhum toque.
      await settle(fixture, 1_000);
      expect(api.qrStart).toHaveBeenCalledTimes(2);
      expect(qrLink(el)).not.toBe(first);
      await settle(fixture, 1_000);
      expect(api.qrPoll).toHaveBeenLastCalledWith('segundo');

      // E de novo no ciclo seguinte, contado a partir do QR novo.
      await settle(fixture, 7_000);
      expect(api.qrStart).toHaveBeenCalledTimes(3);
      await settle(fixture, 1_000);
      expect(api.qrPoll).toHaveBeenLastCalledWith('terceiro');
    });

    it('uses the expiry the API returns, not a fixed guess', async () => {
      api.qrStart.mockResolvedValue(started('CODE1234CODE1234', 'segredo', 30));
      const { fixture } = await render();

      await settle(fixture, 27_000);
      expect(api.qrStart).toHaveBeenCalledTimes(1);
      await settle(fixture, 1_000);
      expect(api.qrStart).toHaveBeenCalledTimes(2);
    });

    it('falls back to the expiry time, then to the configured lifetime, when the duration is unusable', async () => {
      vi.setSystemTime(new Date('2026-10-24T12:00:00Z'));
      api.qrStart
        .mockResolvedValueOnce({
          ...started('CODE1234CODE1234', 'a', 0),
          expiresAt: '2026-10-24T12:00:12Z',
        })
        .mockResolvedValue({ ...started('OTHER567OTHER567', 'b', 0), expiresAt: 'inválido' });
      const { fixture } = await render();

      // 12 s pelo horário de vencimento: troca aos 10 s.
      await settle(fixture, 9_000);
      expect(api.qrStart).toHaveBeenCalledTimes(1);
      await settle(fixture, 1_000);
      expect(api.qrStart).toHaveBeenCalledTimes(2);

      // Sem nada legível: a validade de reserva (20 s), trocada aos 18 s.
      await settle(fixture, 17_000);
      expect(api.qrStart).toHaveBeenCalledTimes(2);
      await settle(fixture, 1_000);
      expect(api.qrStart).toHaveBeenCalledTimes(3);
    });

    it('renews at once when the server says the request expired', async () => {
      api.qrStart
        .mockResolvedValueOnce(started('CODE1234CODE1234', 'primeiro'))
        .mockResolvedValueOnce(started('OTHER567OTHER567', 'segundo'));
      api.qrPoll.mockResolvedValueOnce({ status: 'expired' });
      const { fixture } = await render();

      await settle(fixture, 1_000);

      expect(api.qrStart).toHaveBeenCalledTimes(2);
    });

    it('when the phone refuses, says so above a fresh QR instead of a dead end', async () => {
      api.qrStart
        .mockResolvedValueOnce(started('CODE1234CODE1234', 'primeiro'))
        .mockResolvedValueOnce(started('OTHER567OTHER567', 'segundo'))
        .mockResolvedValueOnce(started('THIRD890THIRD890', 'terceiro'));
      api.qrPoll.mockResolvedValueOnce({ status: 'denied' });
      const { fixture, el } = await render();

      await settle(fixture, 1_000);
      expect(text(el)).toContain('Recusado no celular');
      expect(auth.signInWithTokens).not.toHaveBeenCalled();
      expect(api.qrStart).toHaveBeenCalledTimes(2);
      expect(el.querySelector('app-qr-code svg path')).not.toBeNull();
      expect(buttonNamed(el, 'Gerar Outro QR')).toBeUndefined();

      // Na troca seguinte o aviso sai.
      await settle(fixture, 8_000);
      expect(api.qrStart).toHaveBeenCalledTimes(3);
      expect(text(el)).not.toContain('Recusado no celular');
    });
  });

  describe('the time bar', () => {
    it('is a labelled progress bar that drains until the swap and fills again with each new QR', async () => {
      api.qrStart
        .mockResolvedValueOnce(started('CODE1234CODE1234', 'primeiro'))
        .mockResolvedValueOnce(started('OTHER567OTHER567', 'segundo'));
      const { fixture, el } = await render();

      expect(bar(el)?.getAttribute('aria-label')).toBe('Tempo até o próximo QR');
      expect(bar(el)?.getAttribute('aria-valuemin')).toBe('0');
      expect(bar(el)?.getAttribute('aria-valuemax')).toBe('100');
      // Sem região viva: nada é anunciado a cada passo.
      expect(bar(el)?.getAttribute('aria-live')).toBeNull();
      expect(barValue(el)).toBe(100);
      expect(bar(el)?.getAttribute('aria-valuetext')).toBe('Novo QR em 8 s');

      await settle(fixture, 2_000);
      expect(barValue(el)).toBe(75);
      await settle(fixture, 4_000);
      expect(barValue(el)).toBe(25);
      expect(bar(el)?.getAttribute('aria-valuetext')).toBe('Novo QR em 2 s');

      await settle(fixture, 2_000);
      expect(api.qrStart).toHaveBeenCalledTimes(2);
      expect(barValue(el)).toBe(100);
      await settle(fixture, 4_000);
      expect(barValue(el)).toBe(50);
    });

    it('draws the remaining time through a theme-free custom property', async () => {
      api.qrStart.mockResolvedValue(started('CODE1234CODE1234', 'segredo'));
      const { fixture, el } = await render();
      const fill = () =>
        el.querySelector<HTMLElement>('.timer-fill')!.style.getPropertyValue('--qr-left');

      expect(fill()).toBe('1');
      await settle(fixture, 4_000);
      expect(fill()).toBe('0.5');
    });
  });

  describe('a hidden tab', () => {
    it('pauses polls, renewals and the bar, and gets a fresh QR at once when it comes back stale', async () => {
      api.qrStart
        .mockResolvedValueOnce(started('CODE1234CODE1234', 'primeiro'))
        .mockResolvedValueOnce(started('OTHER567OTHER567', 'segundo'));
      const idle = vi.getTimerCount();
      const { fixture, el } = await render();
      await settle(fixture, 1_000);
      expect(api.qrPoll).toHaveBeenCalledTimes(1);
      const first = qrLink(el);

      setVisibility('hidden');
      expect(vi.getTimerCount()).toBe(idle);
      await settle(fixture, 30_000);
      expect(api.qrPoll).toHaveBeenCalledTimes(1);
      expect(api.qrStart).toHaveBeenCalledTimes(1);

      setVisibility('visible');
      await settle(fixture);
      expect(api.qrStart).toHaveBeenCalledTimes(2);
      expect(qrLink(el)).not.toBe(first);
      expect(barValue(el)).toBe(100);
      await settle(fixture, 1_000);
      expect(api.qrPoll).toHaveBeenLastCalledWith('segundo');
    });

    it('keeps a QR that is still fresh and resumes from where it was', async () => {
      api.qrStart.mockResolvedValue(started('CODE1234CODE1234', 'primeiro'));
      const { fixture, el } = await render();

      setVisibility('hidden');
      await settle(fixture, 2_000);
      setVisibility('visible');
      await settle(fixture);

      expect(api.qrStart).toHaveBeenCalledTimes(1);
      expect(api.qrPoll).toHaveBeenCalledTimes(1);
      expect(barValue(el)).toBe(75);
      await settle(fixture, 6_000);
      expect(api.qrStart).toHaveBeenCalledTimes(2);
    });

    it('does not throw away an approval that arrives while the tab is hidden', async () => {
      api.qrStart.mockResolvedValue(started('CODE1234CODE1234', 'primeiro'));
      let answer: (value: unknown) => void = () => undefined;
      api.qrPoll.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      const { fixture, el, signedIn } = await render();
      await settle(fixture, 1_000);

      setVisibility('hidden');
      answer(approved);
      await settle(fixture);
      setVisibility('visible');
      await settle(fixture);
      expect(text(el)).toContain('Ana Souza');
      expect(signedIn).not.toHaveBeenCalled();
      expect(api.qrStart).toHaveBeenCalledTimes(1);
    });

    it.each(['expired', 'denied'])(
      'does not ask for a new QR while hidden when a poll already on its way answers %s',
      async (answerStatus) => {
        api.qrStart
          .mockResolvedValueOnce(started('CODE1234CODE1234', 'primeiro'))
          .mockResolvedValueOnce(started('OTHER567OTHER567', 'segundo'));
        let answer: (value: unknown) => void = () => undefined;
        api.qrPoll.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
        const { fixture, el } = await render();
        await settle(fixture, 1_000);

        setVisibility('hidden');
        answer({ status: answerStatus });
        await settle(fixture, 30_000);
        expect(api.qrStart).toHaveBeenCalledTimes(1);

        setVisibility('visible');
        await settle(fixture);
        expect(api.qrStart).toHaveBeenCalledTimes(2);
        expect(el.querySelector('app-qr-code svg path')).not.toBeNull();
        if (answerStatus === 'denied') expect(text(el)).toContain('Recusado no celular');
      },
    );

    it('coming back while the first QR is still on its way waits for it instead of asking twice', async () => {
      let deliver: (value: unknown) => void = () => undefined;
      api.qrStart.mockReturnValueOnce(new Promise((resolve) => (deliver = resolve)));
      const { fixture, el } = await render();
      expect(api.qrStart).toHaveBeenCalledTimes(1);

      setVisibility('hidden');
      await settle(fixture, 1_000);
      setVisibility('visible');
      await settle(fixture);
      expect(api.qrStart).toHaveBeenCalledTimes(1);

      deliver(started('CODE1234CODE1234', 'primeiro'));
      await settle(fixture);
      expect(el.querySelector('app-qr-code svg path')).not.toBeNull();
      await settle(fixture, 1_000);
      expect(api.qrPoll).toHaveBeenCalledWith('primeiro');
      expect(api.qrStart).toHaveBeenCalledTimes(1);
    });
  });

  describe('when the QR cannot be requested', () => {
    it('retries quietly with growing waits, then shows the QR without ever flashing an error', async () => {
      api.qrStart
        .mockRejectedValueOnce(new ApiProblem(0, 'network', 'x'))
        .mockRejectedValueOnce(new ApiProblem(0, 'network', 'x'))
        .mockResolvedValueOnce(started('CODE1234CODE1234', 'segredo'));
      const { fixture, el } = await render();

      expect(text(el)).not.toContain('Não foi possível');
      expect(el.querySelector('.ui-skeleton')).not.toBeNull();
      await settle(fixture, 1_000);
      expect(api.qrStart).toHaveBeenCalledTimes(2);
      expect(text(el)).not.toContain('Não foi possível');

      // A segunda espera dobra (2 s).
      await settle(fixture, 1_000);
      expect(api.qrStart).toHaveBeenCalledTimes(2);
      await settle(fixture, 1_000);
      expect(api.qrStart).toHaveBeenCalledTimes(3);
      expect(el.querySelector('app-qr-code svg path')).not.toBeNull();
    });

    it('keeps the current QR on screen while a renewal fails and it is still valid', async () => {
      api.qrStart
        .mockResolvedValueOnce(started('CODE1234CODE1234', 'primeiro'))
        .mockRejectedValueOnce(new ApiProblem(0, 'network', 'x'))
        .mockResolvedValueOnce(started('OTHER567OTHER567', 'segundo'));
      const { fixture, el } = await render();
      const first = qrLink(el);

      await settle(fixture, 8_000);
      expect(api.qrStart).toHaveBeenCalledTimes(2);
      expect(qrLink(el)).toBe(first);
      expect(text(el)).not.toContain('Não foi possível');

      await settle(fixture, 1_000);
      expect(api.qrStart).toHaveBeenCalledTimes(3);
      expect(qrLink(el)).not.toBe(first);
    });

    it('after several failures in a row, says so with a retry, and still keeps trying on its own', async () => {
      api.qrStart.mockRejectedValue(new ApiProblem(0, 'network', 'x'));
      const { fixture, el } = await render();
      // Falhas: 1 (já), 2 (após 1 s), 3 (após mais 2 s): passa do tolerado (2).
      await settle(fixture, 1_000);
      expect(text(el)).not.toContain('Não foi possível');
      await settle(fixture, 2_000);
      expect(api.qrStart).toHaveBeenCalledTimes(3);
      expect(el.querySelector('[role="alert"]')?.textContent).toContain(
        'Não foi possível gerar o QR',
      );

      // A espera tem teto (4 s) e as tentativas seguem; quando a API volta, o QR aparece.
      api.qrStart.mockResolvedValue(started('CODE1234CODE1234', 'segredo'));
      await settle(fixture, 4_000);
      expect(api.qrStart).toHaveBeenCalledTimes(4);
      expect(el.querySelector('app-qr-code svg path')).not.toBeNull();
    });

    it('lets the person retry at once from the error, and the retry button keeps the focus where it was', async () => {
      api.qrStart.mockRejectedValue(new ApiProblem(0, 'network', 'x'));
      const { fixture, el } = await render();
      await settle(fixture, 3_000);
      const retry = buttonNamed(el, 'Tentar de Novo')!;
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      retry.dispatchEvent(down);
      expect(down.defaultPrevented).toBe(true);

      api.qrStart.mockResolvedValue(started('CODE1234CODE1234', 'segredo'));
      retry.click();
      await settle(fixture);
      expect(el.querySelector('app-qr-code svg path')).not.toBeNull();
    });

    it('waits at least the calm period when the API answers 429', async () => {
      api.qrStart
        .mockRejectedValueOnce(new ApiProblem(429, 'rate-limited', 'x'))
        .mockResolvedValueOnce(started('CODE1234CODE1234', 'segredo'));
      const { fixture } = await render();

      await settle(fixture, 4_000);
      expect(api.qrStart).toHaveBeenCalledTimes(1);
      await settle(fixture, 1_000);
      expect(api.qrStart).toHaveBeenCalledTimes(2);
    });
  });

  it('keeps polling through a network blip, and waits longer when the API asks for calm', async () => {
    api.qrStart.mockResolvedValue(started('CODE1234CODE1234', 'segredo', 60));
    api.qrPoll
      .mockRejectedValueOnce(new ApiProblem(0, 'network', 'x'))
      .mockRejectedValueOnce(new ApiProblem(429, 'rate-limited', 'x'))
      .mockResolvedValue({ status: 'pending' });
    const { fixture, el } = await render();

    await settle(fixture, 1_000);
    await settle(fixture, 1_000);
    expect(api.qrPoll).toHaveBeenCalledTimes(2);
    expect(text(el)).not.toContain('Não foi possível');

    // Depois do 429 a próxima consulta espera o recuo (5 s), não 1 s.
    await settle(fixture, 4_000);
    expect(api.qrPoll).toHaveBeenCalledTimes(2);
    await settle(fixture, 1_000);
    expect(api.qrPoll).toHaveBeenCalledTimes(3);
  });

  describe('when the screen goes away', () => {
    it('stops listening to the tab', async () => {
      api.qrStart.mockReturnValue(new Promise(() => undefined));
      const remove = vi.spyOn(document, 'removeEventListener');
      const { fixture } = await render();
      fixture.destroy();
      expect(remove).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    });

    it('stops polling and renewing', async () => {
      api.qrStart.mockResolvedValue(started('CODE1234CODE1234', 'segredo', 60));
      const { fixture } = await render();

      fixture.destroy();
      await vi.advanceTimersByTimeAsync(120_000);

      expect(api.qrPoll).not.toHaveBeenCalled();
      expect(api.qrStart).toHaveBeenCalledTimes(1);
    });

    it('leaves no timer behind: not the poll, not the bar, not a retry', async () => {
      api.qrStart.mockResolvedValue(started('CODE1234CODE1234', 'segredo'));
      const idle = vi.getTimerCount();
      const { fixture } = await render();
      await settle(fixture, 9_000);
      expect(api.qrStart).toHaveBeenCalledTimes(2);
      // Uma espera (consulta ou troca) e o relógio da barra, nunca um par por QR já mostrado.
      expect(vi.getTimerCount()).toBe(idle + 2);

      fixture.destroy();
      expect(vi.getTimerCount()).toBe(idle);
    });

    it('also clears a pending retry after a failure', async () => {
      api.qrStart.mockRejectedValue(new ApiProblem(429, 'rate-limited', 'x'));
      const idle = vi.getTimerCount();
      const { fixture } = await render();
      // A nova tentativa espera (o "gerando" da tela também pode ter os seus temporizadores).
      expect(vi.getTimerCount()).toBeGreaterThan(idle);

      fixture.destroy();
      expect(vi.getTimerCount()).toBe(idle);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(api.qrStart).toHaveBeenCalledTimes(1);
    });
  });

  it('holds the square of the QR as a busy skeleton while the code is requested, then swaps it for the QR', async () => {
    let finish: (value: ReturnType<typeof started>) => void = () => undefined;
    api.qrStart.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { fixture, el } = await render();

    const status = el.querySelector('app-loading-frame[aria-busy="true"]');
    expect(status).not.toBeNull();
    expect(el.querySelector('.ui-skeleton.square')).not.toBeNull();
    expect(el.querySelector('app-qr-code')).toBeNull();

    finish(started('CODE1234CODE1234', 'segredo-de-consulta'));
    await settle(fixture);
    expect(el.querySelector('[aria-busy="true"]')).toBeNull();
    expect(el.querySelector('.ui-skeleton')).toBeNull();
    expect(el.querySelector('app-qr-code svg path')).not.toBeNull();
  });

  describe('in the app of the Home Screen of an iPhone', () => {
    const IPHONE =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
    const writeText = vi.fn();

    beforeEach(() => {
      writeText.mockReset().mockResolvedValue(undefined);
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('standalone') }));
      vi.stubGlobal('navigator', { userAgent: IPHONE, clipboard: { writeText } });
      api.qrStart.mockResolvedValue(started('AbC_123-xyz45678', 'segredo-de-consulta'));
    });

    async function askForCode() {
      const view = await render();
      buttonNamed(view.el, 'Entrar pelo App Antigo')!.click();
      await settle(view.fixture);
      return view;
    }

    it('offers the old app and asks the server for nothing until it is touched', async () => {
      const { el, fixture } = await render();
      expect(buttonNamed(el, 'Entrar pelo App Antigo')).toBeDefined();
      expect(fixture.componentInstance.visible()).toBe(false);
      expect(api.qrStart).not.toHaveBeenCalled();
    });

    it('stays out of the browser of the same iPhone', async () => {
      vi.stubGlobal('matchMedia', () => ({ matches: false }));
      const { el } = await render();
      expect(el.querySelector('button')).toBeNull();
    });

    it('shows the code to copy, no QR, and never the poll secret', async () => {
      const { el, fixture } = await askForCode();
      expect(el.querySelector('app-qr-code')).toBeNull();
      expect(el.querySelector('.code')?.textContent?.trim()).toBe('AbC_ 123- xyz4 5678');
      expect(el.innerHTML).not.toContain('segredo-de-consulta');
      buttonNamed(el, 'Copiar Código')!.click();
      await settle(fixture);
      expect(writeText).toHaveBeenCalledWith('AbC_123-xyz45678');
      expect(text(el)).toContain('Código copiado');
    });

    it('finds the approval on the way back, even past the time to change the code', async () => {
      const { el, fixture } = await askForCode();
      setVisibility('hidden');
      await settle(fixture, 30_000);
      api.qrPoll.mockResolvedValue({ ...approved, expiresIn: 40 });
      setVisibility('visible');
      await settle(fixture);
      expect(api.qrStart).toHaveBeenCalledTimes(1);
      expect(text(el)).toContain('Ana Souza');
      buttonNamed(el, 'Confirmar Entrada')!.click();
      await settle(fixture);
      expect(api.qrConfirm).toHaveBeenCalledWith('segredo-de-consulta');
      expect(auth.signInWithTokens).toHaveBeenCalled();
    });

    it('changes a code that ran out while the app was away, without an error', async () => {
      const { el, fixture } = await askForCode();
      setVisibility('hidden');
      await settle(fixture, 30_000);
      api.qrPoll.mockResolvedValue({ status: 'expired' });
      api.qrStart.mockResolvedValue(started('ZyX_987-cba87654', 'outro-segredo'));
      setVisibility('visible');
      await settle(fixture);
      expect(el.querySelector('.code')?.textContent?.trim()).toBe('ZyX_ 987- cba8 7654');
      expect(el.querySelector('[role="alert"]')).toBeNull();
    });
  });
});
