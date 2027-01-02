import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { TvAccess } from '../data/tv-access';
import { createFakeTvPlugin } from '../data/transport/fake-tv-plugin';
import { PhoneTvs, phoneTvsStorageKey } from '../data/transport/phone-tvs';
import { TvStore } from '../data/tv-store';
import { TvLivreApi } from '../livre/data/livre-api';
import {
  TV_LIVRE_CAPABILITY,
  TV_LIVRE_SLEEP_NO_INSTALL_CAPABILITY,
} from '../livre/data/livre-types';
import { FakeTvStore, HOT, createFakeTvStore, makeTv } from '../tv-test-kit';
import { PowerSheet, showsSleep } from './power-sheet';

function clickBackdrop(dialog: HTMLDialogElement): void {
  Object.defineProperty(dialog, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 10, top: 10, right: 300, bottom: 500 }),
  });
  dialog.dispatchEvent(
    Object.assign(new MouseEvent('pointerdown', { button: 0, clientX: 0, clientY: 0 }), {
      isPrimary: true,
    }),
  );
  dialog.dispatchEvent(new MouseEvent('click', { clientX: 0, clientY: 0 }));
}

const OWNER = { id: '1', email: '1@example.com', displayName: '1', role: 'owner' as const };

describe('PowerSheet', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<PowerSheet>>;
  let root: HTMLElement;
  let closed: ReturnType<typeof vi.fn<() => void>>;

  const buttons = () => [...root.querySelectorAll<HTMLButtonElement>('button')];
  const named = (name: string) => buttons().find((b) => b.textContent?.trim() === name)!;

  beforeEach(async () => {
    store = createFakeTvStore();
    TestBed.configureTestingModule({ providers: [{ provide: TvStore, useValue: store }] });
    fixture = TestBed.createComponent(PowerSheet);
    closed = vi.fn<() => void>();
    fixture.componentInstance.closed.subscribe(closed);
    fixture.detectChanges();
    await fixture.whenStable();
    root = fixture.nativeElement;
  });

  const titles = () =>
    [...root.querySelectorAll('.opt-head .opt-title')].map((t) => t.textContent?.trim());

  it('opens as a centered modal named "Desligar a TV", with no title, hints or Cancelar button', () => {
    const dialog = root.querySelector('dialog')!;
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(dialog.classList.contains('modal')).toBe(true);
    expect(dialog.getAttribute('aria-label')).toBe('Desligar a TV');
    expect(root.querySelector('h2, h3')).toBeNull();
    expect(root.textContent).not.toContain('Sem o emissor infravermelho');
    expect(named('Cancelar')).toBeUndefined();
  });

  describe('a TV that takes the place of the one it opened for', () => {
    beforeEach(async () => {
      store.tvs.set([makeTv('sala'), makeTv('quarto')]);
      fixture.detectChanges();
      await fixture.whenStable();
    });

    it('closes the window', async () => {
      expect(closed).not.toHaveBeenCalled();
      store.tvs.set([makeTv('quarto')]);
      fixture.detectChanges();
      await fixture.whenStable();
      expect(closed).toHaveBeenCalled();
    });

    it('never gets "Desligar", even before the window is gone', () => {
      store.tvs.set([makeTv('quarto')]);
      named('Desligar').click();
      expect(store.powerOff).not.toHaveBeenCalled();
    });
  });

  it('never names the target TV nor explains the reading: nothing but the options', async () => {
    store.tvs.set([makeTv('sala', { name: 'Sala' }), makeTv('quarto', { name: 'Quarto' })]);
    store.safePowerOff.set(true);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(root.querySelector('.target')).toBeNull();
    expect(root.textContent).not.toContain('Para: Sala');
    expect(root.textContent).not.toContain('O app só desliga se a TV estiver ligada');
    expect(root.querySelector('dialog')!.hasAttribute('aria-describedby')).toBe(false);
  });

  it('has exactly three options, each with a title: Desligar highlighted on top, then the schedule and Modo Dormir', () => {
    store.canSchedulePowerOff.set(true);
    fixture.detectChanges();
    expect(root.querySelectorAll('dialog .opt')).toHaveLength(3);
    expect(titles()).toEqual(['Desligar', 'Agendar Desligamento', 'Modo Dormir']);
    expect(root.querySelector('.opt.danger button.now')).not.toBeNull();
    // A ação destrutiva é a única vermelha, e a janela começa com o foco nela mesma, nunca no Desligar.
    expect(root.querySelectorAll('.opt.danger')).toHaveLength(1);
    expect(document.activeElement).toBe(root.querySelector('dialog'));
  });

  describe('Agendar', () => {
    const row = () => root.querySelector<HTMLElement>('.opt.schedule')!;
    const toggle = () => row().querySelector<HTMLButtonElement>('.schedule-toggle')!;
    const chip = (name: string) =>
      [...row().querySelectorAll<HTMLButtonElement>('.chip')].find(
        (b) => b.textContent?.trim() === name,
      )!;
    const confirm = () => row().querySelector<HTMLButtonElement>('.schedule-confirm')!;

    it('is not offered without a safe online agent and no schedule running', () => {
      expect(row()).toBeNull();
      expect(titles()).toEqual(['Desligar', 'Modo Dormir']);
    });

    it('starts closed and expands on tap, saying so to assistive technology', () => {
      store.canSchedulePowerOff.set(true);
      fixture.detectChanges();
      expect(toggle().getAttribute('aria-expanded')).toBe('false');
      expect(row().querySelector('.opt-body')!.hasAttribute('inert')).toBe(true);
      toggle().click();
      fixture.detectChanges();
      expect(toggle().getAttribute('aria-expanded')).toBe('true');
      expect(row().classList.contains('expanded')).toBe(true);
      expect(row().querySelector('.opt-body')!.hasAttribute('inert')).toBe(false);
      toggle().click();
      fixture.detectChanges();
      expect(toggle().getAttribute('aria-expanded')).toBe('false');
    });

    it('offers quick times as chips: 15 min, 30 min, 1 h, 2 h and Escolher horário', () => {
      store.canSchedulePowerOff.set(true);
      fixture.detectChanges();
      expect([...row().querySelectorAll('.chip')].map((b) => b.textContent?.trim())).toEqual([
        '15 min',
        '30 min',
        '1 h',
        '2 h',
        'Escolher horário',
      ]);
      expect(row().querySelector('input[type="time"]')).toBeNull();
    });

    it('a chip marks itself as chosen and offers the time it would shut down at', () => {
      store.canSchedulePowerOff.set(true);
      fixture.detectChanges();
      expect(confirm()).toBeNull();
      chip('15 min').click();
      fixture.detectChanges();
      expect(chip('15 min').getAttribute('aria-pressed')).toBe('true');
      expect(chip('30 min').getAttribute('aria-pressed')).toBe('false');
      const clock = new Intl.DateTimeFormat('pt-BR', { timeStyle: 'short' }).format(
        new Date(Date.now() + 15 * 60_000),
      );
      expect(confirm().textContent?.trim()).toBe('Agendar para ' + clock);
    });

    it('each chip schedules its own number of minutes, from now', async () => {
      store.canSchedulePowerOff.set(true);
      fixture.detectChanges();
      for (const [name, minutes] of [
        ['15 min', 15],
        ['30 min', 30],
        ['1 h', 60],
        ['2 h', 120],
      ] as const) {
        store.savePowerSchedule.mockClear();
        const before = Date.now();
        chip(name).click();
        fixture.detectChanges();
        confirm().click();
        await fixture.whenStable();
        fixture.detectChanges();
        const [dueAtUtc] = store.savePowerSchedule.mock.calls[0];
        const delta = new Date(dueAtUtc).getTime() - before;
        expect(Math.abs(delta - minutes * 60_000), name).toBeLessThan(2_000);
      }
    });

    it('saves with the local zone and without sending POWER or closing the sheet', async () => {
      store.canSchedulePowerOff.set(true);
      fixture.detectChanges();
      chip('30 min').click();
      fixture.detectChanges();
      confirm().click();
      await fixture.whenStable();
      expect(store.savePowerSchedule).toHaveBeenCalledOnce();
      const [dueAtUtc, zone] = store.savePowerSchedule.mock.calls[0];
      expect(new Date(dueAtUtc).getTime()).toBeGreaterThan(Date.now());
      expect(zone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
      expect(closed).not.toHaveBeenCalled();
      expect(store.powerOff).not.toHaveBeenCalled();
    });

    it('Escolher horário reveals the time of the day and proposes it', () => {
      store.canSchedulePowerOff.set(true);
      fixture.detectChanges();
      chip('Escolher horário').click();
      fixture.detectChanges();
      expect(chip('Escolher horário').getAttribute('aria-pressed')).toBe('true');
      const input = row().querySelector<HTMLInputElement>('input[type="time"]')!;
      expect(input.value).toBe('22:00');
      expect(confirm()).not.toBeNull();
      input.value = '23:15';
      input.dispatchEvent(new Event('change'));
      fixture.detectChanges();
      expect(confirm().textContent).toContain('23:15');
    });

    it('with a schedule shows "Desliga às HH:MM" and the time left, and cancels it without sending POWER', async () => {
      // Perto da meia-noite o horário cai no dia seguinte e o texto traz a data antes da hora.
      store.powerSchedule.set({
        id: 'schedule',
        dueAtUtc: new Date(Date.now() + 65 * 60_000).toISOString(),
        timeZone: 'America/Sao_Paulo',
        status: 'pending',
        result: null,
        reason: null,
        version: 2,
      });
      fixture.detectChanges();
      const active = row().querySelector('.schedule-active')!;
      expect(active.textContent).toMatch(/Desliga às (\d{2}\/\d{2}\/\d{2,4},? )?\d{2}:\d{2}/);
      expect(active.querySelector('.left')?.textContent).toMatch(/^em 1 h [56] min$/);
      named('Cancelar agendamento').click();
      await fixture.whenStable();
      expect(store.cancelPowerSchedule).toHaveBeenCalledOnce();
      expect(store.powerOff).not.toHaveBeenCalled();
    });

    describe('the clock label around midnight (fixed clock, no dependence on when the suite runs)', () => {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const label = (due: Date) => {
        store.powerSchedule.set({
          id: 'schedule',
          dueAtUtc: due.toISOString(),
          timeZone: zone,
          status: 'pending',
          result: null,
          reason: null,
          version: 2,
        });
        fixture.detectChanges();
        return row().querySelector('.schedule-active > span')!.textContent;
      };
      afterEach(() => vi.useRealTimers());

      it('shows only the time when it shuts down today', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(2026, 10, 7, 15, 10, 0));
        expect(label(new Date(2026, 10, 7, 15, 40, 0))).toBe('Desliga às 15:40');
      });

      it('adds the date when the time falls on tomorrow', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(2026, 10, 7, 23, 50, 0));
        expect(label(new Date(2026, 10, 8, 0, 20, 0))).toMatch(
          /^Desliga às 08\/11\/(20)?26, 00:20$/,
        );
      });
    });

    it('says the time left in minutes, in whole hours, and nothing once it has passed', () => {
      const due = (minutes: number) => ({
        id: 'schedule',
        dueAtUtc: new Date(Date.now() + minutes * 60_000 - 1_000).toISOString(),
        timeZone: 'America/Sao_Paulo',
        status: 'pending' as const,
        result: null,
        reason: null,
        version: 2,
      });
      store.powerSchedule.set(due(25));
      fixture.detectChanges();
      expect(row().querySelector('.left')?.textContent).toBe('em 25 min');
      store.powerSchedule.set(due(120));
      fixture.detectChanges();
      expect(row().querySelector('.left')?.textContent).toBe('em 2 h');
      store.powerSchedule.set({ ...due(0), dueAtUtc: new Date(Date.now() - 60_000).toISOString() });
      fixture.detectChanges();
      expect(row().querySelector('.left')).toBeNull();
    });

    it('shows the last dispatch result discreetly', () => {
      store.canSchedulePowerOff.set(true);
      store.lastPowerSchedule.set({
        id: 'anterior',
        dueAtUtc: new Date().toISOString(),
        timeZone: 'America/Sao_Paulo',
        status: 'completed',
        result: 'uncertain',
        reason: null,
        version: 3,
      });
      fixture.detectChanges();
      expect(root.querySelector('.schedule-result')?.textContent).toContain('Estado incerto');
    });

    it.each([
      ['completed', 'a-result-of-the-future', null, 'Agendamento encerrado'],
      ['cancelled', null, 'a-reason-of-the-future', 'Agendamento encerrado'],
      ['completed', 'cancelled', null, 'Agendamento cancelado'],
    ] as const)(
      'only says that a schedule was cancelled when it was: %s, %s, %s',
      (status, result, reason, text) => {
        store.canSchedulePowerOff.set(true);
        store.lastPowerSchedule.set({
          id: 'anterior',
          dueAtUtc: new Date().toISOString(),
          timeZone: 'America/Sao_Paulo',
          status,
          result,
          reason,
          version: 3,
        });
        fixture.detectChanges();
        expect(root.querySelector('.schedule-result')?.textContent).toContain(text);
      },
    );

    it('says a schedule that was too late to run was missed, not cancelled', () => {
      store.canSchedulePowerOff.set(true);
      store.lastPowerSchedule.set({
        id: 'perdido',
        dueAtUtc: new Date().toISOString(),
        timeZone: 'America/Sao_Paulo',
        status: 'completed',
        result: 'missed',
        reason: null,
        version: 4,
      });
      fixture.detectChanges();
      const text = root.querySelector('.schedule-result')?.textContent;
      expect(text).toContain('Horário perdido');
      expect(text).not.toContain('cancelado');
    });

    const note = () => root.querySelector('.schedule-keeper')?.textContent?.trim();

    it('says that the computer turns the TV off when its agent is online', () => {
      store.canSchedulePowerOff.set(true);
      fixture.detectChanges();
      expect(note()).toBe('O computador desliga a TV: deixe-o ligado');
    });

    it('says that the computer is needed when it is off and this phone cannot take its place', () => {
      TestBed.inject(SessionState).setUser(OWNER);
      store.tvs.set([makeTv('sala', { online: false })]);
      fixture.detectChanges();
      expect(titles()).toContain('Agendar Desligamento');
      expect(row().querySelector('.chips')).toBeNull();
      expect(note()).toBe('Ligue o computador da TV para agendar');
    });

    describe('kept by this phone', () => {
      const due = Date.now() + 65 * 60_000;
      let plugin: ReturnType<typeof createFakeTvPlugin>;
      const native = { get: vi.fn(), set: vi.fn(), cancel: vi.fn() };

      const open = async (withTimers: boolean) => {
        localStorage.setItem(phoneTvsStorageKey('1'), JSON.stringify({ n1: null }));
        plugin = createFakeTvPlugin();
        plugin.has('n1');
        plugin.install();
        if (withTimers) {
          const app = window as unknown as { Capacitor: { Plugins: object } };
          Object.assign(app.Capacitor.Plugins, { UniOverSchedule: native });
        }
        TestBed.inject(SessionState).setUser(OWNER);
        store.tvs.set([makeTv('phone:n1', { online: true, appOnly: true, agentSlug: null })]);
        await TestBed.inject(PhoneTvs).start();
        plugin.state('n1');
        fixture = TestBed.createComponent(PowerSheet);
        root = fixture.nativeElement;
        fixture.detectChanges();
        // The answer of the app takes some turns.
        for (let i = 0; i < 20; i++) await Promise.resolve();
        fixture.detectChanges();
      };

      beforeEach(() => {
        native.get.mockReset().mockResolvedValue({});
        native.set.mockReset().mockResolvedValue(undefined);
        native.cancel.mockReset().mockResolvedValue(undefined);
      });
      afterEach(() => {
        plugin.remove();
        localStorage.clear();
      });

      it('says what the phone needs and sets the timer in the app', async () => {
        await open(true);
        expect(note()).toBe('Este celular desliga a TV: deixe-o ligado e nesta rede');
        chip('30 min').click();
        fixture.detectChanges();
        confirm().click();
        await fixture.whenStable();
        expect(native.set).toHaveBeenCalledOnce();
        expect(native.set.mock.calls[0][0].id).toBe('n1');
        expect(store.savePowerSchedule).not.toHaveBeenCalled();
      });

      it('shows the timer of the phone and cancels it there', async () => {
        native.get.mockResolvedValue({ active: { dueAt: due, state: 'pending' } });
        await open(true);
        expect(row().querySelector('.schedule-active')?.textContent).toContain('Desliga às');
        expect(note()).toBe('Este celular desliga a TV: deixe-o ligado e nesta rede');
        named('Cancelar agendamento').click();
        await fixture.whenStable();
        expect(native.cancel).toHaveBeenCalledWith({ id: 'n1' });
        expect(store.cancelPowerSchedule).not.toHaveBeenCalled();
      });

      it.each([
        ['off', 'TV desligada'],
        ['already_off', 'TV já desligada'],
        ['uncertain', 'Estado incerto'],
        ['missed', 'Horário perdido: a TV não foi desligada'],
        ['failed', 'Falha ao desligar'],
      ])('tells how the last one ended: %s', async (state, text) => {
        native.get.mockResolvedValue({ last: { dueAt: due, state } });
        await open(true);
        expect(root.querySelector('.schedule-result')?.textContent).toContain(text);
      });

      it('an app without timers says that it has an update', async () => {
        await open(false);
        expect(row().querySelector('.chips')).toBeNull();
        expect(note()).toBe('Atualize o app para este celular desligar a TV');
      });
    });

    it('sits between Desligar and Modo Dormir, so the main action stays the first thing the eye reaches', () => {
      store.canSchedulePowerOff.set(true);
      fixture.detectChanges();
      const now = root.querySelector('.now')!;
      const sleep = root.querySelector('.sleep')!;
      expect(now.compareDocumentPosition(row()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(row().compareDocumentPosition(sleep) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
  });

  it('Esc cancels the same way, and stops the browser from closing it twice', () => {
    const event = new Event('cancel', { cancelable: true });
    root.querySelector('dialog')!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(store.powerOff).not.toHaveBeenCalled();
  });

  it('a touch that begins and ends on the backdrop cancels the same way', () => {
    clickBackdrop(root.querySelector('dialog')!);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(store.powerOff).not.toHaveBeenCalled();
  });

  it('closes the dialog before notifying the page and returns focus to the opener', async () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const second = TestBed.createComponent(PowerSheet);
    second.detectChanges();
    await second.whenStable();
    const dialog = (second.nativeElement as HTMLElement).querySelector('dialog')!;
    const secondClosed = vi.fn<() => void>();
    second.componentInstance.closed.subscribe(() => {
      expect(dialog.open).toBe(false);
      secondClosed();
    });

    clickBackdrop(dialog);

    expect(secondClosed).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('Desligar asks once and closes when it worked', async () => {
    named('Desligar').click();
    await fixture.whenStable();
    expect(store.powerOff).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('keeps the sheet open and shows the reason inside it when the TV does not answer', async () => {
    store.powerOff.mockResolvedValueOnce({
      kind: 'timeout',
      message: 'A TV não respondeu a tempo.',
      retryAfterSeconds: null,
      help: 'timeout',
    });
    named('Desligar').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(closed).not.toHaveBeenCalled();
    const alert = root.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe('A TV não respondeu a tempo.');
    expect(named('Desligar').disabled).toBe(false);
  });

  describe('with the TV off or not answering', () => {
    const update = () => fixture.detectChanges();

    it.each([
      ['tv-off', 'tv_off'],
      ['tv-unreachable', 'tv_unresponsive'],
      ['unresponsive', null],
      ['hot', 'tv_standby'],
    ] as const)('puts a green Ligar in the place of Desligar (%s, %s)', (status, link) => {
      store.status.set(status);
      store.linkState.set(link);
      store.state.set({ ...HOT, power: 'off' });
      update();
      expect(titles()).toEqual(['Ligar', 'Modo Dormir']);
      expect(root.querySelector('dialog')!.getAttribute('aria-label')).toBe('Ligar a TV');
      expect(named('Ligar').closest('.opt')!.classList).toContain('turn-on');
      expect(root.querySelector('.opt.danger')).toBeNull();
    });

    it('Ligar asks to turn the TV on, never to turn it off, and leaves the sheet', async () => {
      store.status.set('tv-unreachable');
      update();
      named('Ligar').click();
      await vi.waitFor(() => expect(store.wake).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
      expect(store.powerOff).not.toHaveBeenCalled();
    });

    it('stays as it was when nothing can turn the TV on', () => {
      store.status.set('tv-unreachable');
      store.canTurnOn.set(false);
      update();
      expect(titles()).toEqual(['Desligar', 'Modo Dormir']);
    });
  });

  it('blocks both buttons while the request is going', async () => {
    let release!: () => void;
    store.powerOff.mockReturnValueOnce(new Promise((resolve) => (release = () => resolve(null))));
    named('Desligar').click();
    fixture.detectChanges();
    expect(named('Desligar').disabled).toBe(true);
    expect(root.querySelector<HTMLButtonElement>('button.sleep')!.disabled).toBe(true);
    named('Desligar').click();
    expect(store.powerOff).toHaveBeenCalledTimes(1);
    release();
    await fixture.whenStable();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('cannot confirm while the remote cannot send', () => {
    store.canSend.set(false);
    fixture.detectChanges();
    expect(named('Desligar').disabled).toBe(true);
  });
});

describe('PowerSheet leaving smoothly', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<PowerSheet>>;
  let root: HTMLElement;
  let closed: ReturnType<typeof vi.fn<() => void>>;

  const named = (name: string) =>
    [...root.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === name,
    )!;
  const dialog = () => root.querySelector('dialog')!;
  /** Esc: o navegador dispara `cancel` no <dialog> (tocar fora segue o mesmo caminho). */
  const cancel = () => dialog().dispatchEvent(new Event('cancel', { cancelable: true }));

  /** Ends the transition of the way out, which jsdom does not run. */
  let endExit!: () => void;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const finished = new Promise<void>((resolve) => (endExit = resolve));
    HTMLElement.prototype.getAnimations = () => [
      { effect: null, finished } as unknown as Animation,
    ];
    store = createFakeTvStore();
    TestBed.configureTestingModule({ providers: [{ provide: TvStore, useValue: store }] });
    fixture = TestBed.createComponent(PowerSheet);
    closed = vi.fn<() => void>();
    fixture.componentInstance.closed.subscribe(closed);
    fixture.detectChanges();
    await fixture.whenStable();
    root = fixture.nativeElement;
  });

  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations');
  });

  it('Esc starts the exit and only emits closed when the transition ends', async () => {
    cancel();
    expect(dialog().classList.contains('closing')).toBe(true);
    expect(closed).not.toHaveBeenCalled();

    endExit();
    await vi.advanceTimersByTimeAsync(0);
    expect(closed).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('does not wait forever: after the safety limit it closes even if no transition ever ends', () => {
    cancel();
    vi.advanceTimersByTime(299);
    expect(closed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('closes at once for who asked for less motion', () => {
    HTMLElement.prototype.getAnimations = () => [];
    cancel();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('after a successful power off, waits for the exit and cannot ask again while it fades', async () => {
    named('Desligar').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.powerOff).toHaveBeenCalledTimes(1);
    expect(closed).not.toHaveBeenCalled();
    expect(dialog().classList.contains('closing')).toBe(true);

    named('Desligar').click();
    cancel();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.powerOff).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(300);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('a failed power off does not start the exit: the reason shows inside the open sheet', async () => {
    store.powerOff.mockResolvedValueOnce({
      kind: 'timeout',
      message: 'A TV não respondeu a tempo.',
      retryAfterSeconds: null,
      help: 'timeout',
    });
    named('Desligar').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(dialog().classList.contains('closing')).toBe(false);
    expect(closed).not.toHaveBeenCalled();
  });
});

describe('PowerSheet, Modo Dormir', () => {
  let store: FakeTvStore;
  let livre: { sleep: ReturnType<typeof vi.fn> };
  let fixture: ReturnType<typeof TestBed.createComponent<PowerSheet>>;
  let root: HTMLElement;
  let closed: ReturnType<typeof vi.fn<() => void>>;

  const blackOut = () => root.querySelector<HTMLButtonElement>('button.sleep') ?? undefined;
  /** O nome de cada botão como o leitor de tela ouve: no Modo Dormir, só o título (o nome falado traz também a dica). */
  const names = () =>
    [...root.querySelectorAll<HTMLButtonElement>('button')].map((b) =>
      b.classList.contains('sleep')
        ? b.querySelector('.opt-title')?.textContent?.trim()
        : b.textContent?.trim(),
    );

  async function open(kind: 'android' | 'samsung' | null = 'android') {
    store = createFakeTvStore();
    store.tvs.set([makeTv('sala', { name: 'Sala', kind })]);
    // Só o pedido de dormir: a folha não pergunta nada antes de mostrar o botão.
    livre = { sleep: vi.fn().mockResolvedValue(undefined) };
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        { provide: TvLivreApi, useValue: livre },
      ],
    });
    fixture = TestBed.createComponent(PowerSheet);
    closed = vi.fn<() => void>();
    fixture.componentInstance.closed.subscribe(closed);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    root = fixture.nativeElement;
  }

  it('puts Modo Dormir last, after Desligar, with no hint text', async () => {
    await open();
    const labels = names();
    expect(labels.at(-1)).toBe('Modo Dormir');
    expect(labels.indexOf('Modo Dormir')).toBeGreaterThan(labels.indexOf('Desligar'));
    const sleep = blackOut()!;
    expect(sleep.disabled).toBe(false);
    // O nome falado vem do próprio texto visível (título e dica), como pede a regra de nome igual ao rótulo.
    expect(sleep.hasAttribute('aria-labelledby')).toBe(false);
    expect(root.querySelector('#power-text')).toBeNull();
    expect(root.textContent).not.toContain('qualquer botão acorda');
  });

  it('never hides it on an Android TV, ready from the first frame, even before knowing the kind', async () => {
    // O dono perdeu o Modo Dormir quando a resposta "o TV Livre está na TV?" voltou falsa: agora não há pergunta.
    for (const kind of ['android', null] as const) {
      TestBed.resetTestingModule();
      await open(kind);
      expect(blackOut()?.disabled).toBe(false);
      expect(blackOut()?.hasAttribute('aria-busy')).toBe(false);
    }
  });

  it('hides it only on a Samsung, which does not run the TV Livre', async () => {
    await open('samsung');
    expect(blackOut()).toBeUndefined();
  });

  it('announces itself busy while the computer installs the TV Livre and opens the sleep mode', async () => {
    await open();
    let done: () => void = () => undefined;
    livre.sleep.mockReturnValue(new Promise<void>((resolve) => (done = resolve)));
    blackOut()!.click();
    fixture.detectChanges();
    expect(blackOut()?.getAttribute('aria-busy')).toBe('true');
    expect(blackOut()?.disabled).toBe(true);
    done();
    await fixture.whenStable();
    expect(livre.sleep).toHaveBeenCalledTimes(1);
  });

  it('shows only Modo Dormir, with no shutdown and no schedule, to someone who controls the TV but cannot power it off', async () => {
    store = createFakeTvStore();
    livre = { sleep: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        { provide: TvLivreApi, useValue: livre },
        { provide: TvAccess, useValue: { power: signal(false) } },
      ],
    });
    fixture = TestBed.createComponent(PowerSheet);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    root = fixture.nativeElement;

    expect(root.querySelector('dialog')?.getAttribute('aria-label')).toBe('Apagar a tela');
    expect(names()).toEqual(['Modo Dormir']);
    expect(root.textContent).not.toContain('emissor infravermelho');
    expect(root.querySelector('.schedule')).toBeNull();
  });

  it('opens the sleep mode with no time (the TV keeps its own) and leaves the sheet', async () => {
    await open();
    blackOut()!.click();
    await fixture.whenStable();
    expect(livre.sleep).toHaveBeenCalledWith();
  });

  describe('for a guest whose computer is too old to sleep without installing', () => {
    const older = ['tv.remote', 'tv.kind.android', 'tv.adb', TV_LIVRE_CAPABILITY];
    const hint = () => blackOut()?.querySelector('.opt-hint')?.textContent?.trim();

    // O papel fica guardado como dica no armazenamento: não pode vazar para os outros testes.
    afterEach(() => localStorage.clear());

    async function openWith(role: 'guest' | 'owner', tv: Parameters<typeof makeTv>[1]) {
      await open();
      TestBed.inject(SessionState).setUser({
        id: 'conta',
        email: 'c@exemplo.com',
        displayName: 'Conta',
        role,
      });
      store.tvs.set([makeTv('sala', { name: 'Sala', ...tv })]);
      fixture.detectChanges();
      await fixture.whenStable();
    }

    it('turns the button off with a short notice instead of failing after the tap', async () => {
      await openWith('guest', { capabilities: older });
      expect(blackOut()?.disabled).toBe(true);
      expect(hint()).toBe('Peça para atualizar o agente do PC.');
      blackOut()!.click();
      await fixture.whenStable();
      expect(livre.sleep).not.toHaveBeenCalled();
    });

    it('keeps the button for a guest whose computer can sleep without installing', async () => {
      await openWith('guest', { capabilities: [...older, TV_LIVRE_SLEEP_NO_INSTALL_CAPABILITY] });
      expect(blackOut()?.disabled).toBe(false);
      expect(hint()).toBeUndefined();
    });

    it('changes nothing for the owner, who may install', async () => {
      await openWith('owner', { capabilities: older });
      expect(blackOut()?.disabled).toBe(false);
      expect(hint()).toBeUndefined();
    });

    it('keeps the button when it is not known: agent offline or no capability list', async () => {
      await openWith('guest', { online: false, capabilities: older });
      expect(blackOut()?.disabled).toBe(false);
      TestBed.resetTestingModule();
      await openWith('guest', { capabilities: [] });
      expect(blackOut()?.disabled).toBe(false);
    });
  });

  it('says why in the sheet when the TV does not take it, and stays open', async () => {
    await open();
    livre.sleep.mockRejectedValue(new HttpErrorResponse({ status: 503 }));
    blackOut()!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('.ui-notice.bad[role="alert"]')).not.toBeNull();
    expect(closed).not.toHaveBeenCalled();
  });
});

describe('showsSleep', () => {
  it('hides the sleep mode on TVs without TV Livre', () => {
    expect(showsSleep('android')).toBe(true);
    expect(showsSleep('samsung')).toBe(false);
    expect(showsSleep('roku')).toBe(false);
  });
});
