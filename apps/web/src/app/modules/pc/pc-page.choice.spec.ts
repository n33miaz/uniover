import { computed, signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { PcChoice } from '../../core/direct/pc-choice';
import { PcAvailability, type PcStatus } from '../../core/modules/pc-availability';
import { SessionState } from '../../core/session/session-state';
import { PcCountdownState } from './data/pc-countdown';
import { PcStore } from './data/pc-store';
import { PcPage } from './pc-page';
import { createFakePcStore, status } from './pc-test-kit';
import { PcPowerWindow } from './pages/power.page';

const DESK = { id: 'pc-desk', name: 'Desk' };
const NOTEBOOK = { id: 'pc-notebook', name: 'Notebook' };
const PCS = [
  { ...DESK, online: true, current: true },
  { ...NOTEBOOK, online: false, current: false },
];

function setup(initial: Partial<PcStatus> = {}, phase: 'ready' | 'offline' = 'ready') {
  const store = createFakePcStore(phase);
  const current = signal<PcStatus | null>(
    status({ agentId: DESK.id, name: DESK.name, pcs: PCS, ...initial }),
  );
  const use = vi.fn(() => Promise.resolve(true));
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: PcStore, useValue: store },
      {
        provide: PcAvailability,
        useFactory: () => {
          const choice = TestBed.inject(PcChoice);
          return {
            status: current.asReadonly(),
            capabilities: () => [],
            inUse: computed(() => choice.id() ?? current()?.agentId ?? null),
            use,
          };
        },
      },
    ],
  });
  TestBed.inject(SessionState).setUser({
    id: 'person',
    email: 'person@example.com',
    displayName: 'person',
    role: 'owner',
  });
  return { store, current, use, choice: TestBed.inject(PcChoice) };
}

function render<T>(type: Type<T>) {
  const fixture = TestBed.createComponent(type);
  fixture.detectChanges();
  return { fixture, root: fixture.nativeElement as HTMLElement };
}

const options = (root: HTMLElement) => [
  ...root.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] [role="radio"]'),
];
const byText = (root: HTMLElement, text: string) =>
  [...root.querySelectorAll('button')].find((button) => button.textContent?.trim() === text)!;

beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

describe('PcPage with more than one PC', () => {
  it('offers the PCs as options, with the one in use checked and without the old rule', () => {
    setup();
    const { fixture, root } = render(PcPage);
    (fixture.componentInstance as unknown as { pcsOpen: { set(open: boolean): void } }).pcsOpen.set(
      true,
    );
    fixture.detectChanges();
    expect(options(root).map((option) => option.getAttribute('aria-checked'))).toEqual([
      'true',
      'false',
    ]);
    expect(options(root).map((option) => option.tabIndex)).toEqual([0, -1]);
    expect(options(root)[0].textContent).toContain('Em Uso');
    expect(root.textContent).not.toContain('O controle usa o PC que está conectado.');
  });

  it('takes the list of PCs away in the same tap that picks one', async () => {
    setup();
    const { fixture, root } = render(PcPage);
    (fixture.componentInstance as unknown as { pcsOpen: { set(open: boolean): void } }).pcsOpen.set(
      true,
    );
    fixture.detectChanges();
    // A browser where the way out of a sheet would take some time.
    Object.defineProperty(root.querySelector('app-pc-list-sheet dialog'), 'getAnimations', {
      value: () => [{ finished: new Promise(() => undefined) }],
    });
    options(root)[1].click();
    await Promise.resolve();
    fixture.detectChanges();
    expect(root.querySelector('app-pc-list-sheet')).toBeNull();
  });

  it('says which PC is off, and the arrows only move the focus until one is touched', () => {
    const { use } = setup({ online: false }, 'offline');
    const { fixture, root } = render(PcPage);
    document.body.append(root);
    expect(root.querySelector('.empty h2')?.textContent).toBe('Desk Está Desconectado');

    const [desk, notebook] = options(root);
    desk.focus();
    desk.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    fixture.detectChanges();
    expect(document.activeElement).toBe(notebook);
    expect(options(root).map((option) => option.tabIndex)).toEqual([-1, 0]);
    expect(use).not.toHaveBeenCalled();

    notebook.click();
    expect(use).toHaveBeenCalledExactlyOnceWith(NOTEBOOK);
    fixture.destroy();
  });

  it('offers to wake the PC in use through the connected one', () => {
    setup(
      {
        online: false,
        pcs: [
          { ...DESK, online: false, current: true },
          { ...NOTEBOOK, online: true, current: false },
        ],
      },
      'offline',
    );
    vi.spyOn(TestBed.inject(SessionState), 'isAuthenticated').mockReturnValue(true);
    const { root } = render(PcPage);
    expect(byText(root, 'Ligar Usando Notebook')).toBeDefined();
  });

  it('says the chosen PC was removed until the person dismisses it', () => {
    const { choice } = setup();
    choice.choose(NOTEBOOK);
    const { fixture, root } = render(PcPage);
    choice.forget();
    fixture.detectChanges();
    expect(root.querySelector('.notice')?.textContent).toContain(
      'Notebook não está mais na sua conta.',
    );
    byText(root, 'Entendi').click();
    fixture.detectChanges();
    expect(root.querySelector('.notice')).toBeNull();
  });

  it('closes the power window when the PC changes', () => {
    const { choice } = setup();
    const { fixture, root } = render(PcPage);
    (
      fixture.componentInstance as unknown as { powerOpen: { set(open: boolean): void } }
    ).powerOpen.set(true);
    fixture.detectChanges();
    expect(root.querySelector('app-pc-power-window')).not.toBeNull();
    choice.choose(NOTEBOOK);
    TestBed.tick();
    fixture.detectChanges();
    expect(root.querySelector('app-pc-power-window')).toBeNull();
  });
});

