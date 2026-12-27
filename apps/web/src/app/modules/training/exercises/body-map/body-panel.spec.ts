import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { LocalExercise } from '../../data/catalog/exercise';
import { LastSetLabels } from '../last-set-labels';
import { BodyPanel, PANEL_ROWS } from './body-panel';

function exercise(id: string, equipment = 'barbell'): LocalExercise {
  return { id, name: `Exercise ${id}`, equipment, recordType: 'weight-reps' } as LocalExercise;
}

describe('BodyPanel', () => {
  const labels = signal<ReadonlyMap<string, string | null>>(new Map());
  let request: ReturnType<typeof vi.fn>;
  let fixture: ComponentFixture<BodyPanel>;
  let el: HTMLElement;

  async function show(exercises: readonly LocalExercise[], weekSets = 0, muscle = 'chest') {
    fixture.componentRef.setInput('muscle', muscle);
    fixture.componentRef.setInput('exercises', exercises);
    fixture.componentRef.setInput('weekSets', weekSets);
    fixture.detectChanges();
    await fixture.whenStable();
  }

  const texts = (selector: string) =>
    Array.from(el.querySelectorAll(selector), (node) => node.textContent?.trim());
  const requested = () =>
    (request.mock.calls.at(-1)![0] as readonly LocalExercise[]).map((item) => item.id);

  beforeEach(() => {
    labels.set(new Map());
    request = vi.fn();
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: LastSetLabels, useValue: { labels, request } }],
    });
    fixture = TestBed.createComponent(BodyPanel);
    el = fixture.nativeElement as HTMLElement;
  });

  it('lists only the first rows, keeps the given order and counts the whole list', async () => {
    const all = ['d', 'a', 'c', 'b'].map((id) => exercise(id));
    await show(all);

    expect(PANEL_ROWS).toBe(3);
    expect(texts('.ui-row-title')).toEqual(['Exercise d', 'Exercise a', 'Exercise c']);
    expect(texts('.foot a')).toEqual(['Ver Todos (4)']);
    expect(requested()).toEqual(['d', 'a', 'c']);
  });

  it.each([1, PANEL_ROWS])('lists every exercise when there are %i', async (count) => {
    await show(Array.from({ length: count }, (_, index) => exercise(String(index))));

    expect(el.querySelectorAll('li')).toHaveLength(count);
    expect(texts('.foot a')).toEqual([`Ver Todos (${count})`]);
  });

  it('shows only the empty message when the muscle has no exercises', async () => {
    await show([]);

    expect(texts('.none')).toEqual(['Nenhum exercício deste músculo no catálogo.']);
    expect(el.querySelector('ul')).toBeNull();
    expect(el.querySelector('.foot')).toBeNull();
    expect(requested()).toEqual([]);
  });

  it.each([
    [0, 'Nenhuma série nesta semana', false],
    [1, '1 série nesta semana', true],
    [2, '2 séries nesta semana', true],
  ])('describes %i sets in the week', async (sets, text, accent) => {
    await show([], sets);

    expect(texts('.ui-chip')).toEqual([text]);
    expect(el.querySelector('.ui-chip')!.classList.contains('accent')).toBe(accent);
  });

  it('adds the last set to a row only when there is a record', async () => {
    await show([exercise('a'), exercise('b', 'dumbbell'), exercise('c')]);
    const unread = texts('.ui-row-sub');

    labels.set(
      new Map([
        ['a', '3 × 10'],
        ['b', null],
      ]),
    );
    await fixture.whenStable();

    expect(texts('.ui-row-sub')).toEqual([
      `${unread[0]} · seu último: 3 × 10`,
      unread[1],
      unread[2],
    ]);
    expect(unread[1]).not.toBe(unread[0]);
  });

  it('falls back to the raw ids for unknown muscle and equipment', async () => {
    await show([exercise('a', 'unknown-equipment')], 0, 'unknown-muscle');

    expect(texts('h3')).toEqual(['unknown-muscle']);
    expect(texts('.ui-row-sub')).toEqual(['unknown-equipment']);
  });

  it('follows a change of muscle, updating links and asking for the new rows', async () => {
    await show([exercise('a')], 4);
    await show([exercise('z')], 0, 'lats');

    expect(texts('h3')).toEqual(['Dorsais']);
    expect(texts('.ui-chip')).toEqual(['Nenhuma série nesta semana']);
    expect(el.querySelector('.ui-row')!.getAttribute('href')).toBe('/treino/exercicios/z');
    expect(el.querySelector('.foot a')!.getAttribute('href')).toBe(
      '/treino/exercicios?muscle=lats',
    );
    expect(requested()).toEqual(['z']);
  });

  it('labels each panel with its own heading', async () => {
    await show([]);
    const other = TestBed.createComponent(BodyPanel);
    other.componentRef.setInput('muscle', 'lats');
    other.componentRef.setInput('exercises', []);
    other.componentRef.setInput('weekSets', 0);
    await other.whenStable();

    const headingId = (root: HTMLElement) => {
      const id = root.querySelector('h3')!.id;
      expect(root.querySelector('section')!.getAttribute('aria-labelledby')).toBe(id);
      return id;
    };
    expect(headingId(el)).not.toBe(headingId(other.nativeElement));
  });
});
