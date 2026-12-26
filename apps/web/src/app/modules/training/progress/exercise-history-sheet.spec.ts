import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ExerciseHistorySheet, type HistoryChoice } from './exercise-history-sheet';

const CHOICES: readonly HistoryChoice[] = [
  { id: 'row', name: 'Remada curvada', last: '20/10' },
  { id: 'bench', name: 'Supino reto c/ barra', last: '18/10' },
  { id: 'squat', name: 'Agachamento búlgaro', last: '02/01' },
];

@Component({
  imports: [ExerciseHistorySheet],
  template: `<app-exercise-history-sheet
    [choices]="choices()"
    (picked)="events.push('picked:' + $event)"
    (closed)="events.push('closed')"
  />`,
})
class Host {
  readonly choices = signal(CHOICES);
  readonly events: string[] = [];
}

describe('ExerciseHistorySheet', () => {
  async function render(choices = CHOICES) {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.choices.set(choices);
    fixture.detectChanges();
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const search = el.querySelector<HTMLInputElement>('input[type="search"]')!;
    const rows = () => Array.from(el.querySelectorAll<HTMLButtonElement>('.list button'));
    return {
      fixture,
      el,
      rows,
      events: fixture.componentInstance.events,
      names: () => rows().map((row) => row.querySelector('.ui-row-title')?.textContent?.trim()),
      type(value: string) {
        search.value = value;
        search.dispatchEvent(new Event('input'));
        fixture.detectChanges();
      },
    };
  }

  const ALL = CHOICES.map((choice) => choice.name);
  const none = (el: HTMLElement) => el.querySelector('.none[role="status"]');

  it('lists every choice in the received order, with the date of the last workout', async () => {
    const { el, names, rows } = await render();

    expect(names()).toEqual(ALL);
    expect(rows()[1].querySelector('.ui-row-sub')?.textContent?.trim()).toBe(
      'último treino em 18/10',
    );
    expect(none(el)).toBeNull();
  });

  it.each([
    ['BULGARO', ['Agachamento búlgaro']],
    ['  barra   supi ', ['Supino reto c/ barra']],
    ['c/barra', ['Supino reto c/ barra']],
    ['ada', ['Remada curvada']],
    ['r', ALL],
  ])('matches %j ignoring case, accents, punctuation and word order', async (query, expected) => {
    const { names, type } = await render();

    type(query);

    expect(names()).toEqual(expected);
  });

  it('requires every word of the search to be in the name', async () => {
    const { el, rows, type } = await render();

    type('supino curvada');

    expect(rows()).toHaveLength(0);
    expect(none(el)).not.toBeNull();
    expect(el.querySelector('.list')).toBeNull();
  });

  it.each(['', '   ', '/-?!'])('shows everything again for the blank search %j', async (query) => {
    const { el, names, type } = await render();
    type('zzzz');

    type(query);

    expect(names()).toEqual(ALL);
    expect(none(el)).toBeNull();
  });

  it('says nothing was found when there is no choice at all', async () => {
    const { el, rows } = await render([]);

    expect(rows()).toHaveLength(0);
    expect(none(el)?.textContent?.trim()).toBe('Nenhum exercício com histórico achado.');
  });

  it('keeps the search applied when the choices change', async () => {
    const { fixture, names, type } = await render();
    type('supino');

    fixture.componentInstance.choices.set([
      ...CHOICES,
      { id: 'incline', name: 'Supino inclinado', last: '21/10' },
    ]);
    fixture.detectChanges();

    expect(names()).toEqual(['Supino reto c/ barra', 'Supino inclinado']);
  });

  it('reports the tapped exercise and then closes', async () => {
    const { el, events, rows, type } = await render();
    type('agacha');

    rows()[0].click();

    expect(events).toEqual(['picked:squat', 'closed']);
    expect(el.querySelector('dialog')!.open).toBe(false);
  });

  it('closes by the cancel button without picking anything', async () => {
    const { el, events } = await render();
    const cancel = el.querySelector<HTMLButtonElement>('.footer button')!;
    expect(cancel.textContent?.trim()).toBe('Cancelar');

    cancel.click();

    expect(events).toEqual(['closed']);
  });
});
