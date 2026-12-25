import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CatalogRepository } from '../data/catalog/catalog-repository';
import { localExercise, setupTraining } from '../data/sync/training-test-kit';
import { eventually } from '../shell/screen-test-kit';
import type { LiveEntry } from './live-plan';
import { LiveStore } from './live-store';
import { PlanSheet } from './plan-sheet';

function entry(exerciseId: string, overrides: Partial<LiveEntry> = {}): LiveEntry {
  return {
    key: `item:${exerciseId}`,
    itemId: `id-${exerciseId}`,
    planExerciseId: exerciseId,
    exerciseId,
    doneSets: 0,
    targetSets: 3,
    skipped: false,
    extra: false,
    swapped: false,
    ...overrides,
  };
}

const outside = (exerciseId: string, doneSets: number) =>
  entry(exerciseId, {
    key: `extra:${exerciseId}`,
    itemId: null,
    targetSets: null,
    extra: true,
    doneSets,
  });

const exercises = ['supino', 'crucifixo', 'flexao', 'remada'].map((id) =>
  localExercise(id, {
    name: id,
    primaryMuscles: id === 'remada' ? ['lats'] : ['chest'],
    equipment: 'barbell',
  }),
);

const live = {
  exercises: signal(new Map(exercises.map((exercise) => [exercise.id, exercise]))),
  canSwapEntry: vi.fn<(key: string) => boolean>(),
  finishExercise: vi.fn<(key: string) => Promise<boolean>>(),
  swapEntry: vi.fn<(key: string, exercise: unknown) => Promise<string>>(),
};

async function open(entries: LiveEntry[], focusKey: string | null = null) {
  const training = setupTraining();
  TestBed.configureTestingModule({ providers: [{ provide: LiveStore, useValue: live }] });
  training.pause();
  await TestBed.inject(CatalogRepository).applyRemote(exercises);
  const fixture = TestBed.createComponent(PlanSheet);
  fixture.componentRef.setInput('entries', entries);
  fixture.componentRef.setInput('names', new Map(exercises.map((e) => [e.id, e.name])));
  fixture.componentRef.setInput('focusKey', focusKey);
  const chosen: string[] = [];
  const events = { add: vi.fn(), closed: vi.fn(), finishedFocus: vi.fn() };
  const sheet = fixture.componentInstance;
  sheet.chosen.subscribe((key) => chosen.push(key));
  sheet.add.subscribe(events.add);
  sheet.closed.subscribe(events.closed);
  sheet.finishedFocus.subscribe(events.finishedFocus);
  fixture.detectChanges();
  const element = fixture.nativeElement as HTMLElement;
  const rows = () => Array.from(element.querySelectorAll('li'));
  const text = (row: Element, selector: string) => row.querySelector(selector)?.textContent?.trim();
  const button = (label: string) =>
    Array.from(element.querySelectorAll('button')).find((b) => b.textContent!.includes(label));
  const click = (label: string) => {
    button(label)!.click();
    fixture.detectChanges();
  };
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const heading = () => element.querySelector('h2')!.textContent!.trim();
  const failure = () => element.querySelector('[role="status"].warn')?.textContent?.trim();
  const listed = () => Array.from(element.querySelectorAll('.name'), (name) => name.textContent);
  return {
    fixture,
    element,
    chosen,
    events,
    rows,
    text,
    button,
    click,
    settle,
    heading,
    failure,
    listed,
  };
}

