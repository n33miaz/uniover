import { ApiProblem } from '../api-problem';
import {
  approved,
  buttonNamed,
  settle,
  started,
  text,
  setupQrPanel,
} from './qr-login-panel.harness';

describe('QrLoginPanel', () => {
  const { api, auth, status, render } = setupQrPanel();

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
});
