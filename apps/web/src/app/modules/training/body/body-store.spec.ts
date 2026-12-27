import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { setupBody } from '../data/body/body-data-test-kit';
import { BODY_PROFILE_ROW_ID } from '../data/body/body-profile';
import { GoalRepository } from '../data/goals/goal-repository';
import type { BodyProfileValues } from '../domain/body/body-limits';
import { CurrentDay } from '../shell/current-day';
import { BodyStore } from './body-store';

// The fake clock of the test kit sits on 2025-10-09.
const TODAY = '2025-10-09';

const PROFILE: BodyProfileValues = {
  heightCm: 180,
  birthDate: '1995-06-15',
  sex: 'male',
  activityFactor: 1.55,
};

describe('BodyStore', () => {
  function setup() {
    const kit = setupBody(undefined, [CurrentDay, BodyStore]);
    return { ...kit, goals: TestBed.inject(GoalRepository) };
  }

  /** Runs pending effects and retries until the local reads reach the expected state. */
  async function settle(assertion: () => void): Promise<void> {
    await vi.waitFor(() => {
      TestBed.tick();
      assertion();
    });
  }

  async function open(): Promise<BodyStore> {
    const store = TestBed.inject(BodyStore);
    await settle(() => expect(store.ready()).toBe(true));
    return store;
  }

  it('is not ready before the first read and then exposes the empty state', async () => {
    setup();
    const store = TestBed.inject(BodyStore);
    expect(store.ready()).toBe(false);

    await settle(() => expect(store.ready()).toBe(true));

    expect(store.today()).toBe(TODAY);
    expect(store.entries()).toEqual([]);
    expect(store.latest()).toEqual({});
    expect(store.profile()).toBeNull();
    expect(store.rows()).toEqual([]);
    expect(store.weight()).toBeNull();
    expect(store.age()).toBeNull();
    expect(store.energy()).toEqual({ kind: 'no-profile' });
  });

  it('exposes the stored entries, latest measurements, weight rows and age', async () => {
    const { repository, profiles } = setup();
    await profiles.save(PROFILE);
    await repository.saveEntry({ measuredOn: '2025-10-08', weightKg: 81, waistCm: 86 });
    await repository.saveEntry({ measuredOn: TODAY, weightKg: 80 });

    const store = await open();

    expect(store.entries().map((entry) => entry.measuredOn)).toEqual(['2025-10-08', TODAY]);
    expect(store.latest().weightKg).toEqual({ value: 80, measuredOn: TODAY });
    expect(store.latest().waistCm).toEqual({ value: 86, measuredOn: '2025-10-08' });
    expect(store.rows().map((row) => row.weightKg)).toEqual([81, 80]);
    expect(store.weight()?.latest.weightKg).toBe(80);
    expect(store.weight()?.isToday).toBe(true);
    expect(store.weight()?.previousIsYesterday).toBe(true);
    expect(store.profile()?.heightCm).toBe(180);
    expect(store.age()).toBe(30);
  });

  it('asks for a weighing when the profile exists without any weight', async () => {
    const { repository, profiles } = setup();
    await profiles.save(PROFILE);
    await repository.saveEntry({ measuredOn: TODAY, waistCm: 86 });

    const store = await open();

    expect(store.energy()).toEqual({ kind: 'no-weight' });
  });

  it('keeps the calculations unavailable for a minor, even without a weight', async () => {
    const { profiles } = setup();
    await profiles.save({ ...PROFILE, birthDate: '2010-01-01' });

    const store = await open();

    expect(store.age()).toBe(15);
    expect(store.energy()).toEqual({ kind: 'minor' });
  });

  it('makes the calculations available when the eighteenth birthday arrives', async () => {
    const { repository, profiles, runtime } = setup();
    await profiles.save({ ...PROFILE, birthDate: '2007-10-10' });
    await repository.saveEntry({ measuredOn: TODAY, weightKg: 80 });
    const store = await open();
    expect(store.energy()).toEqual({ kind: 'minor' });

    runtime.advance(86_400_000);
    document.dispatchEvent(new Event('visibilitychange'));

    expect(store.today()).toBe('2025-10-10');
    expect(store.age()).toBe(18);
    expect(store.energy().kind).toBe('ready');
    expect(store.weight()?.isToday).toBe(false);
  });

  it('treats a birth date after today as unavailable', async () => {
    const { trainingDb } = setup();
    await trainingDb.bodyProfile.put({
      ...PROFILE,
      id: BODY_PROFILE_ROW_ID,
      birthDate: '2030-01-01',
      updatedAt: 1,
      clientUpdatedAt: 1,
    });

    const store = await open();

    expect(store.age()).toBeNull();
    expect(store.energy()).toEqual({ kind: 'minor' });
  });

  it('treats a stored height the formula cannot use as unavailable', async () => {
    const { trainingDb, repository } = setup();
    await trainingDb.bodyProfile.put({
      ...PROFILE,
      id: BODY_PROFILE_ROW_ID,
      heightCm: 0,
      updatedAt: 1,
      clientUpdatedAt: 1,
    });
    await repository.saveEntry({ measuredOn: TODAY, weightKg: 80 });

    const store = await open();

    expect(store.energy()).toEqual({ kind: 'minor' });
  });

  it('targets the estimated expenditure while no goal was chosen', async () => {
    const { repository, profiles } = setup();
    await profiles.save(PROFILE);
    await repository.saveEntry({ measuredOn: TODAY, weightKg: 80 });

    const store = await open();

    expect(store.energy()).toEqual({
      kind: 'ready',
      weightKg: 80,
      bmr: 1780,
      factor: 1.55,
      expenditure: 2759,
      chosen: null,
      target: 2759,
      clamped: false,
    });
  });

  it('follows the chosen goal and never goes below the basal rate', async () => {
    const { repository, profiles, goals } = setup();
    await profiles.save(PROFILE);
    await repository.saveEntry({ measuredOn: TODAY, weightKg: 80 });
    await goals.set('daily_kcal', 2200);
    const store = await open();
    expect(store.energy()).toMatchObject({ chosen: 2200, target: 2200, clamped: false });

    await goals.set('daily_kcal', 1500);
    await settle(() =>
      expect(store.energy()).toMatchObject({ chosen: 1500, target: 1780, clamped: true }),
    );

    await goals.clear('daily_kcal');
    await settle(() =>
      expect(store.energy()).toMatchObject({ chosen: null, target: 2759, clamped: false }),
    );
  });

  it('reads again after each write of a profile or a weighing', async () => {
    const { repository, profiles } = setup();
    const store = await open();

    await profiles.save(PROFILE);
    await settle(() => expect(store.energy()).toEqual({ kind: 'no-weight' }));

    const saved = await repository.saveEntry({ measuredOn: TODAY, weightKg: 80 });
    await settle(() => expect(store.energy().kind).toBe('ready'));

    if (saved.status !== 'saved') throw new Error(saved.status);
    await repository.softDeleteEntry(saved.entry.id);
    await settle(() => expect(store.energy()).toEqual({ kind: 'no-weight' }));
    expect(store.entries()).toEqual([]);
  });

  it('keeps what was read when a later read fails, says so, and recovers on the next one', async () => {
    const { repository, profiles, goals } = setup();
    await profiles.save(PROFILE);
    await repository.saveEntry({ measuredOn: TODAY, weightKg: 80 });
    await goals.set('daily_kcal', 2200);
    const store = await open();
    expect(store.failed()).toBe(false);

    vi.spyOn(repository, 'entries').mockRejectedValueOnce(new Error('closed'));
    await expect(store.refresh()).resolves.toBeUndefined();

    expect(store.ready()).toBe(true);
    expect(store.failed()).toBe(true);
    expect(store.entries()).toHaveLength(1);
    expect(store.latest().weightKg?.value).toBe(80);
    expect(store.profile()?.heightCm).toBe(180);

    await store.refresh();
    expect(store.failed()).toBe(false);
    expect(store.energy()).toMatchObject({ kind: 'ready', chosen: 2200 });
  });

  it('becomes ready even when the very first read fails, apart from having no profile', async () => {
    const { repository } = setup();
    vi.spyOn(repository, 'entries').mockRejectedValueOnce(new Error('closed'));

    const store = await open();

    expect(store.failed()).toBe(true);
    expect(store.entries()).toEqual([]);
    expect(store.profile()).toBeNull();

    await store.refresh();
    expect(store.failed()).toBe(false);
    expect(store.profile()).toBeNull();
    expect(store.energy()).toEqual({ kind: 'no-profile' });
  });

  it('queues reads, so a later one only starts after the earlier one ends', async () => {
    const { repository } = setup();
    const store = await open();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const read = vi.spyOn(repository, 'entries').mockImplementationOnce(() => gate.then(() => []));
    // `latestMeasurements` also reads the entries; stubbed so that only the store's own reads count.
    vi.spyOn(repository, 'latestMeasurements').mockResolvedValue({});

    const first = store.refresh();
    const second = store.refresh();
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(read).toHaveBeenCalledTimes(1);

    release();
    await Promise.all([first, second]);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