describe('PlanSheet', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    live.canSwapEntry.mockReturnValue(true);
    live.finishExercise.mockResolvedValue(true);
    live.swapEntry.mockResolvedValue('swapped');
  });

  it('describes each line of the day, in order', async () => {
    const { rows, text } = await open([
      entry('supino', { doneSets: 1, swapped: true }),
      entry('crucifixo', { doneSets: 3 }),
      entry('flexao', { skipped: true }),
      entry('remada', { doneSets: 1, finished: true }),
      outside('supino', 1),
      outside('crucifixo', 2),
      outside('flexao', 0),
      entry('apagado'),
    ]);
    expect(rows().map((row) => text(row, '.ui-row-sub'))).toEqual([
      '1 de 3 séries · trocado só hoje',
      '3 de 3 séries · toque para fazer mais uma',
      'pulado · toque para voltar a incluir',
      'finalizado · toque para reabrir',
      'fora da rotina · 1 série',
      'fora da rotina · 2 séries',
      'fora da rotina · 0 séries',
      '0 de 3 séries',
    ]);
    expect(text(rows()[7], '.ui-row-title')).toBe('Exercício removido');
  });

  it('numbers only the lines still to do, and dims the skipped one', async () => {
    const { rows, text } = await open([
      entry('supino', { doneSets: 3 }),
      entry('crucifixo', { skipped: true }),
      entry('flexao'),
    ]);
    expect(rows().map((row) => text(row, '.ui-tile'))).toEqual(['', '', '3']);
    expect(rows()[1].querySelector('.ui-tile')!.classList).toContain('off');
  });

  it('marks the exercise in focus', async () => {
    const { rows, text } = await open([entry('supino'), entry('crucifixo')], 'item:crucifixo');
    expect(rows().map((row) => text(row, '.ui-chip'))).toEqual([undefined, 'Agora']);
  });

  it('offers actions only on routine lines still to do', async () => {
    const { rows } = await open([
      entry('supino'),
      entry('crucifixo', { doneSets: 3 }),
      entry('flexao', { skipped: true }),
      entry('remada', { finished: true }),
      outside('supino', 1),
    ]);
    expect(rows().map((row) => row.querySelector('.row-actions') !== null)).toEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
  });

  it('hides the similar exercises of a line that cannot be swapped', async () => {
    live.canSwapEntry.mockReturnValue(false);
    const { button } = await open([entry('supino')]);
    expect(button('Ver Similares')).toBeUndefined();
    expect(button('Concluir Exercício')).toBeDefined();
  });

  it('asks to focus a tapped line, to add an exercise and to close', async () => {
    const { rows, chosen, events, click } = await open([entry('supino', { skipped: true })]);
    rows()[0].querySelector('button')!.click();
    click('Adicionar Exercício');
    click('Fechar');
    expect(chosen).toEqual(['item:supino']);
    expect(events.add).toHaveBeenCalledTimes(1);
    expect(events.closed).toHaveBeenCalledTimes(1);
    expect(live.finishExercise).not.toHaveBeenCalled();
  });

  it('says the focused exercise was finished', async () => {
    const { click, settle, events, failure } = await open([entry('supino')], 'item:supino');
    click('Concluir Exercício');
    await settle();
    expect(live.finishExercise).toHaveBeenCalledWith('item:supino');
    expect(events.finishedFocus).toHaveBeenCalledTimes(1);
    expect(failure()).toBeUndefined();
  });

  it('keeps the focus when another exercise is finished', async () => {
    const { click, settle, events } = await open([entry('supino')], 'item:crucifixo');
    click('Concluir Exercício');
    await settle();
    expect(events.finishedFocus).not.toHaveBeenCalled();
  });

  it('warns when finishing was not saved', async () => {
    live.finishExercise.mockResolvedValue(false);
    const { click, settle, events, failure } = await open([entry('supino')], 'item:supino');
    click('Concluir Exercício');
    await settle();
    expect(failure()).toBe('A alteração não foi salva.');
    expect(events.finishedFocus).not.toHaveBeenCalled();
  });

  it('holds the actions while finishing is being saved', async () => {
    let release!: (saved: boolean) => void;
    live.finishExercise.mockReturnValue(new Promise((resolve) => (release = resolve)));
    const { button, click, settle } = await open([entry('supino'), entry('crucifixo')]);
    click('Concluir Exercício');
    expect(button('Concluir Exercício')!.disabled).toBe(true);
    expect(button('Ver Similares')!.disabled).toBe(true);

    release(true);
    await settle();
    expect(button('Concluir Exercício')!.disabled).toBe(false);
    expect(live.finishExercise).toHaveBeenCalledTimes(1);
  });

  it('swaps for a similar exercise that is not already in the day', async () => {
    const view = await open([entry('supino'), entry('crucifixo')]);
    view.click('Ver Similares');
    expect(view.heading()).toBe('Exercícios Similares');
    await eventually(view.fixture, () => expect(view.listed()).toEqual(['flexao']));

    view.click('flexao');
    await view.settle();
    expect(live.swapEntry).toHaveBeenCalledWith(
      'item:supino',
      expect.objectContaining({ id: 'flexao' }),
    );
    expect(view.heading()).toBe('Exercícios do Treino');
    expect(view.failure()).toBeUndefined();
    expect(view.events.closed).not.toHaveBeenCalled();
  });

  it('offers the original of a swapped line again', async () => {
    const view = await open([
      entry('supino', { exerciseId: 'flexao', swapped: true }),
      entry('crucifixo'),
    ]);
    view.click('Ver Similares');
    await eventually(view.fixture, () => expect(view.listed()).toEqual(['supino']));
  });

  it('returns to the list, unchanged, when the swap is given up', async () => {
    const view = await open([entry('supino')]);
    view.click('Ver Similares');
    view.click('Cancelar');
    expect(view.heading()).toBe('Exercícios do Treino');
    expect(live.swapEntry).not.toHaveBeenCalled();
    expect(view.events.closed).not.toHaveBeenCalled();
  });

  it.each([
    ['restored', undefined],
    ['not-allowed', 'A alteração não foi salva.'],
  ])('reports a swap that ends as %s', async (outcome, warning) => {
    live.swapEntry.mockResolvedValue(outcome);
    const view = await open([entry('supino')]);
    view.click('Ver Similares');
    await eventually(view.fixture, () => expect(view.listed()).toContain('flexao'));
    view.click('flexao');
    await view.settle();
    expect(view.failure()).toBe(warning);
  });

  it('warns when the swap throws, and clears the warning on the next try', async () => {
    live.swapEntry.mockRejectedValue(new Error('disk'));
    const view = await open([entry('supino')]);
    view.click('Ver Similares');
    await eventually(view.fixture, () => expect(view.listed()).toContain('flexao'));
    view.click('flexao');
    await view.settle();
    expect(view.failure()).toBe('A alteração não foi salva.');

    view.click('Ver Similares');
    view.click('Cancelar');
    expect(view.failure()).toBeUndefined();
  });
});
