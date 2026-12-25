import { Component, input, output, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter, Router } from '@angular/router';
import { QUEUE_RUNTIME } from '../../../core/offline-queue/queue-ports';
import { QuickTour } from '../../../shared/ui/quick-tour';
import type { LocalExercise } from '../data/catalog/exercise';
import { WakeLockService } from '../data/session-live/wake-lock.service';
import { localExercise } from '../data/sync/training-test-kit';
import {
  EXERCISE_ILLUSTRATIONS,
  illustrationFor,
  illustrationUrl,
} from '../illustrations/illustration-map';
import { TrainingHeaderActions } from '../shell/training-header-actions';
import { ExerciseChooserSheet } from './exercise-chooser-sheet';
import { ExerciseHistory } from './exercise-history';
import type { LiveEntry, LiveFocus, LivePlan } from './live-plan';
import { LiveStore } from './live-store';
import { PlanSheet } from './plan-sheet';
import { type MenuAction, SessionMenuSheet } from './session-menu-sheet';
import { TodayStore } from './today-store';
import { WorkoutDay } from './workout-day';

@Component({ selector: 'app-session-menu-sheet', template: '' })
class MenuStub {
  readonly screenSupported = input<boolean>();
  readonly screenOn = input<boolean>();
  readonly screenRefused = input<boolean>();
  readonly action = output<MenuAction>();
  readonly screen = output<boolean>();
  readonly closed = output<void>();
}

@Component({ selector: 'app-exercise-chooser-sheet', template: '' })
class ChooserStub {
  readonly heading = input<string>();
  readonly picked = output<LocalExercise>();
  readonly closed = output<void>();
}

@Component({ selector: 'app-plan-sheet', template: '' })
class PlanStub {
  readonly entries = input<readonly LiveEntry[]>();
  readonly names = input<ReadonlyMap<string, string>>();
  readonly focusKey = input<string | null>();
  readonly chosen = output<string>();
  readonly add = output<void>();
  readonly closed = output<void>();
}

@Component({ selector: 'app-quick-tour', template: '' })
class TourStub {
  readonly tourId = input<string>();
  readonly heading = input<string>();
  readonly steps = input<readonly string[]>();
}

const illustrated = Object.keys(EXERCISE_ILLUSTRATIONS)[0];
const bench = localExercise('bench', {
  name: 'Supino',
  slug: illustrated,
  primaryMuscles: ['chest'],
});
const squat = localExercise('squat', {
  name: 'Agachamento',
  slug: 'no-drawing',
  primaryMuscles: ['quadriceps'],
});

const entry = (key: string, overrides: Partial<LiveEntry> = {}): LiveEntry => ({
  key,
  itemId: key,
  exerciseId: 'bench',
  planExerciseId: 'bench',
  doneSets: 0,
  targetSets: 3,
  skipped: false,
  extra: false,
  swapped: false,
  ...overrides,
});

const planOf = (...entries: LiveEntry[]): LivePlan => ({ entries, focus: null, planDone: false });

function createStubs() {
  const live = {
    ready: signal(true),
    session: signal<{ startedAt: number; finishedAt: number | null } | undefined>({
      startedAt: 0,
      finishedAt: null,
    }),
    workoutName: signal('Treino A'),
    plan: signal<LivePlan>(planOf(entry('a'))),
    focus: signal<Pick<LiveFocus, 'key'> | null>({ key: 'a' }),
    routine: signal<{ items: { id: string; restSeconds: number }[] } | undefined>(undefined),
    exercises: signal(
      new Map([
        ['bench', bench],
        ['squat', squat],
      ]),
    ),
    sets: signal([]),
    limitMinutes: signal<number | null>(null),
    workingSets: signal(0),
    setLimitMinutes: vi.fn(async (): Promise<boolean> => true),
    finish: vi.fn(async (): Promise<string | null> => 'session 1'),
    discard: vi.fn(async () => true),
  };
  const wake = {
    supported: signal(true),
    active: signal(false),
    request: vi.fn(async () => true),
    release: vi.fn(async () => undefined),
  };
  const today = { awaitingSets: signal(0) };
  let now = 0;
  let tick: () => void = () => undefined;
  const runtime = {
    now: () => now,
    setInterval: vi.fn((callback: () => void) => {
      tick = callback;
      return 'timer';
    }),
    clearInterval: vi.fn(),
  };
  const advance = (ms: number) => {
    now += ms;
    tick();
  };
  return { live, wake, today, runtime, advance };
}

