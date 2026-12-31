import { Component, output, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap, type ParamMap, Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { CatalogRepository } from '../data/catalog/catalog-repository';
import type { LocalExercise } from '../data/catalog/exercise';
import { localExercise } from '../data/sync/training-test-kit';
import { BackNavigation, TRAINING_LOGICAL_PARENTS } from '../shell/back-navigation';
import { ExerciseHistory } from './exercise-history';
import { LiveSession } from './live-session';
import { LiveStore } from './live-store';
import { TodayStore } from './today-store';
import { WorkoutExercise } from './workout-exercise';

@Component({ selector: 'app-live-session', template: '' })
class SessionStub {
  readonly exerciseCompleted = output<void>();
  readonly finished = output<string>();
  readonly discarded = output<void>();
}

const bench = localExercise('bench', { name: 'Bench press' });

describe('WorkoutExercise', () => {
  const live = {
    ready: signal(true),
    choose: vi.fn<(key: string) => Promise<void>>(async () => undefined),
    addExercise: vi.fn<(exercise: LocalExercise) => Promise<void>>(async () => undefined),
  };
  const catalog = {
    get: vi.fn<(id: string) => Promise<LocalExercise | undefined>>(async () => bench),
  };
  const back = { back: vi.fn() };
  let params: BehaviorSubject<ParamMap>;
  let fixture: ComponentFixture<WorkoutExercise>;
  let navigateByUrl: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    live.ready.set(true);
    params = new BehaviorSubject(convertToParamMap({}));
    TestBed.configureTestingModule({
      providers: [
        { provide: ActivatedRoute, useValue: { queryParamMap: params } },
        { provide: Router, useValue: { navigateByUrl: vi.fn(async () => true) } },
        { provide: CatalogRepository, useValue: catalog },
        { provide: BackNavigation, useValue: back },
      ],
    });
    TestBed.overrideComponent(WorkoutExercise, {
      remove: { imports: [LiveSession] },
      add: { imports: [SessionStub] },
    });
    TestBed.overrideComponent(WorkoutExercise, {
      set: {
        providers: [
          { provide: LiveStore, useValue: live },
          { provide: TodayStore, useValue: {} },
          { provide: ExerciseHistory, useValue: {} },
        ],
      },
    });
    navigateByUrl = TestBed.inject(Router).navigateByUrl as ReturnType<typeof vi.fn>;
  });

  async function settle() {
    fixture.detectChanges();
    // Lets the catalog lookup and the store call that follows it finish.
    await new Promise((resolve) => setTimeout(resolve));
  }

  async function open(exercise?: string) {
    if (exercise !== undefined) params.next(convertToParamMap({ exercicio: exercise }));
    fixture = TestBed.createComponent(WorkoutExercise);
    await settle();
  }

  async function goTo(exercise: string) {
    params.next(convertToParamMap({ exercicio: exercise }));
    await settle();
  }

  const session = () =>
    fixture.debugElement.query(By.directive(SessionStub)).componentInstance as SessionStub;

  it('selects nothing without an exercise in the address', async () => {
    await open();

    expect(live.choose).not.toHaveBeenCalled();
    expect(live.addExercise).not.toHaveBeenCalled();
    expect(catalog.get).not.toHaveBeenCalled();
  });

  it('waits for the live store to be ready before selecting', async () => {
    live.ready.set(false);
    await open('item-a');

    expect(live.choose).not.toHaveBeenCalled();

    live.ready.set(true);
    await settle();

    expect(live.choose).toHaveBeenCalledExactlyOnceWith('item-a');
  });

  it('selects once while the key stays the same, and again for a new key', async () => {
    await open('item-a');
    await goTo('item-a');
    live.ready.set(false);
    await settle();
    live.ready.set(true);
    await settle();

    expect(live.choose).toHaveBeenCalledExactlyOnceWith('item-a');

    await goTo('item-b');

    expect(live.choose).toHaveBeenCalledTimes(2);
    expect(live.choose).toHaveBeenLastCalledWith('item-b');
  });

  it('adds the catalog exercise of an extra key, only once per key', async () => {
    await open('extra:bench');
    await goTo('extra:bench');

    expect(catalog.get).toHaveBeenCalledExactlyOnceWith('bench');
    expect(live.addExercise).toHaveBeenCalledExactlyOnceWith(bench);
    expect(live.choose).not.toHaveBeenCalled();
  });

  it('does nothing for an extra key missing from the catalog', async () => {
    catalog.get.mockResolvedValueOnce(undefined);
    await open('extra:gone');

    expect(catalog.get).toHaveBeenCalledExactlyOnceWith('gone');
    expect(live.addExercise).not.toHaveBeenCalled();
    expect(live.choose).not.toHaveBeenCalled();
  });

  it('goes back to the workout when the exercise is completed', async () => {
    await open();

    session().exerciseCompleted.emit();

    expect(back.back).toHaveBeenCalledExactlyOnceWith(TRAINING_LOGICAL_PARENTS.workoutExercise);
    expect(navigateByUrl).not.toHaveBeenCalled();
  });

  it('replaces the record with the summary of the finished session', async () => {
    await open();

    session().finished.emit('session 1&2');

    expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith('/treino?resumo=session%201%262', {
      replaceUrl: true,
      state: { fromWorkout: true },
    });
  });

  it('returns to today when the session is discarded', async () => {
    await open();

    session().discarded.emit();

    expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith('/treino');
  });
});
