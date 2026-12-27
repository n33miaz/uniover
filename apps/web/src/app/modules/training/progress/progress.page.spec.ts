import { vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { LocalExercise } from '../data/catalog/exercise';
import { localExercise, setupTraining } from '../data/sync/training-test-kit';
import { eventually, seedHistory } from '../shell/screen-test-kit';
import type { TrainingDb } from '../data/training-db';
import { BENCH_HISTORY, setupProgress } from './progress-test-kit';
import { TrainingHeaderActions } from '../shell/training-header-actions';
import { ProgressPage } from './progress.page';

const text = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

describe('ProgressPage', () => {
  async function open(
    url: string,
    seed: (db: TrainingDb) => Promise<void> = async () => undefined,
    extra: LocalExercise[] = [],
  ) {
    const kit = await setupProgress([
      { path: 'treino/progresso', component: ProgressPage },
      { path: '**', children: [] },
    ]);
    if (extra.length > 0) await kit.trainingDb.exercises.bulkPut(extra);
    await seed(kit.trainingDb);
    const harness = await kit.harness();
    await harness.navigateByUrl(url, ProgressPage);
    const el = harness.routeNativeElement as HTMLElement;
    return { ...kit, fixture: harness.fixture, el };
  }

  it('keeps the skeleton after reading an empty local history until the first pull settles', async () => {
    setupTraining();
    TestBed.configureTestingModule({
      providers: [provideRouter([])],
    });
    const fixture = TestBed.createComponent(ProgressPage);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const page = fixture.componentInstance as unknown as { history: { data: () => unknown } };

    await eventually(fixture, () => {
      expect(page.history.data()).not.toBeNull();
      expect(el.querySelector('app-progress-skeleton')).not.toBeNull();
      expect(el.querySelector('.empty')).toBeNull();
    });
  });

  const shown = (el: HTMLElement) => text(el.querySelector('button.exercise'));
  const rows = (el: HTMLElement) =>
    Array.from(el.querySelectorAll<HTMLButtonElement>('app-exercise-history-sheet .list button'));
  const rowNames = (el: HTMLElement) =>
    rows(el).map((row) => text(row.querySelector('.ui-row-title')));
  /** Abre a folha dos exercícios com histórico, pela linha do exercício do gráfico. */
  async function openExercises(fixture: Parameters<typeof eventually>[0], el: HTMLElement) {
    await eventually(fixture, () => expect(el.querySelector('button.exercise')).not.toBeNull());
    el.querySelector<HTMLButtonElement>('button.exercise')!.click();
    fixture.detectChanges();
  }
  const sectionTitles = (el: HTMLElement) =>
    Array.from(el.querySelectorAll('.sections button.toggle .ui-row-title')).map((title) =>
      text(title),
    );

  /** Supino (seis semanas, o último treino no dia 99) e agachamento (um treino no dia 105, mais recente). */
  async function seedTwo(db: TrainingDb) {
    await seedHistory(db, 'supino-reto', BENCH_HISTORY);
    await seedHistory(db, 'agachamento', [[105, 60, 8]]);
  }

  it('only explains what to do, with a way to Hoje, when no training was ever recorded', async () => {
    const { fixture, el } = await open('/treino/progresso');
    await eventually(fixture, () =>
      expect(text(el.querySelector('h2'))).toBe('Nenhum Progresso Ainda'),
    );

    expect(el.querySelector('a[href="/treino"]')).not.toBeNull();
    expect(el.querySelector('app-progress-evolution')).toBeNull();
    expect(el.querySelector('.sections')).toBeNull();
  });

  it('opens on the exercise trained most recently, with the others in the sheet in that order', async () => {
    const { fixture, el } = await open('/treino/progresso', seedTwo);
    await eventually(fixture, () => expect(shown(el)).toBe('Agachamento livre'));
    await eventually(fixture, () => expect(text(el.querySelector('.value'))).toBe('76 kg'));
    await openExercises(fixture, el);
    expect(rowNames(el)).toEqual(['Agachamento livre', 'Supino reto com barra']);
    expect(rows(el).map((row) => row.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
  });

  it('keeps evolution before every secondary progress section', async () => {
    const { fixture, el } = await open('/treino/progresso', seedTwo);
    await eventually(fixture, () =>
      expect(el.querySelector('app-progress-evolution')).not.toBeNull(),
    );

    const main = el.querySelector('.progress')!;
    expect(main.firstElementChild?.tagName.toLowerCase()).toBe('app-progress-evolution');
    const evolution = main.querySelector('app-progress-evolution')!;
    const sections = main.querySelector('.sections')!;
    expect(Boolean(sections)).toBe(true);
    expect(
      evolution.compareDocumentPosition(sections) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('opens on the exercise of the address, the one the exercise sheet links to', async () => {
    const { fixture, el } = await open('/treino/progresso?exercise=supino-reto', seedTwo);
    await eventually(fixture, () => expect(shown(el)).toBe('Supino reto com barra'));
    await eventually(fixture, () => expect(text(el.querySelector('.value'))).toBe('53,8 kg'));
  });

  it('ignores an address with an exercise the catalog does not know', async () => {
    const { fixture, el } = await open('/treino/progresso?exercise=nao-existe', seedTwo);
    await eventually(fixture, () => expect(shown(el)).toBe('Agachamento livre'));
  });

  it('shows an exercise with no record yet, when the sheet links to it before the first training', async () => {
    const { fixture, el } = await open('/treino/progresso?exercise=elevacao', seedTwo);
    await eventually(fixture, () =>
      expect(text(el)).toContain('Sem registro deste exercício ainda'),
    );

    // O exercício pedido dá nome à linha; a folha segue só com os que têm histórico.
    expect(shown(el)).toBe('Elevação lateral');
    expect(text(el.querySelector('.sections .ui-row-sub'))).toBe('Sem registro ainda');
  });

  it('keeps the sections closed, each with its main number on the row', async () => {
    const { fixture, el } = await open('/treino/progresso?exercise=supino-reto', seedTwo);
    await eventually(fixture, () => expect(sectionTitles(el)).toHaveLength(3));

    expect(sectionTitles(el)).toEqual(['Recordes', 'Semana', 'Frequência']);
    const toggles = Array.from(el.querySelectorAll('.sections button.toggle'));
    expect(toggles.map((toggle) => toggle.getAttribute('aria-expanded'))).toEqual([
      'false',
      'false',
      'false',
    ]);
    await eventually(fixture, () =>
      expect(text(el.querySelector('.sections .ui-row-sub'))).toBe(
        'Carga máx. 42,5 kg · 1RM 53,8 kg',
      ),
    );
    expect(el.querySelector('.sections table')).toBeNull();
    expect(el.querySelector('.sections .bars')).toBeNull();
  });

  it('changes the chart and the records when another exercise is tapped', async () => {
    const { fixture, el } = await open('/treino/progresso', seedTwo);
    await eventually(fixture, () => expect(text(el.querySelector('.value'))).toBe('76 kg'));

    await openExercises(fixture, el);
    rows(el)[1].click();

    await eventually(fixture, () => expect(text(el.querySelector('.value'))).toBe('53,8 kg'));
    expect(shown(el)).toBe('Supino reto com barra');
    await eventually(fixture, () =>
      expect(text(el.querySelector('.sections .ui-row-sub'))).toBe(
        'Carga máx. 42,5 kg · 1RM 53,8 kg',
      ),
    );
    // A métrica e o período escolhidos continuam ao trocar de exercício.
    expect(el.querySelector('app-progress-seg button[aria-pressed="true"]')).not.toBeNull();
  });

  it('offers to export in the menu of the header, only while there is history on the screen', async () => {
    const actions = () => TestBed.inject(TrainingHeaderActions).actions();
    const { fixture, el } = await open('/treino/progresso', seedTwo);
    await eventually(fixture, () => expect(actions()).toHaveLength(1));
    expect(actions()[0]).toMatchObject({ label: 'Exportar e Compartilhar', opensSheet: true });
    expect(el.querySelector('app-progress-export')).toBeNull();
    actions()[0].run();
    fixture.detectChanges();
    expect(text(el.querySelector('app-progress-export h2'))).toBe('Exportar e Compartilhar');
    fixture.destroy();
    expect(actions()).toEqual([]);
  });

  it('has nothing to export before the first training', async () => {
    const { fixture, el } = await open('/treino/progresso');
    await eventually(fixture, () => expect(el.querySelector('.empty')).not.toBeNull());
    expect(TestBed.inject(TrainingHeaderActions).actions()).toEqual([]);
  });

  describe('with many exercises', () => {
    const many = Array.from({ length: 8 }, (_, index) =>
      localExercise(`ex-${index + 1}`, { name: `Exercício ${index + 1}`, slug: `ex-${index + 1}` }),
    );
    // O 8 é o mais recente; o 1, o mais antigo.
    const seedMany = async (db: TrainingDb) => {
      for (let index = 1; index <= 8; index++) {
        await seedHistory(db, `ex-${index}`, [[90 + index, 20 + index, 10]]);
      }
    };

    it('lists them all, from the most recent to the oldest', async () => {
      const { fixture, el } = await open('/treino/progresso', seedMany, many);
      await openExercises(fixture, el);
      expect(shown(el)).toBe('Exercício 8');
      expect(rowNames(el)).toEqual([8, 7, 6, 5, 4, 3, 2, 1].map((n) => `Exercício ${n}`));
    });

    it('lets the owner search every exercise with history and pick one', async () => {
      const { fixture, el } = await open('/treino/progresso', seedMany, many);
      await openExercises(fixture, el);
      const sheet = el.querySelector('app-exercise-history-sheet')!;
      expect(sheet).not.toBeNull();
      expect(text(sheet.querySelector('h2'))).toBe('Outro Exercício');
      expect(sheet.querySelectorAll('.list button')).toHaveLength(8);

      const search = sheet.querySelector<HTMLInputElement>('input[type="search"]')!;
      search.value = 'exercicio 1';
      search.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      const rows = Array.from(sheet.querySelectorAll('.list button'));
      expect(rows).toHaveLength(1);
      expect(text(rows[0].querySelector('.ui-row-title'))).toBe('Exercício 1');
      expect(text(rows[0].querySelector('.ui-row-sub'))).toMatch(/^último treino em \d{2}\/\d{2}$/);

      (rows[0] as HTMLButtonElement).click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(shown(el)).toBe('Exercício 1');
      });
    });

    it('says nothing was found when the search matches no exercise with history', async () => {
      const { fixture, el } = await open('/treino/progresso', seedMany, many);
      await openExercises(fixture, el);
      const search = el.querySelector<HTMLInputElement>(
        'app-exercise-history-sheet input[type="search"]',
      )!;
      search.value = 'zzzz';
      search.dispatchEvent(new Event('input'));
      fixture.detectChanges();

      expect(text(el.querySelector('app-exercise-history-sheet .none'))).toBe(
        'Nenhum exercício com histórico achado.',
      );
    });
  });
});
