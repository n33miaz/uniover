import { HttpErrorResponse } from '@angular/common/http';
import { makeTv } from '../tv-test-kit';
import { TvAddFlowState } from '../data/tv-add-flow';
import {
  SAMSUNG,
  OTHER,
  ANDROID,
  CONFIRM,
  api,
  permission,
  store,
  fixture,
  root,
  settle,
  text,
  button,
  title,
  screen,
  cards,
  names,
  way,
  openWays,
  resetTvAddFlow,
  mount,
  toAccept,
} from './tv-add-flow-test-kit';

describe('TvAddFlow', () => {
  beforeEach(resetTvAddFlow);

  /** How much of the line around the TV is left, from 1 to 0. */
  const timeLeft = () =>
    Number(root.querySelector<SVGElement>('.time')?.style.getPropertyValue('--left'));

  /** A espera como a do serviço, em poucas leituras: aceita quando a TV deixa de pedir o "Permitir". */
  const pollTimes = (times: number) =>
    permission.waitForGrant.mockImplementation(async (stillNeeded: () => Promise<boolean>) => {
      for (let i = 0; i < times; i++) if (!(await stillNeeded())) return true;
      return false;
    });

  it('lets the person connect a TV the PC does not drive yet, with no question when it drives none', async () => {
    await mount([OTHER]);
    let switched!: (value: unknown) => void;
    api.select.mockReturnValue(new Promise((done) => (switched = done)));
    cards()[0].click();
    await settle();
    expect(api.select).toHaveBeenCalledWith('pc-casa', 'n2');
    expect(title()).toBe('Conectando');
    expect(text()).toContain('O PC está passando para esta TV');
    switched('not_found');
    await settle();
  });

  it('asks before the PC leaves the TV it controls, then switches and asks the new one', async () => {
    await mount([SAMSUNG, OTHER]);
    cards()[1].click();
    await settle();
    expect(title()).toBe('Trocar de TV?');
    expect(screen()).toBe('2');
    expect(text()).toContain('pc-de-casa-2 controla uma por vez.');
    expect(api.select).not.toHaveBeenCalled();
    button('Voltar')?.click();
    await settle();
    expect(title()).toBe('Toque na sua TV');

    cards()[1].click();
    await settle();
    let switched!: (value: unknown) => void;
    api.select.mockReturnValue(new Promise((done) => (switched = done)));
    api.scan.mockResolvedValue({
      status: 'ok',
      items: [
        { ...SAMSUNG, controlled: false },
        { ...OTHER, controlled: true },
      ],
    });
    button('Trocar')?.click();
    await settle();
    // Nothing is asked on the TV while the PC switches: the heading must not tell the person to accept there yet.
    expect(title()).toBe('Conectando');
    switched('ok');
    await settle();
    expect(api.create).toHaveBeenCalledWith('pc-casa', 'TCL S65');
    expect(title()).toBe('Digite o código da TV');
  });

  it('asks the new TV to accept when the PC already had a TV in the app', async () => {
    store.tvs.set([makeTv('casa', { isDefault: true, agentSlug: 'pc-casa' })]);
    api.pcs.mockResolvedValue([{ slug: 'pc-casa', name: 'pc-de-casa-2', online: true }]);
    await mount([OTHER]);
    api.scan.mockResolvedValue({ status: 'ok', items: [{ ...OTHER, controlled: true }] });
    await toAccept();
    expect(api.create).not.toHaveBeenCalled();
    expect(title()).toBe('Digite o código da TV');
    expect(api.pair).toHaveBeenCalledWith('casa', undefined);
  });

  it('says the chosen TV left the network and offers to search again', async () => {
    await mount([OTHER]);
    api.select.mockResolvedValue('not_found');
    await toAccept();
    expect(title()).toBe('A TV sumiu da rede');
    button('Procurar de novo')?.click();
    await settle();
    expect(api.scan).toHaveBeenCalledTimes(2);
    expect(title()).toBe('Toque na sua TV');
  });

  it('says what to do when the PC cannot switch TVs', async () => {
    await mount([OTHER]);
    api.select.mockResolvedValue('unsupported');
    await toAccept();
    expect(title()).toBe('O PC precisa de atualização');
    api.select.mockResolvedValue('offline');
    button('Tentar de novo')?.click();
    await settle();
    expect(title()).toBe('O PC não respondeu');
  });

  it('says so when the PC never shows the chosen TV as its own after switching', async () => {
    await mount([OTHER]);
    fixture.componentRef.injector.get(TvAddFlowState).switchMs = 0;
    await toAccept();
    expect(title()).toBe('O PC não trocou de TV');
    expect(api.create).not.toHaveBeenCalled();
  });

  it('drops a confirmation search the PC holds while it restarts and searches again', async () => {
    await mount([OTHER]);
    const state = fixture.componentRef.injector.get(TvAddFlowState);
    state.switchScanMs = 10;
    state.switchPollMs = 0;
    // The first confirmation search reaches the closing connector and never answers; the next one sees the switch.
    api.scan
      .mockReturnValueOnce(new Promise(() => undefined))
      .mockResolvedValue({ status: 'ok', items: [{ ...OTHER, controlled: true }] });
    await toAccept();
    // Well under the 40 s a step waits: only the short deadline of each confirmation search lets this pass.
    await vi.waitFor(() => expect(api.create).toHaveBeenCalledWith('pc-casa', 'TCL S65'), {
      timeout: 2_000,
    });
    expect(api.scan).toHaveBeenNthCalledWith(2, 'pc-casa', 10);
    expect(title()).not.toBe('O PC não respondeu');
  });

  it('creates the TV and waits for "Allow" on a Samsung with a 60 s countdown', async () => {
    await mount();
    await toAccept();
    expect(api.create).toHaveBeenCalledWith('pc-casa', 'Samsung UN50');
    expect(permission.ask).toHaveBeenCalledWith('nova');
    expect(permission.waitForGrant).toHaveBeenCalledWith(expect.any(Function), {
      timeoutMs: 60_000,
      stop: expect.any(Function),
    });
    expect(title()).toBe('Aceite na TV');
    expect(timeLeft()).toBe(1);
  });

  it('waits as long as the allowSeconds input says', async () => {
    await mount([SAMSUNG], 5);
    await toAccept();
    expect(permission.waitForGrant).toHaveBeenCalledWith(expect.any(Function), {
      timeoutMs: 5000,
      stop: expect.any(Function),
    });
    expect(timeLeft()).toBe(1);
  });

  it('counts the seconds down while it waits', async () => {
    vi.useFakeTimers();
    try {
      await mount();
      await toAccept();
      vi.advanceTimersByTime(3000);
      fixture.detectChanges();
      expect(timeLeft()).toBeCloseTo(57 / 60);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets the person confirm "Allow" during the countdown and stops waiting', async () => {
    await mount();
    await toAccept();
    const confirm = button(CONFIRM);
    expect(confirm).toBeDefined();
    confirm?.click();
    await settle();
    expect(text()).toContain('TV conectada');
    expect(screen()).toBe('3');
    expect(root.querySelector('.time')).toBeNull();
  });

  it('hides the confirmation once the API shows the prompt as pending', async () => {
    await mount();
    permission.waitForGrant.mockImplementation(async (stillNeeded: () => Promise<boolean>) => {
      await stillNeeded();
      return new Promise(() => undefined);
    });
    await toAccept();
    expect(api.permissionNeeded).toHaveBeenCalledWith('nova');
    expect(root.querySelector('.time')).not.toBeNull();
    expect(button(CONFIRM)).toBeUndefined();
  });

  it('asks the person to confirm when the prompt ended and the API never showed it', async () => {
    await mount();
    api.permissionNeeded.mockResolvedValue(false);
    pollTimes(2);
    await toAccept();
    expect(text()).toContain('O aviso sumiu da TV');
    button('Mostrar de novo')?.click();
    await settle();
    expect(permission.ask).toHaveBeenCalledTimes(2);
    expect(api.create).toHaveBeenCalledTimes(1);
    button(CONFIRM)?.click();
    await settle();
    expect(text()).toContain('TV conectada');
  });

  it('finishes on its own when the API shows the prompt and then no longer does', async () => {
    await mount();
    api.permissionNeeded.mockResolvedValueOnce(true).mockResolvedValue(false);
    pollTimes(3);
    await toAccept();
    expect(text()).toContain('TV conectada');
  });

  it('says the prompt expired while the API still shows it and asks again on retry', async () => {
    await mount();
    pollTimes(2);
    await toAccept();
    expect(title()).toBe('O aviso sumiu da TV');
    expect(button(CONFIRM)).toBeUndefined();
    api.permissionNeeded.mockResolvedValueOnce(true).mockResolvedValue(false);
    pollTimes(3);
    button('Mostrar de novo')?.click();
    await settle();
    expect(permission.ask).toHaveBeenCalledTimes(2);
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(text()).toContain('TV conectada');
  });

  it('pairs an Android TV with the code shown on it', async () => {
    await mount([ANDROID]);
    await toAccept();
    expect(text()).toContain('Digite o código da TV');
    expect(permission.ask).not.toHaveBeenCalled();
    expect(api.pair).toHaveBeenCalledWith('nova', undefined);
    const field = root.querySelector<HTMLInputElement>('#tv-add-code')!;
    field.value = 'a3-f0';
    field.dispatchEvent(new Event('input'));
    await settle();
    expect(field.value).toBe('A3F0');
    expect([...root.querySelectorAll('.boxes b')].map((box) => box.textContent)).toEqual([
      ...'A3F0',
      '',
      '',
    ]);
    expect(api.pair).toHaveBeenCalledTimes(1);
    field.value = 'a3-f0 9c';
    field.dispatchEvent(new Event('input'));
    expect(field.value).toBe('A3F09C');
    await settle();
    expect(api.pair).toHaveBeenLastCalledWith('nova', 'A3F09C');
    expect(text()).toContain('TV conectada');
  });

  it('drops the pending pairing when the person goes back from the code', async () => {
    await mount([ANDROID]);
    await toAccept();
    root.querySelector<HTMLButtonElement>('button.back')?.click();
    await settle();
    expect(api.cancelPair).toHaveBeenCalledWith('nova');
    expect(title()).toBe('Toque na sua TV');
  });

  it('says when the PC already has a TV', async () => {
    await mount();
    api.create.mockRejectedValue(new HttpErrorResponse({ status: 409 }));
    await toAccept();
    expect(text()).toContain('Este PC já controla uma TV.');
  });

  it('says when the TV does not answer the PC and asks again on retry', async () => {
    await mount();
    permission.ask.mockResolvedValueOnce('unreachable');
    await toAccept();
    expect(title()).toBe('A TV não respondeu');
    button('Tentar de novo')?.click();
    await settle();
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(permission.ask).toHaveBeenCalledTimes(2);
    expect(root.querySelector('.time')).not.toBeNull();
  });

  describe('focus inside a step', () => {
    const focused = () => document.activeElement as HTMLElement | null;
    const flush = async () => {
      await settle();
      await fixture.whenStable();
    };

    afterEach(() => root?.remove());

    it('moves the focus to the question when the Samsung prompt ends without an answer', async () => {
      api.permissionNeeded.mockResolvedValue(false);
      let expire!: (granted: boolean) => void;
      permission.waitForGrant.mockReturnValue(new Promise((done) => (expire = done)));
      await mount();
      document.body.appendChild(root);
      await toAccept();
      button(CONFIRM)?.focus();
      expect(focused()?.textContent?.trim()).toBe(CONFIRM);
      expire(false);
      await flush();
      expect(focused()?.textContent?.trim()).toBe('O aviso sumiu da TV');
    });

    it('keeps the focus in the step when the confirm button goes away while the prompt is tracked', async () => {
      api.permissionNeeded.mockResolvedValue(false);
      let poll!: () => Promise<boolean>;
      permission.waitForGrant.mockImplementation((check: () => Promise<boolean>) => {
        poll = check;
        return new Promise(() => undefined);
      });
      await mount();
      document.body.appendChild(root);
      await toAccept();
      button(CONFIRM)?.focus();
      expect(focused()?.textContent?.trim()).toBe(CONFIRM);
      api.permissionNeeded.mockResolvedValue(true);
      await poll();
      await flush();
      expect(button(CONFIRM)).toBeUndefined();
      expect(root.contains(focused())).toBe(true);
    });

    it('moves the focus to the code field once the Android TV shows the code', async () => {
      await mount([ANDROID]);
      document.body.appendChild(root);
      await toAccept();
      await flush();
      expect(focused()?.id).toBe('tv-add-code');
    });

    it('keeps the focus in the step when a scan is retried and fails again', async () => {
      api.scan.mockResolvedValue({ status: 'offline', items: [] });
      await mount();
      document.body.appendChild(root);
      button('Procurar de novo')?.focus();
      let answer!: (value: unknown) => void;
      api.scan.mockReturnValue(new Promise((done) => (answer = done)));
      button('Procurar de novo')?.click();
      await flush();
      // O botão tocado sumiu com a procura: o foco fica no passo, não cai no fundo da página.
      expect(focused()?.classList.contains('step-title')).toBe(true);
      answer({ status: 'busy', items: [] });
      await flush();
      expect(focused()?.textContent?.trim()).toBe('O PC já está procurando');
    });
  });

  it('connects the TV the person picks', async () => {
    await mount([SAMSUNG, ANDROID]);
    await toAccept(1);
    expect(api.create).toHaveBeenCalledWith('pc-casa', 'TCL C7');
    expect(title()).toBe('Digite o código da TV');
  });

  it('drops the pending pairing when the screen closes during the code', async () => {
    await mount([ANDROID]);
    await toAccept();
    expect(root.querySelector('#tv-add-code')).not.toBeNull();
    fixture.destroy();
    expect(api.cancelPair).toHaveBeenCalledWith('nova');
  });

  it('keeps the countdown out of the live region', async () => {
    await mount();
    await toAccept();
    expect(root.querySelector('.time')?.closest('[role="status"]')).toBeNull();
    expect(root.querySelector('[role="status"]')?.textContent).toContain(
      'Aguardando você aceitar na TV',
    );
  });

  it('searches by the other PC when this one already has a TV, and not by it again', async () => {
    await mount();
    api.create.mockRejectedValue(new HttpErrorResponse({ status: 409 }));
    await toAccept();
    expect(button('Tentar de novo')).toBeUndefined();
    button('Usar pc-da-sala')?.click();
    await settle();
    expect(screen()).toBe('1');
    expect(api.scan).toHaveBeenLastCalledWith('agente-casa');
    expect(api.create).toHaveBeenCalledTimes(1);
    await openWays();
    expect(way('pc-de-casa-2').getAttribute('aria-disabled')).toBe('true');
    expect(way('pc-de-casa-2').textContent).toContain('Este PC já controla uma TV.');
  });

  it('goes back from a PC that turned out to have a TV to what still works', async () => {
    api.pcs.mockResolvedValue([{ slug: 'pc-casa', name: 'pc-de-casa-2', online: true }]);
    await mount();
    api.create.mockRejectedValue(new HttpErrorResponse({ status: 409 }));
    await toAccept();
    button('Entendi')?.click();
    await settle();
    expect(title()).toBe('Ligue um PC da casa');
    expect(api.scan).toHaveBeenCalledTimes(1);
  });

  it('lists a Roku the PC found under its brand and connects it without a prompt on the TV', async () => {
    await mount([{ id: 'r1', kind: 'roku', name: null, controlled: true }]);
    expect(names()).toEqual(['Roku']);
    await toAccept();
    expect(permission.ask).not.toHaveBeenCalled();
    expect(text()).toContain('TV conectada');
  });
});
