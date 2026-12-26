import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { QUEUE_RUNTIME } from '../../../../core/offline-queue/queue-ports';
import { CatalogRepository } from '../../data/catalog/catalog-repository';
import type { LocalExercise } from '../../data/catalog/exercise';
import { ProgressRepository } from '../../data/progress/progress-repository';
import { TrainingSync } from '../../data/sync/training-sync';
import { BodyMapData } from './body-map-data';

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

interface Volume {
  readonly volume: { readonly byMuscle: Record<string, number> };
}

function exercise(id: string, primaryMuscles: string[]): LocalExercise {
  return { id, primaryMuscles } as unknown as LocalExercise;
}

function volume(byMuscle: Record<string, number>): Volume {
  return { volume: { byMuscle } };
}

describe('BodyMapData', () => {
  const now = new Date('2026-03-11T12:00:00Z');
  let catalogReads: Deferred<LocalExercise[]>[];
  let volumeReads: Deferred<Volume>[];
  let weekVolumeDates: unknown[];
  const revision = signal(0);
  const lastPullAt = signal<number | null>(null);

  function create(): BodyMapData {
    TestBed.configureTestingModule({
      providers: [
        BodyMapData,
        {
          provide: CatalogRepository,
          useValue: {
            revision,
            search: () => {
              const read = deferred<LocalExercise[]>();
              catalogReads.push(read);
              return read.promise;
            },
          },
        },
        {
          provide: ProgressRepository,
          useValue: {
            weekVolume: (date: unknown) => {
              weekVolumeDates.push(date);
              const read = deferred<Volume>();
              volumeReads.push(read);
              return read.promise;
            },
          },
        },
        { provide: TrainingSync, useValue: { lastPullAt } },
        { provide: QUEUE_RUNTIME, useValue: { now: () => now } },
      ],
    });
    const data = TestBed.inject(BodyMapData);
    TestBed.tick();
    return data;
  }

  /** Lets the continuations of the resolved reads run. */
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

  beforeEach(() => {
    catalogReads = [];
    volumeReads = [];
    weekVolumeDates = [];
    revision.set(0);
    lastPullAt.set(null);
  });

  it('is empty and not ready before the first catalog read ends', () => {
    const data = create();

    expect(data.ready()).toBe(false);
    expect(data.total()).toBe(0);
    expect(data.exercises('chest')).toEqual([]);
    expect(data.exerciseCount('chest')).toBe(0);
    expect(data.weekSets('chest')).toBe(0);
  });

  it('groups exercises under each primary muscle, keeping the catalog order', async () => {
    const data = create();
    const bench = exercise('bench', ['chest', 'triceps']);
    const dip = exercise('dip', ['triceps']);
    const fly = exercise('fly', ['chest']);

    catalogReads[0].resolve([bench, dip, fly]);
    await settle();

    expect(data.ready()).toBe(true);
    expect(data.total()).toBe(3);
    expect(data.exercises('chest')).toEqual([bench, fly]);
    expect(data.exercises('triceps')).toEqual([bench, dip]);
    expect(data.exerciseCount('triceps')).toBe(2);
    expect(data.exercises('unknown')).toEqual([]);
  });

  it('counts an exercise once when it repeats a primary muscle', async () => {
    const data = create();

    catalogReads[0].resolve([exercise('curl', ['biceps', 'biceps'])]);
    await settle();

    expect(data.exerciseCount('biceps')).toBe(1);
  });

  it('counts an exercise without primary muscles only in the total', async () => {
    const data = create();

    catalogReads[0].resolve([exercise('walk', [])]);
    await settle();

    expect(data.total()).toBe(1);
    expect(data.exerciseCount('chest')).toBe(0);
  });

  it('is ready with a total of zero when the catalog is empty', async () => {
    const data = create();

    catalogReads[0].resolve([]);
    await settle();

    expect(data.ready()).toBe(true);
    expect(data.total()).toBe(0);
  });

  it('reads the sets of the current week, with zero for a muscle without sets', async () => {
    const data = create();

    volumeReads[0].resolve(volume({ chest: 7 }));
    await settle();

    expect(weekVolumeDates).toEqual([now]);
    expect(data.weekSets('chest')).toBe(7);
    expect(data.weekSets('back')).toBe(0);
  });

  it('reads catalog and volume again when the catalog changes', async () => {
    const data = create();
    catalogReads[0].resolve([exercise('bench', ['chest'])]);
    volumeReads[0].resolve(volume({ chest: 3 }));
    await settle();

    revision.set(1);
    TestBed.tick();
    catalogReads[1].resolve([exercise('bench', ['triceps'])]);
    volumeReads[1].resolve(volume({ triceps: 3 }));
    await settle();

    expect(data.exerciseCount('chest')).toBe(0);
    expect(data.exerciseCount('triceps')).toBe(1);
    expect(data.weekSets('chest')).toBe(0);
    expect(data.weekSets('triceps')).toBe(3);
  });

  it('reads only the volume again after a pull from the server', () => {
    create();

    lastPullAt.set(1);
    TestBed.tick();

    expect(volumeReads).toHaveLength(2);
    expect(catalogReads).toHaveLength(1);
  });

  it('ignores a catalog read that ends after a newer one', async () => {
    const data = create();
    revision.set(1);
    TestBed.tick();

    catalogReads[1].resolve([exercise('new', ['chest'])]);
    await settle();
    catalogReads[0].resolve([exercise('old-1', ['back']), exercise('old-2', ['back'])]);
    await settle();

    expect(data.total()).toBe(1);
    expect(data.exerciseCount('chest')).toBe(1);
    expect(data.exerciseCount('back')).toBe(0);
  });

  it('ignores a volume read that ends after a newer one', async () => {
    const data = create();
    lastPullAt.set(1);
    TestBed.tick();

    volumeReads[1].resolve(volume({ chest: 9 }));
    await settle();
    volumeReads[0].resolve(volume({ chest: 2 }));
    await settle();

    expect(data.weekSets('chest')).toBe(9);
  });

  it('keeps the last known volume when a later read fails', async () => {
    const data = create();
    volumeReads[0].resolve(volume({ chest: 4 }));
    await settle();

    lastPullAt.set(1);
    TestBed.tick();
    volumeReads[1].reject(new Error('database closed'));
    await settle();

    expect(data.weekSets('chest')).toBe(4);
  });

  it('still shows the exercises when the volume cannot be read', async () => {
    const data = create();

    volumeReads[0].reject(new Error('database closed'));
    catalogReads[0].resolve([exercise('bench', ['chest'])]);
    await settle();

    expect(data.ready()).toBe(true);
    expect(data.exerciseCount('chest')).toBe(1);
    expect(data.weekSets('chest')).toBe(0);
  });
});
