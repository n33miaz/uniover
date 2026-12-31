import { TestBed } from '@angular/core/testing';
import { TRAINING_RESOURCE_SYNCS, type ResourceSync } from '../sync/resource-sync';
import { BODY_ENTRIES_PATH, BODY_PROFILE_PATH } from './body-api';
import { bodyEntryDto, bodyProfileDto, setupBody } from './body-data-test-kit';
import { toLocalBodyEntry, type BodyEntryDto } from './body-entry';
import { BODY_PROFILE_ROW_ID, toLocalBodyProfile, type BodyProfileDto } from './body-profile';
import { BodyRepository } from './body-repository';
import {
  BodyEntriesResourceSync,
  BodyProfileResourceSync,
  provideBodyData,
} from './body-resource-sync';
import { ProfileRepository } from './profile-repository';

function setup() {
  const t = setupBody();
  const syncs = TestBed.inject(TRAINING_RESOURCE_SYNCS);
  return {
    ...t,
    syncs,
    entries: syncs.find((sync) => sync.resource === 'bodyEntries') as ResourceSync<BodyEntryDto>,
    profile: syncs.find((sync) => sync.resource === 'bodyProfile') as ResourceSync<BodyProfileDto>,
  };
}

describe('provideBodyData', () => {
  it('registers both repositories', () => {
    expect(provideBodyData()).toEqual(expect.arrayContaining([BodyRepository, ProfileRepository]));
  });

  it('registers each body resource once in the puller', () => {
    const { syncs } = setup();

    expect(syncs.filter((sync) => sync instanceof BodyEntriesResourceSync)).toHaveLength(1);
    expect(syncs.filter((sync) => sync instanceof BodyProfileResourceSync)).toHaveLength(1);
  });
});

describe('body entries resource sync', () => {
  it('pulls from the entries path under its cursor name', () => {
    const { entries } = setup();

    expect(entries).toBeInstanceOf(BodyEntriesResourceSync);
    expect(entries.resource).toBe('bodyEntries');
    expect(entries.path).toBe(BODY_ENTRIES_PATH);
  });

  it('hands the converted page to the body repository', async () => {
    const t = setup();
    const applyRemote = vi.spyOn(t.repository, 'applyRemote');
    const page = [bodyEntryDto('kept'), bodyEntryDto('gone', { deleted: true })];

    await t.entries.merge(page);

    expect(applyRemote).toHaveBeenCalledExactlyOnceWith(page.map(toLocalBodyEntry));
  });

  it('stores values and tombstones without queuing a write back', async () => {
    const t = setup();

    await t.entries.merge([bodyEntryDto('kept'), bodyEntryDto('gone', { deleted: true })]);

    expect(await t.trainingDb.bodyEntries.get('kept')).toMatchObject({
      weightKg: 82.4,
      deletedAt: null,
    });
    expect(await t.trainingDb.bodyEntries.get('gone')).toMatchObject({ weightKg: null });
    expect((await t.trainingDb.bodyEntries.get('gone'))?.deletedAt).not.toBeNull();
    expect(await t.outbox()).toEqual([]);
  });

  it('rejects when the page cannot be written', async () => {
    const t = setup();
    vi.spyOn(t.trainingDb.bodyEntries, 'bulkPut').mockRejectedValue(new Error('disk full'));

    await expect(t.entries.merge([bodyEntryDto('lost')])).rejects.toThrow('disk full');
    expect(await t.trainingDb.bodyEntries.count()).toBe(0);
  });
});

describe('body profile resource sync', () => {
  it('pulls from the profile path under its cursor name', () => {
    const { profile } = setup();

    expect(profile).toBeInstanceOf(BodyProfileResourceSync);
    expect(profile.resource).toBe('bodyProfile');
    expect(profile.path).toBe(BODY_PROFILE_PATH);
  });

  it('hands the converted profile to the profile repository', async () => {
    const t = setup();
    const applyRemote = vi.spyOn(t.profiles, 'applyRemote');
    const dto = bodyProfileDto();

    await t.profile.merge([dto]);

    expect(applyRemote).toHaveBeenCalledExactlyOnceWith([toLocalBodyProfile(dto)]);
  });

  it('stores the profile without queuing a write back', async () => {
    const t = setup();

    await t.profile.merge([bodyProfileDto()]);

    expect(await t.trainingDb.bodyProfile.get(BODY_PROFILE_ROW_ID)).toMatchObject({
      heightCm: 180,
      sex: 'male',
    });
    expect(await t.outbox()).toEqual([]);
  });

  it('drops a profile this version cannot read', async () => {
    const t = setup();
    const applyRemote = vi.spyOn(t.profiles, 'applyRemote');

    await t.profile.merge([bodyProfileDto({ sex: 'unknown' })]);

    expect(applyRemote).toHaveBeenCalledExactlyOnceWith([]);
    expect(await t.trainingDb.bodyProfile.count()).toBe(0);
  });

  it('rejects when the profile cannot be written', async () => {
    const t = setup();
    vi.spyOn(t.trainingDb.bodyProfile, 'put').mockRejectedValue(new Error('disk full'));

    await expect(t.profile.merge([bodyProfileDto()])).rejects.toThrow('disk full');
    expect(await t.trainingDb.bodyProfile.count()).toBe(0);
  });
});
