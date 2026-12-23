import { Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, RouterOutlet, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { TabBar, TabItem } from '../../../shared/ui/tab-bar/tab-bar';
import { TOUR_CONFIG, DEFAULT_TOUR_CONFIG } from '../../../shared/ui/tour/tour-step';
import { TourService } from '../../../shared/ui/tour/tour.service';
import { SessionRepository } from '../data/sessions/session-repository';
import { setupSessions } from '../data/sessions/session-data-test-kit';
import { TrainingSync } from '../data/sync/training-sync';
import { catalog, eventually, item, saveRoutine } from '../shell/screen-test-kit';
import { TrainingPage } from '../shell/training.page';
import { TodayPage } from '../today/today.page';
import { WorkoutDay } from '../today/workout-day';
import { TRAINING_ROUTES } from '../training.routes';
import { TRAINING_TOUR } from './training-tour';

/** What the app puts around the module: its screens and the tab bar of its routes. */
@Component({
  imports: [RouterOutlet, TabBar],
  template: `<router-outlet /><app-tab-bar [tabs]="tabs" />`,
})
class Shell {
  protected readonly tabs = inject(ActivatedRoute).snapshot.data['tabs'] as readonly TabItem[];
}

// The clock of the test kit stops on a Thursday.
const THURSDAY = 4;
const FRIDAY = 5;

describe('Training tour', () => {
  beforeEach(() => {
    localStorage.clear();
    // jsdom has no layout: what is in the document counts as drawn.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 9, 9));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  async function setup(config = DEFAULT_TOUR_CONFIG) {
    TestBed.configureTestingModule({
      providers: [
        { provide: TOUR_CONFIG, useValue: { ...config, autoOpen: false } },
        provideRouter([
          {
            path: 'treino',
            component: Shell,
            data: TRAINING_ROUTES[0].data,
            children: [
              {
                path: '',
                component: TrainingPage,
                children: [
                  { path: '', component: TodayPage },
                  { path: 'sessao', component: WorkoutDay },
                ],
              },
            ],
          },
        ]),
      ],
    });
    const kit = setupSessions();
    await TestBed.inject(TrainingSync).start();
    await kit.trainingDb.exercises.bulkPut(catalog());
    return kit;
  }

  type Kit = Awaited<ReturnType<typeof setup>>;

  /** A weekly program with one routine on each of these days. */
  async function program(kit: Kit, ...weekdays: number[]) {
    for (const day of weekdays) {
      const routine = await saveRoutine(`Treino ${day}`, [item(`i${day}`, 'supino-reto', 0)]);
      await kit.trainingDb.routines.update(routine.id, { programId: 'p', weekdays: [day] });
    }
    await kit.trainingDb.program.put({
      id: 'active',
      programId: 'p',
      updatedAt: 1,
      clientUpdatedAt: 1,
    });
  }

  async function open(url = '/treino') {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    const root = harness.fixture.nativeElement as HTMLElement;
    return { root, fixture: harness.fixture };
  }

  const ready = (root: HTMLElement) => root.ownerDocument.querySelector(TRAINING_TOUR.ready);
  /** The steps whose control the screen really drew. */
  const steps = (root: HTMLElement) =>
    TRAINING_TOUR.steps
      .filter((step) => root.ownerDocument.querySelector(step.anchor!))
      .map((step) => step.id);

  it('has the steps of a week with a routine and the one of a week without any', () => {
    expect(TRAINING_TOUR.steps.map((step) => [step.id, step.title, step.text])).toEqual([
      ['week', 'Sua semana', 'Cada dia mostra o treino marcado. Toque em um dia para ver.'],
      ['today', 'O treino de hoje', 'Os exercícios do dia, na ordem.'],
      ['start', 'Começar', 'Toque para iniciar e marcar cada série.'],
      ['tabs', 'Exercícios e progresso', 'Veja como fazer cada exercício e como você evolui.'],
      ['empty', 'Monte sua rotina', 'Escolha os dias e os treinos. Leva um minuto.'],
    ]);
    expect(TRAINING_TOUR.steps.every((step) => step.anchor)).toBe(true);
    // Only the card of the day asks for no gesture.
    expect(TRAINING_TOUR.steps.filter((step) => !step.art).map((step) => step.id)).toEqual([
      'today',
    ]);
  });

  it('points at the week, the routine of the day, the start and the tabs', async () => {
    await program(await setup(), THURSDAY, FRIDAY);
    const { root, fixture } = await open();
    await eventually(fixture, () => {
      expect(ready(root)).not.toBeNull();
      expect(steps(root)).toEqual(['week', 'today', 'start', 'tabs']);
    });
  });

  it('leaves the week out while no day of it has a workout to show', async () => {
    await setup();
    await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
    const { root, fixture } = await open();
    await eventually(fixture, () => {
      expect(ready(root)).not.toBeNull();
      expect(steps(root)).toEqual(['today', 'start', 'tabs']);
    });
  });

  it('leaves the routine and the start out on a rest day', async () => {
    await program(await setup(), FRIDAY);
    const { root, fixture } = await open();
    await eventually(fixture, () => {
      expect(ready(root)).not.toBeNull();
      expect(steps(root)).toEqual(['week', 'tabs']);
    });
  });

  it('has only the step about building a routine while there is none', async () => {
    await setup();
    const { root, fixture } = await open();
    await eventually(fixture, () => {
      expect(ready(root)).not.toBeNull();
      expect(steps(root)).toEqual(['empty']);
    });
  });

  it('waits while the catalogue has not arrived, the start being off', async () => {
    const kit = await setup();
    await kit.trainingDb.exercises.clear();
    await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
    const { root, fixture } = await open();
    await eventually(fixture, () => expect(root.querySelector('.go[disabled]')).not.toBeNull());
    expect(ready(root)).toBeNull();
    expect(root.querySelector('[aria-label="Mais opções"]')).toBeNull();
  });

  it('stays away from an open workout, on the home and on its own screen', async () => {
    await setup();
    const routine = await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
    await TestBed.inject(SessionRepository).start(routine.id);
    const home = await open();
    await eventually(home.fixture, () =>
      expect(home.root.textContent).toContain('Treino em Andamento'),
    );
    expect(ready(home.root)).toBeNull();
    expect(home.root.querySelector('[aria-label="Mais opções"]')).toBeNull();
  });

  it('leaves the note about what is new in the workout as it was', async () => {
    await setup();
    const routine = await saveRoutine('Treino A', [item('a1', 'supino-reto', 0)]);
    await TestBed.inject(SessionRepository).start(routine.id);
    const { root, fixture } = await open('/treino/sessao');
    await eventually(fixture, () =>
      expect(root.querySelector('aside[aria-label="Novidades no treino"]')).not.toBeNull(),
    );
    expect(ready(root)).toBeNull();
    expect(steps(root)).toEqual([]);
  });

  describe('menu entry', () => {
    const more = (root: HTMLElement) =>
      root.querySelector<HTMLButtonElement>('app-page-top-bar [aria-label="Mais opções"]');
    const entry = (root: HTMLElement) =>
      [...root.querySelectorAll<HTMLButtonElement>('.menu-actions button')].find((button) =>
        button.textContent?.includes('Ver o Tour'),
      );

    async function openMenu() {
      await setup();
      const { root, fixture } = await open();
      await eventually(fixture, () => expect(more(root)).not.toBeNull());
      more(root)!.focus();
      more(root)!.click();
      await eventually(fixture, () => expect(entry(root)).toBeDefined());
      return { root, fixture };
    }

    it('opens the tour again: the sheet leaves and gives the focus back', async () => {
      const tours = await openMenu().then((menu) => ({
        ...menu,
        request: vi.spyOn(TestBed.inject(TourService), 'request'),
      }));
      entry(tours.root)!.click();
      await eventually(tours.fixture, () =>
        expect(tours.root.querySelector('app-training-sheet')).toBeNull(),
      );
      expect(tours.request).toHaveBeenCalledExactlyOnceWith(TRAINING_TOUR);
      expect(document.activeElement).toBe(more(tours.root));
    });

    it.each([
      ['has a dot until the tour is seen to the end', true],
      ['has no dot after that', false],
    ])('%s', async (_, unfinished) => {
      vi.spyOn(TourService.prototype, 'unfinished').mockReturnValue(unfinished);
      const { root } = await openMenu();
      expect(entry(root)!.querySelector('.ui-dot') !== null).toBe(unfinished);
    });

    it('is not there with the tours turned off', async () => {
      await setup({ ...DEFAULT_TOUR_CONFIG, enabled: false });
      const { root, fixture } = await open();
      await eventually(fixture, () => expect(ready(root)).not.toBeNull());
      expect(more(root)).toBeNull();
    });
  });
});
