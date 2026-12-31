import type { CatalogRepository } from '../data/catalog/catalog-repository';
import type { LocalExercise } from '../data/catalog/exercise';
import type { RoutineRepository } from '../data/routines/routine-repository';
import type { LocalSession, LocalSet } from '../data/sessions/session';
import type { SessionRepository } from '../data/sessions/session-repository';
import type { ProgressSet } from '../domain/progress/series';
import type { ExerciseHistory } from './exercise-history';
import { type SummarySources, exercisesById, readSummary } from './live-summary';

const session = (overrides: Partial<LocalSession> = {}): LocalSession => ({
  id: 's1',
  routineId: 'r1',
  startedAt: 1_000,
  finishedAt: 61_000,
  note: '',
  feeling: null,
  deviceId: 'd',
  updatedAt: 61_000,
  clientUpdatedAt: 61_000,
  deletedAt: null,
  ...overrides,
});

const set = (id: string, exerciseId: string, position: number): LocalSet => ({
  id,
  sessionId: 's1',
  exerciseId,
  position,
  setType: 'work',
  weightKg: 42.5,
  reps: 8,
  durationS: null,
  rir: null,
  rpe: null,
  note: '',
  completedAt: 2_000 + position,
  updatedAt: 2_000,
  clientUpdatedAt: 2_000,
  deletedAt: null,
});

const bench = { id: 'bench', name: 'Bench press', recordType: 'weight_reps' } as LocalExercise;

const earlierBench: ProgressSet = {
  sessionId: 's0',
  setType: 'work',
  weightKg: 40,
  reps: 10,
  completedAt: 500,
};

/** A catalog holding only the given exercises. */
function catalogWith(...exercises: LocalExercise[]) {
  const get = vi.fn(async (id: string) => exercises.find((exercise) => exercise.id === id));
  return { get, catalog: { get } as unknown as CatalogRepository };
}

function setup(stored: LocalSession | undefined, sets: readonly LocalSet[] = []) {
  const get = vi.fn(async () => stored);
  const setsOfSession = vi.fn(async () => sets);
  const readRaw = vi.fn(async (): Promise<{ name: string } | undefined> => ({ name: 'Push day' }));
  const before = vi.fn(async () => new Map([['bench', [earlierBench]]]));
  const { get: exercise, catalog } = catalogWith(bench);
  const sources: SummarySources = {
    sessions: { get, setsOfSession } as unknown as SessionRepository,
    routines: { readRaw } as unknown as RoutineRepository,
    catalog,
    history: { before } as unknown as ExerciseHistory,
  };
  return { sources, get, setsOfSession, readRaw, before, exercise };
}

describe('readSummary', () => {
  it.each([
    ['does not exist', undefined],
    ['is still open', session({ finishedAt: null })],
  ])('returns null and reads nothing else when the workout %s', async (_, stored) => {
    const { sources, get, setsOfSession, readRaw, before, exercise } = setup(stored);

    expect(await readSummary(sources, 's1')).toBeNull();

    expect(get).toHaveBeenCalledWith('s1');
    for (const read of [setsOfSession, readRaw, before, exercise]) {
      expect(read).not.toHaveBeenCalled();
    }
  });

  it('puts together the summary of a finished routine workout', async () => {
    const finished = session();
    const sets = [set('a', 'bench', 0), set('b', 'bench', 1)];
    const { sources, setsOfSession, readRaw, before } = setup(finished, sets);

    const data = await readSummary(sources, 's1');

    expect(setsOfSession).toHaveBeenCalledWith('s1');
    expect(readRaw).toHaveBeenCalledWith('r1');
    expect(before).toHaveBeenCalledWith(['bench'], 's1');
    expect(data).toEqual({
      session: finished,
      routineName: 'Push day',
      summary: {
        workingSets: 2,
        warmupSets: 0,
        volumeKg: 680,
        durationMs: 60_000,
        exercises: [{ exerciseId: 'bench', workingSets: 2, volumeKg: 680 }],
      },
      records: [
        { exerciseName: 'Bench press', kind: 'maxWeight', previousKg: 40, valueKg: 42.5, reps: 8 },
        {
          exerciseName: 'Bench press',
          kind: 'oneRepMax',
          previousKg: expect.closeTo(53.33, 1),
          valueKg: expect.closeTo(53.83, 1),
          reps: 8,
        },
      ],
      sets,
      exercises: new Map([['bench', bench]]),
    });
  });

  it('has no routine name in a free workout and does not look for a routine', async () => {
    const { sources, readRaw } = setup(session({ routineId: null }));

    const data = await readSummary(sources, 's1');

    expect(data?.routineName).toBeNull();
    expect(readRaw).not.toHaveBeenCalled();
  });

  it('has no routine name when the routine is not on the device', async () => {
    const { sources, readRaw } = setup(session());
    readRaw.mockResolvedValueOnce(undefined);

    const data = await readSummary(sources, 's1');

    expect(data?.routineName).toBeNull();
  });
});

describe('exercisesById', () => {
  it('looks up each id once and leaves out the ones the catalog does not have', async () => {
    const squat = { id: 'squat', name: 'Squat' } as LocalExercise;
    const { get, catalog } = catalogWith(bench, squat);

    const found = await exercisesById(catalog, new Set(['bench', 'gone', 'squat']));

    expect([...found]).toEqual([
      ['bench', bench],
      ['squat', squat],
    ]);
    expect(get.mock.calls).toEqual([['bench'], ['gone'], ['squat']]);
  });

  it('asks the catalog nothing for no ids', async () => {
    const { get, catalog } = catalogWith(bench);

    expect((await exercisesById(catalog, new Set())).size).toBe(0);
    expect(get).not.toHaveBeenCalled();
  });
});
