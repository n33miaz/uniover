import {
  type LocalSession,
  type LocalSet,
  resolveSession,
  resolveSet,
  toLocalSession,
  toLocalSet,
  toSessionBody,
  toSetBody,
} from './session';
import { sessionDto, setDto } from './session-data-test-kit';

const STARTED = '2026-10-01T09:00:00.000Z';
const COMPLETED = '2026-10-01T09:30:00.000Z';
const FINISHED = '2026-10-01T10:00:00.000Z';
const CLIENT = '2026-10-01T10:01:00.000Z';
const SERVER = '2026-10-01T10:02:00.000Z';

function localSession(overrides: Partial<LocalSession> = {}): LocalSession {
  return {
    id: 'session-1',
    routineId: 'routine-1',
    startedAt: Date.parse(STARTED),
    finishedAt: Date.parse(FINISHED),
    note: 'steady pace',
    feeling: 4,
    deviceId: 'device-1',
    updatedAt: Date.parse(SERVER),
    clientUpdatedAt: Date.parse(CLIENT),
    deletedAt: null,
    ...overrides,
  };
}

function localSet(overrides: Partial<LocalSet> = {}): LocalSet {
  return {
    id: 'set-1',
    sessionId: 'session-1',
    exerciseId: 'exercise-1',
    position: 2,
    setType: 'work',
    weightKg: 82.5,
    reps: 8,
    durationS: 45,
    rir: 2,
    rpe: 8.5,
    note: 'paused reps',
    completedAt: Date.parse(COMPLETED),
    updatedAt: Date.parse(SERVER),
    clientUpdatedAt: Date.parse(CLIENT),
    deletedAt: null,
    ...overrides,
  };
}

describe('toLocalSession', () => {
  it('maps every field of a finished session', () => {
    const dto = sessionDto('session-1', {
      routineId: 'routine-1',
      startedAt: STARTED,
      finishedAt: FINISHED,
      note: 'steady pace',
      feeling: 4,
      deviceId: 'device-1',
      clientUpdatedAt: CLIENT,
      updatedAt: SERVER,
    });

    expect(toLocalSession(dto)).toEqual(localSession());
  });

  it('keeps an open session without routine, note or feeling', () => {
    const row = toLocalSession(sessionDto('session-1'));

    expect(row.routineId).toBeNull();
    expect(row.finishedAt).toBeNull();
    expect(row.note).toBe('');
    expect(row.feeling).toBeNull();
    expect(row.deletedAt).toBeNull();
  });

  it('reads timestamps with seven fraction digits and an offset', () => {
    const row = toLocalSession(
      sessionDto('session-1', { startedAt: '2026-10-01T06:00:00.1234567-03:00' }),
    );

    expect(row.startedAt).toBe(Date.parse('2026-10-01T09:00:00.123Z'));
  });

  it('falls back to the server time for unreadable start and client timestamps', () => {
    const row = toLocalSession(
      sessionDto('session-1', {
        startedAt: 'not a date',
        finishedAt: 'not a date',
        clientUpdatedAt: '',
        updatedAt: SERVER,
      }),
    );

    expect(row.startedAt).toBe(Date.parse(SERVER));
    expect(row.clientUpdatedAt).toBe(Date.parse(SERVER));
    expect(row.finishedAt).toBeNull();
  });

  it('uses the epoch when the server time is unreadable', () => {
    const row = toLocalSession(
      sessionDto('session-1', {
        startedAt: 'not a date',
        clientUpdatedAt: 'not a date',
        updatedAt: 'not a date',
        deleted: true,
      }),
    );

    expect(row.updatedAt).toBe(0);
    expect(row.startedAt).toBe(0);
    expect(row.clientUpdatedAt).toBe(0);
    expect(row.deletedAt).toBe(0);
  });

  it.each([
    ['3', 3],
    [0, 0],
    ['', null],
    ['great', null],
  ])('reads feeling %j as %j', (feeling, expected) => {
    expect(toLocalSession(sessionDto('session-1', { feeling })).feeling).toBe(expected);
  });

  it('dates the tombstone of a deleted session with the server time', () => {
    const row = toLocalSession(sessionDto('session-1', { deleted: true, updatedAt: SERVER }));

    expect(row.deletedAt).toBe(Date.parse(SERVER));
  });
});

