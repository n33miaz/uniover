import type { LocalSession, LocalSet } from '../data/sessions/session';
import { findPreviousWorkout } from './today-store-previous-workout';

/** Um instante no fuso do aparelho, em dezembro de 2026. */
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 11, day, hour, minute).getTime();

const NOW = at(16, 10);

function session(id: string, startedAt: number, over: Partial<LocalSession> = {}): LocalSession {
  return {
    id,
    routineId: null,
    startedAt,
    finishedAt: startedAt + 60_000,
    note: '',
    feeling: null,
    deviceId: 'aparelho',
    updatedAt: startedAt,
    clientUpdatedAt: startedAt,
    deletedAt: null,
    ...over,
  };
}

/** Um banco que só sabe os tipos das séries de cada treino e anota quais treinos foram lidos. */
function repository(types: Readonly<Record<string, readonly LocalSet['setType'][]>>) {
  const setsOfSession = vi.fn(async (id: string) =>
    (types[id] ?? []).map((setType) => ({ setType }) as LocalSet),
  );
  return { setsOfSession };
}

describe('findPreviousWorkout', () => {
  it('finds nothing without sessions', async () => {
    expect(await findPreviousWorkout(repository({}), [], NOW)).toBeNull();
  });

  it('takes the newest workout before today, whatever the order of the list', async () => {
    const sessions = [
      session('old', at(10, 8)),
      session('new', at(15, 8)),
      session('mid', at(12, 8)),
    ];
    const db = repository({ old: ['work'], new: ['work'], mid: ['work'] });

    expect(await findPreviousWorkout(db, sessions, NOW)).toEqual({
      sessionId: 'new',
      dayKey: '2026-12-15',
      yesterday: true,
    });
    expect(db.setsOfSession.mock.calls).toEqual([['new']]);
    expect(sessions.map(({ id }) => id)).toEqual(['old', 'new', 'mid']);
  });

  it('says when the workout is older than yesterday', async () => {
    const db = repository({ old: ['work'] });

    expect(await findPreviousWorkout(db, [session('old', at(14, 23, 59))], NOW)).toEqual({
      sessionId: 'old',
      dayKey: '2026-12-14',
      yesterday: false,
    });
  });

  it('splits the days at the local midnight', async () => {
    const db = repository({ late: ['work'], today: ['work'] });
    const sessions = [session('today', at(16, 0)), session('late', at(15, 23, 59))];

    expect(await findPreviousWorkout(db, sessions, NOW)).toMatchObject({
      sessionId: 'late',
      yesterday: true,
    });
  });

  it('ignores open and deleted workouts', async () => {
    const db = repository({ open: ['work'], deleted: ['work'] });
    const sessions = [
      session('open', at(15, 8), { finishedAt: null }),
      session('deleted', at(15, 9), { deletedAt: at(15, 10) }),
    ];

    expect(await findPreviousWorkout(db, sessions, NOW)).toBeNull();
    expect(db.setsOfSession).not.toHaveBeenCalled();
  });

  it('skips workouts with no set or only warm-up sets', async () => {
    const db = repository({ empty: [], warmup: ['warmup'], valid: ['warmup', 'work'] });
    const sessions = [
      session('empty', at(15, 9)),
      session('warmup', at(15, 8)),
      session('valid', at(13, 8)),
    ];

    expect(await findPreviousWorkout(db, sessions, NOW)).toMatchObject({ sessionId: 'valid' });
  });

  it('gives up without failing when the sets cannot be read', async () => {
    const setsOfSession = vi.fn().mockRejectedValue(new Error('banco fechado'));
    const sessions = [session('a', at(15, 8)), session('b', at(14, 8))];

    expect(await findPreviousWorkout({ setsOfSession }, sessions, NOW)).toBeNull();
    expect(setsOfSession).toHaveBeenCalledTimes(1);
  });
});
