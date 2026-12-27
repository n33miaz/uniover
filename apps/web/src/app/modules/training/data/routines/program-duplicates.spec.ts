import { TestBed } from '@angular/core/testing';
import { sessionDto } from '../sessions/session-data-test-kit';
import { type SessionDto, toLocalSession } from '../sessions/session';
import { TrainingSync } from '../sync/training-sync';
import type { RoutineDto } from './routine';
import { ROUTINES_PATH } from './routine-api';
import { routineDto, seedCatalog, setupRoutines, TEMPLATES_DTO } from './routine-data-test-kit';

/** A copy of one day of the program as the server delivers it. `first` ids sort before `second` ids. */
function copy(device: 'first' | 'second', day: 0 | 1, overrides: Partial<RoutineDto> = {}) {
  const id = `${device}-${day}`;
  const routine = TEMPLATES_DTO.items[0].routines[day];
  return routineDto(id, {
    name: routine.name,
    position: day,
    programId: 'duplo',
    weekdays: [1, 3],
    items: routine.items.map((item, position) => ({
      id: `${id}-${position}`,
      exerciseId: `id-${item.exerciseSlug}`,
      position,
      targetSets: item.targetSets,
      repMin: item.repMin,
      repMax: item.repMax,
      restSeconds: item.restSeconds,
      supersetGroup: item.supersetGroup,
      note: null,
    })),
    ...overrides,
  });
}

/** A device that still has the templates it chose the program from, about to pull these rows. */
async function device(routines: readonly RoutineDto[], sessions: readonly SessionDto[] = []) {
  const t = setupRoutines();
  t.api.dto = {
    items: TEMPLATES_DTO.items.map((template) => ({
      ...template,
      routines: template.routines.map((routine) => ({ ...routine, weekdays: [1, 3] })),
    })),
  };
  await seedCatalog(t.trainingDb, ['supino', 'crucifixo', 'rosca', 'triceps']);
  await t.repository.templates();
  t.pull.script = [
    { items: [], nextCursor: null },
    { items: routines, nextCursor: 'r' },
    { items: [], nextCursor: null },
    { items: sessions, nextCursor: 's' },
  ];
  return t;
}

async function idsAfterPull(
  routines: readonly RoutineDto[],
  sessions: readonly SessionDto[] = [],
): Promise<string[]> {
  const t = await device(routines, sessions);
  await TestBed.inject(TrainingSync).start();
  return (await t.repository.listAll()).map((row) => row.id).sort();
}

const BOTH = [copy('first', 0), copy('first', 1), copy('second', 0), copy('second', 1)];

