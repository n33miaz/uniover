import {
  barValue,
  bar,
  buttonNamed,
  qrLink,
  settle,
  started,
  text,
  setupQrPanel,
} from './qr-login-panel.harness';

describe('QrLoginPanel', () => {
  const { api, auth, render } = setupQrPanel();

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
});
