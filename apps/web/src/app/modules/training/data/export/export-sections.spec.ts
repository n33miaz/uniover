import { TestBed } from '@angular/core/testing';
import { toLocalGoal } from '../goals/goal';
import { goalDto } from '../goals/goal-data-test-kit';
import { localSet, session } from '../progress/progress-data-test-kit';
import type { LocalRoutine } from '../routines/routine';
import { createTrainingTestDb, localExercise } from '../sync/training-test-kit';
import { TRAINING_DB } from '../training-db';
import { TRAINING_EXPORT_SECTIONS, iso, provideExportSections } from './export-sections';

function setup() {
  const db = createTrainingTestDb();
  TestBed.configureTestingModule({
    providers: [{ provide: TRAINING_DB, useValue: db }, provideExportSections()],
  });
  const sections = TestBed.inject(TRAINING_EXPORT_SECTIONS);
  const build = async (key: string) => {
    const section = sections.find((candidate) => candidate.key === key)!;
    return (await section.build()) as Record<string, unknown>[];
  };
  return { db, sections, build };
}

const routine = (id: string, overrides: Partial<LocalRoutine> = {}): LocalRoutine => ({
  id,
  name: id,
  position: 0,
  active: true,
  note: '',
  items: [],
  updatedAt: 1,
  clientUpdatedAt: 1,
  deletedAt: null,
  ...overrides,
});

describe('iso', () => {
  it('keeps null and treats the epoch as an instant, not as missing', () => {
    expect(iso(null)).toBeNull();
    expect(iso(0)).toBe('1970-01-01T00:00:00.000Z');
  });
});

describe('provideExportSections', () => {
  it('registers the five sections in order', () => {
    expect(setup().sections.map((section) => section.key)).toEqual([
      'exercises',
      'routines',
      'sessions',
      'sets',
      'goals',
    ]);
  });
});

describe('exercises section', () => {
  it('sorts by the normalized name, so case and accents do not move an exercise', async () => {
    const t = setup();
    await t.db.exercises.bulkPut([
      localExercise('c', { source: 'own', name: 'remada' }),
      localExercise('b', { source: 'own', name: 'Élevação' }),
      localExercise('a', { source: 'own', name: 'Zercher' }),
      localExercise('d', { source: 'own', name: 'agachamento' }),
    ]);

    expect((await t.build('exercises')).map((row) => row['id'])).toEqual(['d', 'b', 'c', 'a']);
  });

  it('exports only the listed fields, dated by the device clock', async () => {
    const t = setup();
    await t.db.exercises.put(
      localExercise('meu', {
        source: 'own',
        updatedAt: '2026-10-02T10:00:00Z',
        clientUpdatedAt: '2026-10-01T10:00:00Z',
      }),
    );

    const [row] = await t.build('exercises');

    expect(Object.keys(row)).toEqual([
      'id',
      'name',
      'primaryMuscles',
      'secondaryMuscles',
      'equipment',
      'recordType',
      'stepKg',
      'instructions',
      'updatedAt',
    ]);
    expect(row['updatedAt']).toBe('2026-10-01T10:00:00.000Z');
  });
});

describe('routines section', () => {
  it('sorts by position and breaks ties by name', async () => {
    const t = setup();
    await t.db.routines.bulkPut([
      routine('r1', { name: 'B', position: 1 }),
      routine('r2', { name: 'Z', position: 0 }),
      routine('r3', { name: 'A', position: 1 }),
    ]);

    expect((await t.build('routines')).map((row) => row['id'])).toEqual(['r2', 'r3', 'r1']);
  });

  it('fills the missing program and week days, and turns empty notes into null', async () => {
    const t = setup();
    const item = {
      id: 'i1',
      exerciseId: 'supino',
      position: 0,
      targetSets: 3,
      repMin: 8,
      repMax: 12,
      restSeconds: 0,
      supersetGroup: 0,
      note: '',
    };
    await t.db.routines.put(
      routine('r1', { items: [item, { ...item, id: 'i2', note: 'devagar' }] }),
    );

    const [row] = await t.build('routines');

    expect(row).toMatchObject({ programId: null, weekdays: [], note: null });
    expect(row['items']).toEqual([
      { ...item, note: null },
      { ...item, id: 'i2', note: 'devagar' },
    ]);
  });

  it('keeps a written routine note and an inactive routine', async () => {
    const t = setup();
    await t.db.routines.put(routine('r1', { note: 'deload', active: false }));

    expect((await t.build('routines'))[0]).toMatchObject({ note: 'deload', active: false });
  });
});

describe('sessions section', () => {
  it('sorts by start, whatever the order of the ids', async () => {
    const t = setup();
    await t.db.sessions.bulkPut([
      session('a', '2026-10-12'),
      session('b', '2026-10-10'),
      session('c', '2026-10-11'),
    ]);

    expect((await t.build('sessions')).map((row) => row['id'])).toEqual(['b', 'c', 'a']);
  });

  it('keeps an unfinished session with null fields and only the listed keys', async () => {
    const t = setup();
    const open = session('s1', '2026-10-10', { finishedAt: null });
    await t.db.sessions.put(open);

    expect(await t.build('sessions')).toEqual([
      {
        id: 's1',
        routineId: null,
        startedAt: new Date(open.startedAt).toISOString(),
        finishedAt: null,
        note: null,
        feeling: null,
        deviceId: 'este-aparelho',
      },
    ]);
  });
});

describe('sets section', () => {
  it('sorts by completion and breaks ties by position', async () => {
    const t = setup();
    await t.db.sets.bulkPut([
      localSet('a', 's1', { completedAt: 2000, position: 0 }),
      localSet('b', 's1', { completedAt: 1000, position: 1 }),
      localSet('c', 's1', { completedAt: 1000, position: 0 }),
    ]);

    expect((await t.build('sets')).map((row) => row['id'])).toEqual(['c', 'b', 'a']);
  });

  it('keeps a set whose session is not on the device: only a tombstone removes it', async () => {
    const t = setup();
    await t.db.sets.put(localSet('x1', 'not-pulled-yet'));

    expect((await t.build('sets')).map((row) => row['id'])).toEqual(['x1']);
  });

  it('keeps a timed set without load or repetitions', async () => {
    const t = setup();
    await t.db.sets.put(localSet('x1', 's1', { weightKg: null, reps: null, durationS: 45 }));

    expect((await t.build('sets'))[0]).toMatchObject({
      weightKg: null,
      reps: null,
      durationS: 45,
      note: null,
    });
  });
});

describe('goals section', () => {
  it('sorts by the local key, not by the server id or the order of writing', async () => {
    const t = setup();
    const goals = [
      goalDto('exercise_e1rm', { id: '1', exerciseId: 'supino' }),
      goalDto('exercise_e1rm', { id: '2', exerciseId: 'agacha' }),
      goalDto('daily_kcal', { id: '3' }),
    ].map((dto) => toLocalGoal(dto)!);
    await t.db.goals.bulkPut(goals);

    expect((await t.build('goals')).map((row) => [row['kind'], row['exerciseId']])).toEqual([
      ['daily_kcal', null],
      ['exercise_e1rm', 'agacha'],
      ['exercise_e1rm', 'supino'],
    ]);
  });
});