describe('toLocalSet', () => {
  it('maps every field of a set', () => {
    const dto = setDto('set-1', 'session-1', {
      exerciseId: 'exercise-1',
      position: 2,
      weightKg: 82.5,
      reps: 8,
      durationS: 45,
      rir: 2,
      rpe: 8.5,
      note: 'paused reps',
      completedAt: COMPLETED,
      clientUpdatedAt: CLIENT,
      updatedAt: SERVER,
    });

    expect(toLocalSet(dto)).toEqual(localSet());
  });

  it('converts numeric strings', () => {
    const row = toLocalSet(
      setDto('set-1', 'session-1', {
        position: '3',
        weightKg: '82.5',
        reps: '8',
        durationS: '45',
        rir: '0',
        rpe: '9.5',
      }),
    );

    expect(row).toMatchObject({
      position: 3,
      weightKg: 82.5,
      reps: 8,
      durationS: 45,
      rir: 0,
      rpe: 9.5,
    });
  });

  it('defaults missing values', () => {
    const row = toLocalSet(
      setDto('set-1', 'session-1', {
        position: 'first',
        weightKg: null,
        reps: null,
        note: null,
      }),
    );

    expect(row).toMatchObject({
      position: 0,
      weightKg: null,
      reps: null,
      durationS: null,
      rir: null,
      rpe: null,
      note: '',
      deletedAt: null,
    });
  });

  it('falls back to the server time for unreadable completion and client timestamps', () => {
    const row = toLocalSet(
      setDto('set-1', 'session-1', {
        completedAt: 'not a date',
        clientUpdatedAt: 'not a date',
        updatedAt: SERVER,
      }),
    );

    expect(row.completedAt).toBe(Date.parse(SERVER));
    expect(row.clientUpdatedAt).toBe(Date.parse(SERVER));
  });

  it('uses the epoch when the server time is unreadable', () => {
    const row = toLocalSet(
      setDto('set-1', 'session-1', {
        completedAt: '',
        clientUpdatedAt: '',
        updatedAt: '',
        deleted: true,
      }),
    );

    expect(row).toMatchObject({ updatedAt: 0, completedAt: 0, clientUpdatedAt: 0, deletedAt: 0 });
  });

  it('dates the tombstone of a deleted set with the server time', () => {
    const row = toLocalSet(setDto('set-1', 'session-1', { deleted: true, updatedAt: SERVER }));

    expect(row.deletedAt).toBe(Date.parse(SERVER));
  });
});

describe('toSessionBody', () => {
  it('builds the whole upsert body with ISO timestamps', () => {
    expect(toSessionBody(localSession())).toEqual({
      routineId: 'routine-1',
      startedAt: STARTED,
      finishedAt: FINISHED,
      note: 'steady pace',
      feeling: 4,
      deviceId: 'device-1',
      clientUpdatedAt: CLIENT,
      deleted: false,
    });
  });

  it('sends nulls for an open session without routine or feeling', () => {
    const body = toSessionBody(localSession({ routineId: null, finishedAt: null, feeling: null }));

    expect(body).toMatchObject({ routineId: null, finishedAt: null, feeling: null });
  });

  it.each(['', '  \n\t '])('sends the blank note %j as null', (note) => {
    expect(toSessionBody(localSession({ note })).note).toBeNull();
  });

  it('keeps the spacing of a note with text', () => {
    expect(toSessionBody(localSession({ note: '  steady \n' })).note).toBe('  steady \n');
  });

  it('treats the epoch as a real finish time and tombstone', () => {
    const body = toSessionBody(localSession({ finishedAt: 0, deletedAt: 0 }));

    expect(body.finishedAt).toBe('1970-01-01T00:00:00.000Z');
    expect(body.deleted).toBe(true);
  });
});

describe('toSetBody', () => {
  it('builds the whole upsert body with ISO timestamps', () => {
    expect(toSetBody(localSet())).toEqual({
      exerciseId: 'exercise-1',
      position: 2,
      setType: 'work',
      weightKg: 82.5,
      reps: 8,
      durationS: 45,
      rir: 2,
      rpe: 8.5,
      note: 'paused reps',
      completedAt: COMPLETED,
      clientUpdatedAt: CLIENT,
      deleted: false,
    });
  });

  it.each(['', '   '])('sends the blank note %j as null', (note) => {
    expect(toSetBody(localSet({ note })).note).toBeNull();
  });

  it('marks a tombstoned set as deleted', () => {
    expect(toSetBody(localSet({ deletedAt: Date.parse(SERVER) })).deleted).toBe(true);
  });
});

describe.each([
  ['resolveSession', resolveSession, localSession],
  ['resolveSet', resolveSet, localSet],
] as const)('%s', (_name, resolve, build) => {
  // Each pair shares one row type; the cast only narrows the union created by the table.
  const merge = resolve as <T extends LocalSession | LocalSet>(local: T, remote: T) => T;

  it('keeps the local row when it is newer', () => {
    const local = build({ clientUpdatedAt: 2000 });
    const remote = build({ clientUpdatedAt: 1000, updatedAt: 3000 });

    expect(merge(local, remote)).toBe(local);
  });

  it('takes the remote row when it is newer', () => {
    const local = build({ clientUpdatedAt: 1000 });
    const remote = build({ clientUpdatedAt: 2000 });

    expect(merge(local, remote)).toBe(remote);
  });

  it('takes the remote row on a tie', () => {
    const local = build({ clientUpdatedAt: 1000 });
    const remote = build({ clientUpdatedAt: 1000 });

    expect(merge(local, remote)).toBe(remote);
  });

  it('lets a newer tombstone win over a live row', () => {
    const local = build({ clientUpdatedAt: 1000 });
    const remote = build({ clientUpdatedAt: 2000, deletedAt: 2000 });

    expect(merge(local, remote)).toBe(remote);
  });
});
