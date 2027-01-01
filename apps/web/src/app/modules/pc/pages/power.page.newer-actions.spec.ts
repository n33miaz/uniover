import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AccountScope } from '../../../core/session/account-scope';
import { PcStore } from '../data/pc-store';
import { FakePcStore, createFakePcStore } from '../pc-test-kit';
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
        'Agendar Desligamento',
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
});
