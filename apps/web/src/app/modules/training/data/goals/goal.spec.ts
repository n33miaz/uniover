import { resolveGoal, toGoalBody, toLocalGoal, type LocalGoal } from './goal';
import { goalDto } from './goal-data-test-kit';

const UPDATED_ISO = '2026-10-02T11:00:00.000Z';
const CLIENT_ISO = '2026-10-01T10:00:00.000Z';
const UPDATED = Date.parse(UPDATED_ISO);
const CLIENT = Date.parse(CLIENT_ISO);

function localGoal(overrides: Partial<LocalGoal> = {}): LocalGoal {
  return {
    id: 'weekly_sessions:',
    kind: 'weekly_sessions',
    exerciseId: null,
    value: 3,
    serverId: null,
    updatedAt: UPDATED,
    clientUpdatedAt: CLIENT,
    deletedAt: null,
    ...overrides,
  };
}

describe('goal mapping', () => {
  describe('toLocalGoal', () => {
    it('returns null for an unknown kind', () => {
      expect(toLocalGoal(goalDto('body_fat'))).toBeNull();
    });

    it('converts a live goal', () => {
      const dto = goalDto('exercise_e1rm', {
        id: 'server-1',
        exerciseId: 'exercise-1',
        value: 102.5,
        updatedAt: UPDATED_ISO,
        clientUpdatedAt: CLIENT_ISO,
      });

      expect(toLocalGoal(dto)).toEqual({
        id: 'exercise_e1rm:exercise-1',
        kind: 'exercise_e1rm',
        exerciseId: 'exercise-1',
        value: 102.5,
        serverId: 'server-1',
        updatedAt: UPDATED,
        clientUpdatedAt: CLIENT,
        deletedAt: null,
      });
    });

    for (const clientUpdatedAt of ['', 'not-a-date']) {
      it(`falls back to updatedAt when clientUpdatedAt is "${clientUpdatedAt}"`, () => {
        const goal = toLocalGoal(
          goalDto('weekly_sessions', { updatedAt: UPDATED_ISO, clientUpdatedAt }),
        );

        expect(goal?.clientUpdatedAt).toBe(UPDATED);
      });
    }

    it('falls back to zero when both timestamps are invalid', () => {
      const goal = toLocalGoal(
        goalDto('weekly_sessions', { updatedAt: 'not-a-date', clientUpdatedAt: '' }),
      );

      expect(goal?.updatedAt).toBe(0);
      expect(goal?.clientUpdatedAt).toBe(0);
    });

    it('converts a deleted goal into a tombstone', () => {
      const goal = toLocalGoal(
        goalDto('daily_kcal', { value: 2000, updatedAt: UPDATED_ISO, deleted: true }),
      );

      expect(goal?.value).toBeNull();
      expect(goal?.deletedAt).toBe(UPDATED);
      expect(goal?.updatedAt).toBe(UPDATED);
    });
  });

  describe('toGoalBody', () => {
    it('maps a live goal', () => {
      const row = localGoal({ exerciseId: 'exercise-1', value: 120 });

      expect(toGoalBody(row)).toEqual({
        exerciseId: 'exercise-1',
        value: 120,
        clientUpdatedAt: CLIENT_ISO,
      });
    });

    it('sends a null value for a tombstone', () => {
      const row = localGoal({ value: 5, deletedAt: UPDATED });

      expect(toGoalBody(row)).toEqual({
        exerciseId: null,
        value: null,
        clientUpdatedAt: CLIENT_ISO,
      });
    });
  });

  describe('resolveGoal', () => {
    it('prefers the remote goal when it is newer', () => {
      const local = localGoal({ clientUpdatedAt: CLIENT });
      const remote = localGoal({ clientUpdatedAt: CLIENT + 1, serverId: 'server-1' });

      expect(resolveGoal(local, remote)).toBe(remote);
    });

    it('prefers the local goal when it is newer', () => {
      const local = localGoal({ clientUpdatedAt: CLIENT + 1, value: 4 });
      const remote = localGoal({ clientUpdatedAt: CLIENT });

      expect(resolveGoal(local, remote)).toBe(local);
    });

    it('prefers the remote goal on ties', () => {
      const local = localGoal({ value: 4 });
      const remote = localGoal({ value: 5 });

      expect(resolveGoal(local, remote)).toBe(remote);
    });

    it('keeps the server id of the remote goal when the newer local one has none', () => {
      const local = localGoal({ clientUpdatedAt: CLIENT + 1, value: 4 });
      const remote = localGoal({ serverId: 'server-1' });

      expect(resolveGoal(local, remote)).toEqual({ ...local, serverId: 'server-1' });
    });

    it('keeps the local server id when already set', () => {
      const local = localGoal({ clientUpdatedAt: CLIENT + 1, serverId: 'server-local' });
      const remote = localGoal({ serverId: 'server-remote' });

      expect(resolveGoal(local, remote)).toBe(local);
    });
  });
});