describe('the same program chosen on two devices', () => {
  it('keeps one copy of each program routine when another device chose the same program', async () => {
    const t = await device(BOTH);

    await TestBed.inject(TrainingSync).start();

    expect((await t.repository.list()).map((row) => row.id)).toEqual(['first-0', 'first-1']);
    const outbox = await t.outbox();
    expect(outbox.map((item) => item.url).sort()).toEqual([
      `${ROUTINES_PATH}/second-0`,
      `${ROUTINES_PATH}/second-1`,
    ]);
    // One millisecond after the copy it removes: any edit made on the other device is newer and wins.
    for (const item of outbox) {
      expect(item.body).toMatchObject({
        deleted: true,
        clientUpdatedAt: '2026-10-01T10:00:00.001Z',
      });
    }
  });

  it('keeps the same copy whatever the order of arrival', async () => {
    expect(await idsAfterPull([...BOTH].reverse())).toEqual(['first-0', 'first-1']);
  });

  it('removes the untouched copy even when the one that stays was edited', async () => {
    const [item, ...rest] = copy('first', 0).items;
    const edited = copy('first', 0, { items: [{ ...item, targetSets: 6 }, ...rest] });
    expect(await idsAfterPull([edited, copy('second', 0)])).toEqual(['first-0']);
  });

  const [firstItem, ...otherItems] = copy('second', 0).items;
  it.each<[string, Partial<RoutineDto>]>([
    ['another name', { name: 'Meu treino' }],
    ['other weekdays', { weekdays: [2] }],
    ['a note', { note: 'aquecer antes' }],
    ['a note on an item', { items: [{ ...firstItem, note: 'devagar' }, ...otherItems] }],
    ['another goal on an item', { items: [{ ...firstItem, targetSets: 5 }, ...otherItems] }],
    ['one item less', { items: otherItems }],
    ['been turned off', { active: false }],
    ['no program', { programId: null }],
  ])('keeps both when the copy has %s', async (_, overrides) => {
    expect(await idsAfterPull([copy('first', 0), copy('second', 0, overrides)])).toEqual([
      'first-0',
      'second-0',
    ]);
  });

  it.each([
    ['on', 'off', false],
    ['off', 'on', true],
  ])('pairs two copies turned %s behind an older one turned %s', async (_, __, firstActive) => {
    const rows = [
      copy('first', 0, { active: firstActive }),
      copy('second', 0, { active: !firstActive }),
      copy('second', 0, { id: 'third-0', active: !firstActive }),
    ];
    expect(await idsAfterPull(rows)).toEqual(['first-0', 'second-0']);
  });

  it.each([
    ['a finished workout', '2026-10-01T11:00:00.0000000+00:00'],
    ['the open workout', null],
  ])('keeps both when the copy is in %s, pulled in the same pass', async (_, finishedAt) => {
    const session = sessionDto('s1', { routineId: 'second-0', finishedAt });
    expect(await idsAfterPull([copy('first', 0), copy('second', 0)], [session])).toEqual([
      'first-0',
      'second-0',
    ]);
  });

  it('keeps both when the pass stops before the workouts arrive', async () => {
    const t = await device(BOTH);
    // Puts itself back in the script: every read from here on fails, however many passes run.
    const offline = () => {
      t.pull.script.unshift(offline);
      return Promise.reject(new Error('offline'));
    };
    t.pull.script[3] = offline;

    const sync = TestBed.inject(TrainingSync);
    await sync.start();
    const firstPassReads = t.pull.calls.length;
    await sync.pullNow();

    expect(t.pull.calls.length).toBeGreaterThan(firstPassReads);
    expect(await t.repository.listAll()).toHaveLength(4);
    expect(await t.outbox()).toEqual([]);
  });

  it('keeps both when a workout starts on the copy just before the removal is written', async () => {
    const t = await device([copy('first', 0), copy('second', 0)]);
    const session = toLocalSession(sessionDto('s1', { routineId: 'second-0' }));
    // The catalog is read to compare the copy with the program, after the decision and before the write.
    const where = t.trainingDb.exercises.where.bind(t.trainingDb.exercises);
    let started = false;
    vi.spyOn(t.trainingDb.exercises, 'where').mockImplementation(((index: string) => {
      if (index === 'slug') {
        started = true;
        void t.trainingDb.sessions.put(session);
      }
      return where(index);
    }) as never);

    await TestBed.inject(TrainingSync).start();

    expect(started).toBe(true);
    expect(await t.repository.listAll()).toHaveLength(2);
    expect(await t.outbox()).toEqual([]);
  });

  it('saves the edit of a copy that was removed while its editor was open', async () => {
    const t = await device([copy('first', 0), copy('second', 0)]);
    await TestBed.inject(TrainingSync).start();
    expect(await t.repository.get('second-0')).toBeUndefined();

    const result = await t.repository.save({
      id: 'second-0',
      name: 'Meu treino',
      items: [{ exerciseId: 'supino', targetSets: 3, repMin: 8, repMax: 12, restSeconds: 90 }],
    });

    expect(result.status).toBe('saved');
    expect((await t.repository.listAll()).map((row) => row.name).sort()).toEqual([
      'A · Peito',
      'Meu treino',
    ]);
  });
});
