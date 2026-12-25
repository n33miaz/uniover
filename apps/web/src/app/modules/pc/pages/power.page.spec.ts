import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AccountScope } from '../../../core/session/account-scope';
import { PcCountdownState } from '../data/pc-countdown';
import { PcStore } from '../data/pc-store';
import type { PcFailure } from '../data/pc-failure';
import { FAILURE, FakePcStore, createFakePcStore } from '../pc-test-kit';
import { PcPowerWindow } from './power.page';

describe('PcPowerWindow', () => {
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<PcPowerWindow>>;
  let root: HTMLElement;
  let closed: ReturnType<typeof vi.fn<() => void>>;
  const account = signal<string | null>('account-a');

  const action = (name: string) =>
    [...root.querySelectorAll<HTMLButtonElement>('.opt-head')].find(
      (b) => b.querySelector('.opt-title')?.textContent?.trim() === name,
    )!;
  const names = (within = '') =>
    [...root.querySelectorAll(`${within} .opt-title`)].map((title) => title.textContent?.trim());
  /** The short question, over the window. */
  const sheet = () => root.querySelector<HTMLDialogElement>('app-pc-confirm-sheet dialog');
  const sheetButton = (name: string) =>
    [...root.querySelectorAll<HTMLButtonElement>('app-pc-confirm-sheet button')].find(
      (b) => b.textContent?.trim() === name,
    )!;

  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(() => {
    store = createFakePcStore();
    account.set('account-a');
    TestBed.configureTestingModule({
      providers: [
        { provide: PcStore, useValue: store },
        { provide: AccountScope, useValue: { id: account } },
      ],
    });
    fixture = TestBed.createComponent(PcPowerWindow);
    closed = vi.fn<() => void>();
    fixture.componentInstance.closed.subscribe(closed);
    fixture.detectChanges();
    root = fixture.nativeElement;
  });

  afterEach(() => fixture.destroy());

  it('locks right away, with no confirmation, and the window leaves', async () => {
    action('Bloquear').click();
    await settle();
    expect(store.power).toHaveBeenCalledExactlyOnceWith('LOCK', false);
    expect(sheet()).toBeNull();
    expect(closed).toHaveBeenCalledOnce();
  });

  describe('with an agent that lets the countdown be cancelled', () => {
    const main = () => root.querySelector<HTMLButtonElement>('.opt-head')!;
    beforeEach(() => {
      store.capabilities.set(['pc.power.v2', 'pc.power.cancel.v1']);
      store.startCountdown.mockResolvedValue({ failure: null, countdownId: 'c1' });
      fixture.detectChanges();
    });

    it('Desligar leaves at the first tap, and the same row cancels it while the countdown runs', async () => {
      const row = main();
      row.click();
      await settle();
      expect(sheet()).toBeNull();
      expect(store.startCountdown).toHaveBeenCalledExactlyOnceWith('SHUTDOWN');
      expect(closed).not.toHaveBeenCalled();
      expect(main()).toBe(row);
      expect(names()[0]).toBe('Cancelar desligamento');
      expect(root.querySelector('.opt.danger')).toBeNull();
      expect(root.querySelector('[role="status"]')?.textContent).toContain('O PC vai desligar.');

      row.click();
      await settle();
      expect(store.power).toHaveBeenCalledExactlyOnceWith('CANCEL_SHUTDOWN', false, 'c1');
      expect(names()[0]).toBe('Desligar');
    });

    it('a refusal of the first tap is told in the window, with nothing to cancel', async () => {
      store.startCountdown.mockResolvedValueOnce({ failure: FAILURE, countdownId: null });
      main().click();
      await settle();
      expect(root.querySelector('app-power-window [role="alert"]')?.textContent).toContain(
        'O PC está desconectado.',
      );
      expect(names()[0]).toBe('Desligar');
    });

    it('two taps in a row ask only once', async () => {
      main().click();
      main().click();
      await settle();
      expect(store.startCountdown).toHaveBeenCalledOnce();
      expect(store.power).not.toHaveBeenCalled();
    });

    it.each(['Suspender', 'Reiniciar', 'Encerrar Sessão'])('%s still asks first', async (name) => {
      action(name).click();
      await settle();
      expect(sheet()).not.toBeNull();
      expect(store.power).not.toHaveBeenCalled();
      expect(store.startCountdown).not.toHaveBeenCalled();
    });
  });

  it('Suspender asks first and only sends after the confirmation', async () => {
    action('Suspender').click();
    await settle();
    expect(store.power).not.toHaveBeenCalled();
    expect(sheet()?.hasAttribute('open')).toBe(true);
    expect(root.querySelector('h2')?.textContent).toBe('Suspender o PC?');

    sheetButton('Suspender').click();
    await settle();
    expect(store.power).toHaveBeenCalledExactlyOnceWith('SLEEP', true);
    expect(sheet()).toBeNull();
  });

  it('Desligar asks first and only starts the countdown after the confirmation', async () => {
    action('Desligar').click();
    await settle();
    expect(store.startCountdown).not.toHaveBeenCalled();
    expect(root.querySelector('h2')?.textContent).toBe('Desligar o PC?');

    sheetButton('Desligar').click();
    await settle();
    expect(store.startCountdown).toHaveBeenCalledExactlyOnceWith('SHUTDOWN');
    expect(store.power).not.toHaveBeenCalled();
    expect(sheet()).toBeNull();
  });

  it('cancelling the sheet sends nothing', async () => {
    action('Desligar').click();
    await settle();
    sheetButton('Cancelar').click();
    await settle();
    expect(store.power).not.toHaveBeenCalled();
    expect(sheet()).toBeNull();
  });

  it('keeps the sheet open and says why when the request failed', async () => {
    store.power.mockResolvedValueOnce(FAILURE);
    action('Suspender').click();
    await settle();
    sheetButton('Suspender').click();
    await settle();
    expect(sheet()).not.toBeNull();
    expect(sheet()?.querySelector('.error')?.textContent).toContain('O PC está desconectado.');
  });

  it('after asking to shut down, offers to cancel the countdown, and cancelling hides it', async () => {
    expect(root.querySelector('button.cancel')).toBeNull();
    action('Desligar').click();
    await settle();
    sheetButton('Desligar').click();
    await settle();
    const cancel = root.querySelector<HTMLButtonElement>('button.cancel')!;
    expect(cancel.querySelector('.opt-title')?.textContent).toBe('Cancelar desligamento');

    cancel.click();
    await settle();
    expect(store.power).toHaveBeenLastCalledWith('CANCEL_SHUTDOWN', false);
    expect(root.querySelector('button.cancel')).toBeNull();
  });

  const shutDown = async () => {
    action('Desligar').click();
    await settle();
    sheetButton('Desligar').click();
    await settle();
  };

  it('a countdown answered after an account switch stays with the account that asked', async () => {
    let answer!: (result: { failure: PcFailure | null; countdownId: string | null }) => void;
    store.startCountdown.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await shutDown();
    account.set('account-b');
    answer({ failure: null, countdownId: 'from-a' });
    await settle();
    expect(root.querySelector('button.cancel')).toBeNull();

    account.set('account-a');
    await settle();
    expect(root.querySelector('button.cancel')).not.toBeNull();
  });

  describe('with the countdown the API returned', () => {
    beforeEach(() => {
      store.startCountdown.mockResolvedValue({ failure: null, countdownId: 'desta-tela' });
    });

    it('cancels only that countdown', async () => {
      await shutDown();
      root.querySelector<HTMLButtonElement>('button.cancel')!.click();
      await settle();
      expect(store.power).toHaveBeenLastCalledWith('CANCEL_SHUTDOWN', false, 'desta-tela');
      expect(root.querySelector('button.cancel')).toBeNull();
    });

    it('the outcome of another countdown never hides the button of this one', async () => {
      await shutDown();
      store.powerOutcome.set({
        countdownId: 'de-outro-celular',
        action: 'SHUTDOWN',
        outcome: 'cancelled',
        at: '2026-11-21T14:00:30Z',
      });
      await settle();
      expect(root.querySelector('button.cancel')).not.toBeNull();
      expect(root.querySelector('[role="alert"]')).toBeNull();

      store.powerOutcome.set({
        countdownId: 'desta-tela',
        action: 'SHUTDOWN',
        outcome: 'refused',
        at: '2026-11-21T14:00:40Z',
      });
      await settle();
      expect(root.querySelector('button.cancel')).toBeNull();
      expect(root.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
        'O Windows recusou desligar. O PC segue ligado.',
      );
    });

    it('a cancel of a countdown that already ended hides the button and says nothing was cancelled', async () => {
      await shutDown();
      store.power.mockResolvedValueOnce({
        kind: 'countdown-gone',
        message: 'Essa contagem já terminou. Nada foi cancelado.',
      });
      root.querySelector<HTMLButtonElement>('button.cancel')!.click();
      await settle();
      expect(root.querySelector('button.cancel')).toBeNull();
      expect(root.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
        'Essa contagem já terminou. Nada foi cancelado.',
      );
    });

    it('a late answer to cancelling an older countdown keeps the newer one', async () => {
      await shutDown();
      let answer!: (failure: PcFailure | null) => void;
      store.power.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      root.querySelector<HTMLButtonElement>('button.cancel')!.click();
      await settle();
      // Another power sheet started a newer countdown while this cancel was on its way.
      const held = TestBed.inject(PcCountdownState);
      held.begin({
        account: 'account-a',
        pc: null,
        kind: 'RESTART',
        countdownId: 'mais-nova',
        seenOutcome: null,
        expiresAt: Date.now() + 60_000,
      });
      answer({ kind: 'countdown-gone', message: 'Essa contagem já terminou. Nada foi cancelado.' });
      await settle();
      expect(held.current()?.countdownId).toBe('mais-nova');
      expect(root.querySelector('button.cancel .opt-title')?.textContent).toBe('Cancelar reinício');
    });

    it('the countdown that failed to start offers no cancel', async () => {
      store.startCountdown.mockResolvedValueOnce({ failure: FAILURE, countdownId: null });
      await shutDown();
      expect(root.querySelector('button.cancel')).toBeNull();
      expect(sheet()?.querySelector('.error')?.textContent).toContain('O PC está desconectado.');
    });
  });

  it.each([
    ['refused', 'O Windows recusou desligar. O PC segue ligado.'],
    ['lost', 'O agente do PC reiniciou no meio da contagem. O PC não vai desligar.'],
    ['cancelled', 'O desligamento foi cancelado na tela do PC.'],
  ] as const)(
    'stops offering the cancel and says why when the countdown was %s',
    async (outcome, text) => {
      await shutDown();
      expect(root.querySelector('button.cancel')).not.toBeNull();

      store.powerOutcome.set({
        countdownId: 'nova',
        action: 'SHUTDOWN',
        outcome,
        at: '2026-11-21T14:00:30Z',
      });
      await settle();
      expect(root.querySelector('button.cancel')).toBeNull();
      expect(root.querySelector('[role="alert"]')?.textContent?.trim()).toBe(text);
    },
  );

  it('an outcome that was already there when the countdown began never hides it', async () => {
    store.powerOutcome.set({
      countdownId: 'antiga',
      action: 'SHUTDOWN',
      outcome: 'refused',
      at: '2026-11-21T13:00:00Z',
    });
    await shutDown();
    expect(root.querySelector('button.cancel')).not.toBeNull();
    expect(root.querySelector('[role="alert"]')).toBeNull();

    // A API apaga o desfecho antigo com a contagem nova: sumir não é desfecho nenhum.
    store.powerOutcome.set(null);
    await settle();
    expect(root.querySelector('button.cancel')).not.toBeNull();
  });

  it('an outcome with no countdown on the page changes nothing', async () => {
    store.powerOutcome.set({
      countdownId: 'nova',
      action: 'SHUTDOWN',
      outcome: 'lost',
      at: '2026-11-21T14:00:30Z',
    });
    await settle();
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it('sleep does not offer the countdown cancellation', async () => {
    action('Suspender').click();
    await settle();
    sheetButton('Suspender').click();
    await settle();
    expect(root.querySelector('button.cancel')).toBeNull();
  });

  it('shows a failure of a direct action on the page', async () => {
    store.power.mockResolvedValueOnce(FAILURE);
    action('Bloquear').click();
    await settle();
    expect(root.querySelector('app-power-window [role="alert"]')?.textContent).toContain(
      'O PC está desconectado.',
    );
  });

  describe('with a PC that understands the newer power actions', () => {
    beforeEach(() => {
      store.capabilities.set(['pc.power.v2', 'pc.power.hibernate.v1']);
      fixture.detectChanges();
    });

    it('hides Hibernate from a PC with hibernation off, keeping the other newer actions', () => {
      store.capabilities.set(['pc.power.v2']);
      fixture.detectChanges();
      expect(names('.opt-inner')).toEqual([
        'Reiniciar',
        'Bloquear',
        'Desligar o Monitor',
        'Encerrar Sessão',
      ]);
    });

    it('never shows Hibernate from the hibernation capability alone', () => {
      store.capabilities.set(['pc.power.hibernate.v1']);
      fixture.detectChanges();
      expect(action('Hibernar')).toBeUndefined();
    });

    it('hides the four newer actions from a PC that did not declare them', () => {
      store.capabilities.set([]);
      fixture.detectChanges();
      expect(names()).toEqual(['Desligar', 'Suspender', 'Mais opções', 'Bloquear']);
    });

    it('has the rows of the TV window, each with its name: Desligar in evidence, and the rest inside Mais opções', () => {
      store.capabilities.set([
        'pc.power.v2',
        'pc.power.hibernate.v1',
        'pc.power.schedule.v1',
        'pc.power.lid.v1',
      ]);
      fixture.detectChanges();
      expect(names()).toEqual([
        'Desligar',
        'Agendar desligamento',
        'Suspender',
        'Mais opções',
        'Reiniciar',
        'Bloquear',
        'Desligar o Monitor',
        'Hibernar',
        'Encerrar Sessão',
      ]);
      expect(root.querySelectorAll('app-power-window .opt.danger')).toHaveLength(1);
      expect(root.querySelector('app-power-row')?.classList).toContain('danger');
      expect(root.querySelector('#power-more-body app-pc-lid-line')).not.toBeNull();
      expect(root.querySelector('.opt-head[aria-label]')).toBeNull();
    });

    it('Mais opções starts closed and opens in its place', () => {
      const toggle = action('Mais opções');
      const body = root.querySelector('#power-more-body')!;
      expect([toggle.getAttribute('aria-expanded'), body.hasAttribute('inert')]).toEqual([
        'false',
        true,
      ]);
      toggle.click();
      fixture.detectChanges();
      expect([toggle.getAttribute('aria-expanded'), body.hasAttribute('inert')]).toEqual([
        'true',
        false,
      ]);
    });

    it('turns the monitor off right away, with no confirmation', async () => {
      action('Desligar o Monitor').click();
      await settle();
      expect(store.power).toHaveBeenCalledExactlyOnceWith('MONITOR_OFF', false);
      expect(sheet()).toBeNull();
    });

    it.each([
      ['Hibernar', 'HIBERNATE', 'Hibernar o PC?'],
      ['Encerrar Sessão', 'LOGOFF', 'Encerrar a sessão do Windows?'],
    ])('%s asks first and only sends after the confirmation', async (label, code, title) => {
      action(label).click();
      await settle();
      expect(store.power).not.toHaveBeenCalled();
      expect(root.querySelector('h2')?.textContent).toBe(title);

      sheetButton(label).click();
      await settle();
      expect(store.power).toHaveBeenCalledExactlyOnceWith(code, true);
      expect(sheet()).toBeNull();
    });

    it('Reiniciar asks first and only starts the countdown after the confirmation', async () => {
      action('Reiniciar').click();
      await settle();
      expect(store.startCountdown).not.toHaveBeenCalled();
      expect(root.querySelector('h2')?.textContent).toBe('Reiniciar o PC?');

      sheetButton('Reiniciar').click();
      await settle();
      expect(store.startCountdown).toHaveBeenCalledExactlyOnceWith('RESTART');
      expect(sheet()).toBeNull();
    });

    it('warns that logging off lets Windows ask to save and that the control needs a new sign in', async () => {
      action('Encerrar Sessão').click();
      await settle();
      const text = sheet()?.textContent ?? '';
      expect(text).toContain('O Windows pode pedir para salvar o trabalho aberto.');
      expect(text).toContain('alguém entrar no Windows de novo');
    });

    it('a hibernation has nothing to cancel: the window leaves', async () => {
      action('Hibernar').click();
      await settle();
      sheetButton('Hibernar').click();
      await settle();
      expect(root.querySelector('button.cancel')).toBeNull();
      expect(closed).toHaveBeenCalledOnce();
    });

    it('a restart offers its own cancel button', async () => {
      action('Reiniciar').click();
      await settle();
      sheetButton('Reiniciar').click();
      await settle();
      const cancel = root.querySelector<HTMLButtonElement>('button.cancel')!;
      expect(cancel.querySelector('.opt-title')?.textContent).toBe('Cancelar reinício');
      cancel.click();
      await settle();
      expect(store.power).toHaveBeenLastCalledWith('CANCEL_SHUTDOWN', false);
      expect(root.querySelector('button.cancel')).toBeNull();
    });

    it('keeps the cancel button after the power window is remounted during the countdown', async () => {
      action('Reiniciar').click();
      await settle();
      sheetButton('Reiniciar').click();
      await settle();
      expect(root.querySelector('button.cancel')).not.toBeNull();

      fixture.destroy();
      fixture = TestBed.createComponent(PcPowerWindow);
      fixture.detectChanges();
      root = fixture.nativeElement;
      const cancel = root.querySelector<HTMLButtonElement>('button.cancel')!;
      expect(cancel.querySelector('.opt-title')?.textContent).toBe('Cancelar reinício');
      cancel.click();
      await settle();
      expect(store.power).toHaveBeenLastCalledWith('CANCEL_SHUTDOWN', false);
      expect(root.querySelector('button.cancel')).toBeNull();
    });

    it('a restart that Windows refused says so', async () => {
      action('Reiniciar').click();
      await settle();
      sheetButton('Reiniciar').click();
      await settle();
      store.powerOutcome.set({
        countdownId: 'nova',
        action: 'RESTART',
        outcome: 'refused',
        at: '2026-11-21T14:00:30Z',
      });
      await settle();
      expect(root.querySelector('button.cancel')).toBeNull();
      expect(root.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
        'O Windows recusou reiniciar. O PC segue ligado.',
      );
    });
  });

  describe('sheet text for shutdown and restart', () => {
    const FORCED = 'Os apps abertos podem fechar sem pedir para salvar.';
    const sheetTextOf = async (label: string) => {
      action(label).click();
      await settle();
      const text = sheet()?.textContent ?? '';
      sheetButton('Cancelar').click();
      await settle();
      return text;
    };

    it('keeps the current text for an agent that asks Windows without forcing', async () => {
      store.capabilities.set(['pc.power.v2', 'pc.power.cancel.v1']);
      fixture.detectChanges();

      const restart = await sheetTextOf('Reiniciar');
      expect(restart).toContain('O Windows pode pedir para salvar o trabalho aberto.');
      expect(restart).not.toContain(FORCED);
    });

    it('warns that an older agent closes the open apps without asking to save', async () => {
      store.capabilities.set(['pc.power.v2']);
      fixture.detectChanges();

      const shutdown = await sheetTextOf('Desligar');
      expect(shutdown).toContain(FORCED);
      expect(shutdown).toContain('Dá para cancelar aqui antes do fim.');

      const restart = await sheetTextOf('Reiniciar');
      expect(restart).toContain(FORCED);
      expect(restart).not.toContain('pode pedir para salvar');
      expect(restart).toContain('O controle volta quando o Windows abrir de novo.');
    });

    it('opens no sheet while the PC is still loading', async () => {
      store.phase.set('loading');
      fixture.detectChanges();
      const shutdown = action('Desligar');
      expect(shutdown.disabled).toBe(true);
      shutdown.click();
      await settle();
      expect(sheet()).toBeNull();
    });

    it('warns a connected PC that declared no capabilities at all', async () => {
      store.capabilities.set([]);
      fixture.detectChanges();
      const shutdown = await sheetTextOf('Desligar');
      expect(shutdown).toContain(FORCED);
    });

    it('still offers to cancel the countdown of an older agent', async () => {
      store.capabilities.set([]);
      fixture.detectChanges();
      action('Desligar').click();
      await settle();
      sheetButton('Desligar').click();
      await settle();

      root.querySelector<HTMLButtonElement>('button.cancel')!.click();
      await settle();
      expect(store.power).toHaveBeenCalledExactlyOnceWith('CANCEL_SHUTDOWN', false);
      expect(root.querySelector('button.cancel')).toBeNull();
    });
  });

  it('is all disabled while the PC is not connected', () => {
    store.phase.set('offline');
    fixture.detectChanges();
    const commands = [...root.querySelectorAll<HTMLButtonElement>('app-power-row button')];
    expect(commands).toHaveLength(3);
    expect(commands.every((button) => button.disabled)).toBe(true);
  });
});
