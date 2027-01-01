import { bodyEntryDto, setupBody } from './body-data-test-kit';
import { type LocalBodyEntry, toLocalBodyEntry } from './body-entry';
import type { BodyWriteResult } from './body-repository';

function saved(result: BodyWriteResult): LocalBodyEntry {
  if (result.status !== 'saved') throw new Error(`esperava "saved", veio "${result.status}"`);
  return result.entry;
}

const remote = (...args: Parameters<typeof bodyEntryDto>) =>
  toLocalBodyEntry(bodyEntryDto(...args));

describe('BodyRepository', () => {
  describe('applyRemote', () => {
    it('brings in entries by id, tombstones included, with the numbers of the generated type as numbers', async () => {
      const t = setupBody();

      await t.repository.applyRemote([
        remote('a', { weightKg: '82.40', waistCm: 86, fatMethod: 'navy', bodyFatPct: '16.9' }),
        remote('b', { deleted: true, weightKg: 99, note: 'segredo' }),
      ]);

      expect(await t.repository.get('a')).toMatchObject({
        weightKg: 82.4,
        waistCm: 86,
        bodyFatPct: 16.9,
        fatMethod: 'navy',
      });
      expect(await t.repository.get('b')).toBeUndefined();
      expect(await t.trainingDb.bodyEntries.get('b')).toMatchObject({
        weightKg: null,
        note: '',
        deletedAt: expect.any(Number),
      });
    });

    it('lets the newer clientUpdatedAt win: the local edit survives an older remote one', async () => {
      const t = setupBody();
      const local = saved(await t.repository.saveEntry({ weightKg: 80 }));

      await t.repository.applyRemote([
        remote(local.id, { weightKg: 70, clientUpdatedAt: '2020-01-01T00:00:00Z' }),
      ]);

      expect((await t.repository.get(local.id))?.weightKg).toBe(80);
    });

    it('lets a newer remote edit or tombstone win', async () => {
      const t = setupBody();
      const a = saved(await t.repository.saveEntry({ weightKg: 80 }));
      const b = saved(await t.repository.saveEntry({ weightKg: 81 }));

      await t.repository.applyRemote([
        remote(a.id, { weightKg: 77, clientUpdatedAt: '2999-01-01T00:00:00Z' }),
        remote(b.id, { deleted: true, clientUpdatedAt: '2999-01-01T00:00:00Z' }),
      ]);

      expect((await t.repository.get(a.id))?.weightKg).toBe(77);
      expect(await t.repository.get(b.id)).toBeUndefined();
    });

    it('never deletes a local entry for not being in the pull: it may be a write still in the queue', async () => {
      const t = setupBody();
      const local = saved(await t.repository.saveEntry({ weightKg: 80 }));

      await t.repository.applyRemote([remote('outra', { weightKg: 70 })]);

      expect((await t.repository.get(local.id))?.weightKg).toBe(80);
      expect(await t.trainingDb.bodyEntries.count()).toBe(2);
    });

    it('ignores an empty page and a fat method this version does not know', async () => {
      const t = setupBody();

      await t.repository.applyRemote([]);
      await t.repository.applyRemote([remote('x', { bodyFatPct: 12, fatMethod: 'dobras' })]);

      expect(await t.trainingDb.bodyEntries.count()).toBe(1);
      expect((await t.repository.get('x'))?.fatMethod).toBeNull();
    });
  });
});

describe('toLocalBodyEntry', () => {
  it('turns every number into a number, the missing note into an empty text and the tombstone into empty values', () => {
    expect(
      toLocalBodyEntry(
        bodyEntryDto('a', { weightKg: '82.25', chestCm: '90', armRightCm: '33.5', note: null }),
      ),
    ).toMatchObject({
      weightKg: 82.25,
      chestCm: 90,
      armRightCm: 33.5,
      note: '',
      deletedAt: null,
    });
    expect(
      toLocalBodyEntry(bodyEntryDto('a', { deleted: true, weightKg: 80, chestCm: 90, note: 'x' })),
    ).toMatchObject({
      weightKg: null,
      chestCm: null,
      note: '',
      deletedAt: expect.any(Number),
    });
  });
});
