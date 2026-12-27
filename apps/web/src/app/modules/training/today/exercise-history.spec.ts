import { TestBed } from '@angular/core/testing';
import { setupSessions } from '../data/sessions/session-data-test-kit';
import type { LocalSession, LocalSet } from '../data/sessions/session';
import { SessionRepository } from '../data/sessions/session-repository';
import { ExerciseHistory } from './exercise-history';

const session = (id: string, startedAt: number, deletedAt: number | null = null): LocalSession => ({
  id,
  routineId: null,
  startedAt,
  finishedAt: startedAt + 50,
  note: '',
  feeling: null,
  deviceId: 'd',
  updatedAt: startedAt,
  clientUpdatedAt: startedAt,
  deletedAt,
});

const set = (
  sessionId: string,
  exerciseId: string,
  completedAt: number,
  overrides: Partial<LocalSet> = {},
): LocalSet => ({
  id: `${sessionId}-${exerciseId}-${completedAt}`,
  sessionId,
  exerciseId,
  position: completedAt,
  setType: 'work',
  weightKg: 40,
  reps: 10,
  durationS: null,
  rir: null,
  rpe: null,
  note: '',
  completedAt,
  updatedAt: completedAt,
  clientUpdatedAt: completedAt,
  deletedAt: null,
  ...overrides,
});

describe('ExerciseHistory', () => {
  /** Workouts at 100, 200, 300 and 400, one bench set in each; the first also has a squat. */
  async function setup() {
    TestBed.configureTestingModule({ providers: [ExerciseHistory] });
    const { trainingDb: db } = setupSessions();
    await db.sessions.bulkPut([
      session('s1', 100),
      session('s2', 200),
      session('s3', 300),
      session('s4', 400),
    ]);
    await db.sets.bulkPut([
      set('s1', 'bench', 110),
      set('s1', 'squat', 120),
      set('s2', 'bench', 210),
      set('s3', 'bench', 310),
      set('s4', 'bench', 410),
    ]);
    const history = TestBed.inject(ExerciseHistory);
    /** The instants of the sets found for one exercise. */
    const times = async (exerciseId: string, sessionId: string) =>
      (await history.before([exerciseId], sessionId))
        .get(exerciseId)
        ?.map(({ completedAt }) => completedAt);
    return { db, history, times };
  }

  it('gives each exercise its own earlier sets, and an empty list to one never done', async () => {
    const { history } = await setup();

    const found = await history.before(['bench', 'squat', 'row', 'bench'], 's2');

    const base = { sessionId: 's1', setType: 'work', weightKg: 40, reps: 10 };
    expect([...found]).toEqual([
      ['bench', [{ ...base, completedAt: 110 }]],
      ['squat', [{ ...base, completedAt: 120 }]],
      ['row', []],
    ]);
  });

  it('answers for each workout with what came before that one', async () => {
    const { times } = await setup();
    expect(await times('bench', 's3')).toEqual([110, 210]);
    expect(await times('bench', 's1')).toEqual([]);
    expect(await times('bench', 's4')).toEqual([110, 210, 310]);
  });

  it('leaves out a set done after the workout began, even from a workout that began earlier', async () => {
    const { db, times } = await setup();
    await db.sets.bulkPut([set('s1', 'bench', 299), set('s1', 'bench', 300)]);
    expect(await times('bench', 's3')).toEqual([110, 299, 210]);
  });

  it('leaves out deleted workouts and deleted sets', async () => {
    const { db, times } = await setup();
    await db.sessions.put(session('s1', 100, 500));
    await db.sets.put(set('s2', 'bench', 220, { deletedAt: 500 }));
    expect(await times('bench', 's3')).toEqual([210]);
  });

  it('uses the whole history when the workout is not on the device', async () => {
    const { times } = await setup();
    expect(await times('bench', 'unknown')).toEqual([110, 210, 310, 410]);
  });

  it('keeps its answer until it is cleared, and still reads an exercise asked for later', async () => {
    const { db, history, times } = await setup();
    expect(await times('bench', 's2')).toEqual([110]);
    await db.sets.bulkPut([set('s1', 'bench', 130), set('s1', 'squat', 140)]);

    expect(await times('bench', 's2')).toEqual([110]);
    expect(await times('squat', 's2')).toEqual([120, 140]);

    history.clear();
    expect(await times('bench', 's2')).toEqual([110, 130]);
  });

  it('passes on a failed read and does not keep it as an empty history', async () => {
    const { times } = await setup();
    vi.spyOn(TestBed.inject(SessionRepository), 'setsOfSession').mockRejectedValueOnce(
      new Error('read failed'),
    );

    await expect(times('bench', 's2')).rejects.toThrow('read failed');
    expect(await times('bench', 's2')).toEqual([110]);
  });
});
