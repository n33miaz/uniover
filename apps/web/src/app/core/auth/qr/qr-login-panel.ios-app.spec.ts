import {
  approved,
  buttonNamed,
  settle,
  setVisibility,
  started,
  text,
  setupQrPanel,
} from './qr-login-panel.harness';

describe('QrLoginPanel', () => {
  const { api, auth, render } = setupQrPanel();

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
