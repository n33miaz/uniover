import {
  approved,
  barValue,
  qrLink,
  settle,
  setVisibility,
  started,
  text,
  setupQrPanel,
} from './qr-login-panel.harness';

describe('QrLoginPanel', () => {
  const { api, render } = setupQrPanel();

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
});
