import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TvLivreStore } from '../data/livre-store';
import { DEFAULT_LIVRE_CONFIG, LivreConfig } from '../data/livre-types';
import { LivreDisplayOptions } from './livre-display-options';

const CONFIG: LivreConfig = {
  ...DEFAULT_LIVRE_CONFIG,
  clock: { enabled: true, size: 'medium', format: 'auto', seconds: false, date: true },
  icons: { size: 'small', labels: 'never' },
  builtin: { settings: true, sleep: true, network: false, inputs: true, brand: false },
};

describe('LivreDisplayOptions', () => {
  const createStore = () => ({
    draft: signal<LivreConfig | null>(CONFIG),
    launcherExtras: signal(true),
    canUse: signal(true),
    busy: signal<string | null>(null),
    setClock: vi.fn(),
    setIcons: vi.fn(),
    setBuiltin: vi.fn(),
  });
  let store: ReturnType<typeof createStore>;
  let fixture: ComponentFixture<LivreDisplayOptions>;
  let el: HTMLElement;

  beforeEach(() => {
    store = createStore();
    TestBed.configureTestingModule({ providers: [{ provide: TvLivreStore, useValue: store }] });
  });

  async function render(draft: LivreConfig | null = CONFIG): Promise<void> {
    store.draft.set(draft);
    fixture = TestBed.createComponent(LivreDisplayOptions);
    el = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
  }

  const inputs = (selector = 'input') => [...el.querySelectorAll<HTMLInputElement>(selector)];
  const textOf = (input: HTMLInputElement) => input.closest('label')!.textContent!.trim();
  const toggle = (label: string) =>
    inputs('input[role="switch"]').find((input) => textOf(input) === label)!;

  it('draws nothing while there is no draft', async () => {
    await render(null);
    expect(el.children).toHaveLength(0);
  });

  it('marks what the draft has in every choice and switch', async () => {
    await render();
    expect(
      inputs('input[type="radio"]:checked').map((input) => [input.name, textOf(input)]),
    ).toEqual([
      ['livre-clock-size', 'Médio'],
      ['livre-clock-format', 'Da TV'],
      ['livre-icons-size', 'Pequenos'],
      ['livre-icons-names', 'Nunca'],
    ]);
    expect(inputs('input[role="switch"]').map((input) => [textOf(input), input.checked])).toEqual([
      ['Mostrar o Relógio', true],
      ['Mostrar os Segundos', false],
      ['Mostrar a Data', true],
      ['Círculo Dormir', true],
      ['Círculo Rede', false],
      ['Círculo Entradas', true],
      ['Nome do Sistema no Canto', false],
    ]);
  });

  it('keeps the date on offer with the clock off, and turns the clock on again', async () => {
    await render({ ...CONFIG, clock: { ...CONFIG.clock, enabled: false } });
    expect(toggle('Mostrar os Segundos')).toBeUndefined();
    toggle('Mostrar a Data').click();
    toggle('Mostrar o Relógio').click();
    expect(store.setClock.mock.calls).toEqual([[{ date: false }], [{ enabled: true }]]);
  });

  it('changes only the circle of the switch', async () => {
    await render();
    toggle('Círculo Entradas').click();
    toggle('Círculo Rede').click();
    expect(store.setBuiltin.mock.calls).toEqual([[{ inputs: false }], [{ network: true }]]);
  });

  it.each([
    ['the TV cannot be used', () => store.canUse.set(false)],
    ['another action is running', () => store.busy.set('apply')],
  ])('locks every choice while %s', async (_reason, block) => {
    await render();
    expect(inputs().some((input) => input.disabled)).toBe(false);

    block();
    await fixture.whenStable();
    expect(inputs().every((input) => input.disabled)).toBe(true);
  });
});