describe('WorkoutDay', () => {
  let stubs: ReturnType<typeof createStubs>;
  let fixture: ComponentFixture<WorkoutDay>;
  let el: HTMLElement;
  let navigate: ReturnType<typeof vi.fn>;
  let navigateByUrl: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    stubs = createStubs();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: WakeLockService, useValue: stubs.wake },
        { provide: QUEUE_RUNTIME, useValue: stubs.runtime },
      ],
    });
    TestBed.overrideComponent(WorkoutDay, {
      remove: { imports: [SessionMenuSheet, ExerciseChooserSheet, PlanSheet, QuickTour] },
      add: { imports: [MenuStub, ChooserStub, PlanStub, TourStub] },
    });
    TestBed.overrideComponent(WorkoutDay, {
      set: {
        providers: [
          { provide: LiveStore, useValue: stubs.live },
          { provide: TodayStore, useValue: stubs.today },
          { provide: ExerciseHistory, useValue: {} },
        ],
      },
    });
    const router = TestBed.inject(Router);
    navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true) as ReturnType<typeof vi.fn>;
    navigateByUrl = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true) as ReturnType<
      typeof vi.fn
    >;
  });

  async function settle() {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function open() {
    fixture = TestBed.createComponent(WorkoutDay);
    el = fixture.nativeElement as HTMLElement;
    await settle();
  }

  const text = (selector: string) =>
    el.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim();
  const cards = () => Array.from(el.querySelectorAll<HTMLButtonElement>('.exercise'));
  const finishButton = () => el.querySelector<HTMLButtonElement>('.dock .go')!;
  const stub = <T>(type: new () => T): T | null =>
    (fixture.debugElement.query(By.directive(type))?.componentInstance as T) ?? null;

  async function openMenu() {
    TestBed.inject(TrainingHeaderActions).actions()[0].run();
    await settle();
    return stub(MenuStub)!;
  }

  describe('states', () => {
    it('shows only the skeleton until the store is ready', async () => {
      stubs.live.ready.set(false);
      await open();
      expect(el.querySelector('app-workout-day-skeleton')).not.toBeNull();
      expect(el.querySelector('.routine-name')).toBeNull();
      expect(el.querySelector('.dock')).toBeNull();
    });

    it('says the workout was not found, with a way back, when there is no session', async () => {
      stubs.live.session.set(undefined);
      await open();
      expect(text('#empty-title')).toBe('Treino Não Encontrado');
      expect(el.querySelector('.empty a')?.getAttribute('href')).toBe('/treino');
      expect(el.querySelector('.dock')).toBeNull();
    });

    it('shows the sets waiting to be sent only while there are some', async () => {
      await open();
      expect(el.querySelector('.sending')).toBeNull();
      stubs.today.awaitingSets.set(2);
      await settle();
      expect(text('.sending')).toBe('2 séries aguardando envio');
    });
  });

  describe('exercise cards', () => {
    const meta = () => cards().map((card) => card.querySelector('.meta')?.textContent?.trim());

    it('labels progress, extra series, finished and skipped entries', async () => {
      stubs.live.plan.set(
        planOf(
          entry('a', { doneSets: 1 }),
          entry('b', { doneSets: 3 }),
          entry('c', { doneSets: 1, finished: true }),
          entry('d', { doneSets: 3, skipped: true }),
          entry('e', { doneSets: 1, targetSets: null }),
          entry('f', { doneSets: 2, targetSets: null }),
          entry('g', { doneSets: 0, targetSets: null }),
        ),
      );
      await open();
      expect(meta()).toEqual([
        '1 de 3 séries',
        'Fazer série extra',
        'Finalizado',
        'Pulado',
        '1 série',
        '2 séries',
        '0 séries',
      ]);
      expect(cards().map((card) => card.classList.contains('done'))).toEqual([
        false,
        true,
        true,
        true,
        false,
        false,
        false,
      ]);
      expect(cards()[3].classList).toContain('skipped');
    });

    it('marks the focused entry as next, in place of its check mark', async () => {
      stubs.live.plan.set(planOf(entry('a', { doneSets: 3 }), entry('b', { doneSets: 3 })));
      await open();
      const [next, done] = cards();
      expect(next.getAttribute('aria-current')).toBe('step');
      expect(next.querySelector('.ui-chip')?.textContent?.trim()).toBe('Próximo');
      expect(next.querySelector('.check')).toBeNull();
      expect(done.getAttribute('aria-current')).toBeNull();
      expect(done.querySelector('.check')).not.toBeNull();
    });

    it('suggests nothing when the plan has no focus', async () => {
      stubs.live.focus.set(null);
      await open();
      expect(el.querySelector('.suggested')).toBeNull();
    });

    it('draws the illustration when there is one, and names a removed exercise', async () => {
      stubs.live.plan.set(
        planOf(entry('a'), entry('b', { exerciseId: 'squat' }), entry('c', { exerciseId: 'gone' })),
      );
      await open();
      const [drawn, plain, gone] = cards();
      expect(drawn.querySelector('img')?.getAttribute('src')).toBe(
        illustrationUrl(illustrationFor(illustrated)!.frames[0]),
      );
      expect(plain.querySelector('img')).toBeNull();
      expect(gone.querySelector('img')).toBeNull();
      expect(gone.querySelector('.name')?.textContent).toBe('Exercício removido');
    });

    it('opens the tapped exercise', async () => {
      await open();
      cards()[0].click();
      expect(navigate).toHaveBeenCalledWith(['/treino/sessao/exercicio'], {
        queryParams: { exercicio: 'a' },
      });
    });

    it('offers to choose an exercise when the plan is empty, and opens it as an extra', async () => {
      stubs.live.plan.set(planOf());
      await open();
      expect(el.querySelector('.cards')).toBeNull();
      el.querySelector<HTMLButtonElement>('button.block:not(.go)')!.click();
      await settle();

      stub(ChooserStub)!.picked.emit(squat);
      await settle();
      expect(navigate).toHaveBeenCalledWith(['/treino/sessao/exercicio'], {
        queryParams: { exercicio: 'extra:squat' },
      });
      expect(stub(ChooserStub)).toBeNull();
    });
  });

  describe('time limit', () => {
    const remaining = () => text('.session-limit summary .meta');
    const minutesField = () => el.querySelector<HTMLInputElement>('#workout-limit')!;

    async function submit(value: string) {
      minutesField().value = value;
      el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await settle();
    }

    it('has no countdown and no remove button without a limit', async () => {
      await open();
      expect(remaining()).toBeUndefined();
      expect(minutesField().value).toBe('');
      expect(el.querySelectorAll('form button')).toHaveLength(1);
    });

    it('counts down in whole minutes, rounded up, and stops at the end', async () => {
      stubs.live.limitMinutes.set(2);
      await open();
      expect(remaining()).toBe('2 min restantes');

      stubs.advance(59_000);
      await settle();
      expect(remaining()).toBe('2 min restantes');

      stubs.advance(1_000);
      await settle();
      expect(remaining()).toBe('1 min restantes');

      stubs.advance(600_000);
      await settle();
      expect(remaining()).toBe('Tempo atingido');
    });

    it('suggests the exercise that fits the time left instead of the focused one', async () => {
      stubs.live.plan.set(planOf(entry('a'), entry('b', { exerciseId: 'squat' })));
      stubs.live.focus.set({ key: 'a' });
      stubs.live.routine.set({
        items: [
          { id: 'a', restSeconds: 300 },
          { id: 'b', restSeconds: 0 },
        ],
      });
      stubs.live.limitMinutes.set(2);
      await open();
      expect(cards().map((card) => card.classList.contains('suggested'))).toEqual([false, true]);

      stubs.advance(100_000);
      await settle();
      expect(el.querySelector('.suggested')).toBeNull();
    });

    it('saves the typed minutes as a number, and clears the limit with an empty value', async () => {
      await open();
      await submit('45');
      expect(stubs.live.setLimitMinutes).toHaveBeenLastCalledWith(45);

      await submit('');
      expect(stubs.live.setLimitMinutes).toHaveBeenLastCalledWith(null);

      stubs.live.limitMinutes.set(45);
      await settle();
      el.querySelector<HTMLButtonElement>('form button[type="button"]')!.click();
      await settle();
      expect(stubs.live.setLimitMinutes).toHaveBeenCalledTimes(3);
      expect(stubs.live.setLimitMinutes).toHaveBeenLastCalledWith(null);
    });

    it('ignores a second save while the first one is pending', async () => {
      let done: (saved: boolean) => void = () => undefined;
      stubs.live.setLimitMinutes.mockReturnValue(
        new Promise<boolean>((resolve) => {
          done = resolve;
        }),
      );
      await open();
      await submit('10');
      await submit('20');
      expect(stubs.live.setLimitMinutes).toHaveBeenCalledOnce();
      expect(el.querySelector<HTMLButtonElement>('form button')!.disabled).toBe(true);

      done(true);
      await settle();
      expect(el.querySelector<HTMLButtonElement>('form button')!.disabled).toBe(false);
    });

    it('says when the limit was not saved, until a save works', async () => {
      stubs.live.setLimitMinutes.mockResolvedValueOnce(false);
      await open();
      await submit('10');
      expect(text('form [role="status"]')).toBe('O limite não foi salvo.');

      await submit('10');
      expect(el.querySelector('form [role="status"]')).toBeNull();
    });
  });

  describe('finishing', () => {
    it('is blocked with no working set', async () => {
      await open();
      expect(finishButton().disabled).toBe(true);
    });

    it.each([
      ['an entry is still pending', [entry('a', { doneSets: 1 })], false],
      ['the plan is empty', [], false],
      [
        'every entry is done or skipped',
        [entry('a', { doneSets: 3 }), entry('b', { skipped: true })],
        true,
      ],
    ])('is the primary action only when all is done: %s', async (_, entries, primary) => {
      stubs.live.workingSets.set(1);
      stubs.live.plan.set(planOf(...entries));
      await open();
      expect(finishButton().disabled).toBe(false);
      expect(finishButton().classList.contains('primary')).toBe(primary);
      expect(finishButton().classList.contains('secondary')).toBe(!primary);
    });

    it('releases the screen and replaces the screen with the summary', async () => {
      stubs.live.workingSets.set(1);
      await open();
      finishButton().click();
      await settle();
      expect(stubs.wake.release).toHaveBeenCalledOnce();
      expect(navigateByUrl).toHaveBeenCalledWith('/treino?resumo=session%201', {
        replaceUrl: true,
        state: { fromWorkout: true },
      });
    });

    it('stays on the screen when the store refuses to finish', async () => {
      stubs.live.workingSets.set(1);
      stubs.live.finish.mockResolvedValue(null);
      await open();
      finishButton().click();
      await settle();
      expect(stubs.wake.release).not.toHaveBeenCalled();
      expect(navigateByUrl).not.toHaveBeenCalled();
    });
  });

  describe('menu', () => {
    it('opens the plan, and goes from it to an exercise or to the chooser', async () => {
      await open();
      (await openMenu()).action.emit('plan');
      await settle();
      expect(stub(MenuStub)).toBeNull();
      expect(stub(PlanStub)!.names()?.get('squat')).toBe('Agachamento');
      expect(stub(PlanStub)!.focusKey()).toBe('a');

      stub(PlanStub)!.chosen.emit('a');
      await settle();
      expect(stub(PlanStub)).toBeNull();
      expect(navigate).toHaveBeenCalledWith(['/treino/sessao/exercicio'], {
        queryParams: { exercicio: 'a' },
      });

      (await openMenu()).action.emit('plan');
      await settle();
      stub(PlanStub)!.add.emit();
      await settle();
      expect(stub(PlanStub)).toBeNull();
      expect(stub(ChooserStub)).not.toBeNull();
    });

    it('opens the exercise chooser and closes it', async () => {
      await open();
      (await openMenu()).action.emit('add');
      await settle();
      expect(stub(MenuStub)).toBeNull();

      stub(ChooserStub)!.closed.emit();
      await settle();
      expect(stub(ChooserStub)).toBeNull();
    });

    it('finishes the workout', async () => {
      await open();
      (await openMenu()).action.emit('finish');
      await settle();
      expect(stubs.live.finish).toHaveBeenCalledOnce();
      expect(stub(MenuStub)).toBeNull();
    });

    it('leaves for the home screen after discarding', async () => {
      await open();
      (await openMenu()).action.emit('discard');
      await settle();
      expect(stubs.wake.release).toHaveBeenCalledOnce();
      expect(navigateByUrl).toHaveBeenCalledWith('/treino');
      expect(stub(MenuStub)).toBeNull();
    });

    it('keeps the menu open when discarding fails', async () => {
      stubs.live.discard.mockResolvedValue(false);
      await open();
      (await openMenu()).action.emit('discard');
      await settle();
      expect(stub(MenuStub)).not.toBeNull();
      expect(stubs.wake.release).not.toHaveBeenCalled();
      expect(navigateByUrl).not.toHaveBeenCalled();
    });
  });

  describe('screen on', () => {
    it('keeps the switch accepted when the lock is granted', async () => {
      await open();
      const menu = await openMenu();
      menu.screen.emit(true);
      await settle();
      expect(stubs.wake.request).toHaveBeenCalledOnce();
      expect(stubs.wake.release).not.toHaveBeenCalled();
      expect(menu.screenRefused()).toBe(false);
    });

    it.each([true, false])(
      'releases a refused lock and reports it only when supported: %s',
      async (supported) => {
        stubs.wake.supported.set(supported);
        stubs.wake.request.mockResolvedValue(false);
        await open();
        const menu = await openMenu();
        menu.screen.emit(true);
        await settle();
        expect(stubs.wake.release).toHaveBeenCalledOnce();
        expect(menu.screenRefused()).toBe(supported);

        menu.screen.emit(false);
        await settle();
        expect(menu.screenRefused()).toBe(false);
        expect(stubs.wake.release).toHaveBeenCalledTimes(2);
      },
    );
  });

  it('removes the menu, stops the clock and releases the screen on destroy', async () => {
    await open();
    const header = TestBed.inject(TrainingHeaderActions);
    expect(header.actions().map((action) => action.id)).toEqual(['workout-menu']);

    fixture.destroy();
    expect(header.actions()).toEqual([]);
    expect(stubs.runtime.clearInterval).toHaveBeenCalledWith('timer');
    expect(stubs.wake.release).toHaveBeenCalledOnce();
  });
});
