import { ApiProblem } from '../api-problem';
import { buttonNamed, qrLink, settle, started, text, setupQrPanel } from './qr-login-panel.harness';

describe('QrLoginPanel', () => {
  const { api, render } = setupQrPanel();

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
});
