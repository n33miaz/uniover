import { TestBed } from '@angular/core/testing';
import { ApiProblem } from '../api-problem';
import { QR_PANEL_CONFIG } from './qr-login-panel';
import {
  config,
  settle,
  setVisibility,
  started,
  text,
  setupQrPanel,
} from './qr-login-panel.harness';

describe('QrLoginPanel', () => {
  const { api, auth, status, render } = setupQrPanel();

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
});