describe('the sheets of the bottom keys with more than one PC', () => {
  it.each([
    ['mediaOpen', 'app-pc-media-page'],
    ['clipboardOpen', 'app-pc-clipboard-page'],
  ])('%s closes when the PC changes', (name, content) => {
    const { choice } = setup();
    const { fixture, root } = render(PcPage);
    (fixture.componentInstance as unknown as Record<string, { set(open: boolean): void }>)[
      name
    ].set(true);
    fixture.detectChanges();
    expect(root.querySelector(content)).not.toBeNull();
    choice.choose(NOTEBOOK);
    TestBed.tick();
    fixture.detectChanges();
    expect(root.querySelector(content)).toBeNull();
  });
});

describe('PcPowerWindow with more than one PC', () => {
  it.each([
    ['Suspender', 'Suspender Desk?'],
    ['Desligar', 'Desligar Desk?'],
    ['Hibernar', 'Hibernar Desk?'],
    ['Reiniciar', 'Reiniciar Desk?'],
    ['Encerrar Sessão', 'Encerrar a sessão do Windows em Desk?'],
  ])('%s asks about the PC by its name', (label, question) => {
    const { store } = setup();
    store.capabilities.set(['pc.power.v2', 'pc.power.hibernate.v1']);
    const { fixture, root } = render(PcPowerWindow);
    byText(root, label).click();
    fixture.detectChanges();
    expect(root.querySelector('app-pc-confirm-sheet h2')?.textContent).toBe(question);
  });

  it('a confirmation touched after the PC changed shuts nothing down, and the question goes away', () => {
    const { store, current } = setup();
    const { fixture, root } = render(PcPowerWindow);
    byText(root, 'Desligar').click();
    fixture.detectChanges();
    const confirm = [
      ...root.querySelectorAll<HTMLButtonElement>('app-pc-confirm-sheet button'),
    ].find((button) => button.textContent?.trim() === 'Desligar')!;

    // Nothing was chosen: the default of the API moved to the notebook.
    current.set(status({ agentId: NOTEBOOK.id, name: NOTEBOOK.name, pcs: PCS }));
    confirm.click();
    expect(store.startCountdown).not.toHaveBeenCalled();
    fixture.detectChanges();
    expect(root.querySelector('app-pc-confirm-sheet')).toBeNull();
  });

  it('the window leaves when another PC comes into use: Desligar may be a single tap', () => {
    const { current } = setup();
    const { fixture, root } = render(PcPowerWindow);
    const closed = vi.fn();
    (fixture.componentInstance as PcPowerWindow).closed.subscribe(closed);
    expect(root.querySelector('dialog')?.open).toBe(true);
    current.set(status({ agentId: NOTEBOOK.id, name: NOTEBOOK.name, pcs: PCS }));
    fixture.detectChanges();
    expect(closed).toHaveBeenCalledOnce();
  });

  it('offers to cancel the countdown only while the PC that is counting is in use', async () => {
    const { store, choice } = setup();
    choice.choose(DESK);
    let answer!: (value: { failure: null; countdownId: string }) => void;
    store.startCountdown.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const { fixture, root } = render(PcPowerWindow);
    byText(root, 'Desligar').click();
    fixture.detectChanges();
    [...root.querySelectorAll<HTMLButtonElement>('app-pc-confirm-sheet button')]
      .find((button) => button.textContent?.trim() === 'Desligar')!
      .click();

    choice.choose(NOTEBOOK);
    answer({ failure: null, countdownId: 'c1' });
    await fixture.whenStable();
    const countdown = TestBed.inject(PcCountdownState);
    expect(countdown.current()).toBeNull();
    choice.choose(DESK);
    expect(countdown.current()?.countdownId).toBe('c1');
  });
});
