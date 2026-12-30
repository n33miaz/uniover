import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { TRAINING_DB, type TrainingDb } from '../training-db';
import type { LocalMealEntry } from './meal';
import { MealsExportSection } from './meals-export-section';

describe('MealsExportSection', () => {
  const updatedAt = Date.UTC(2026, 10, 3, 9, 30);
  const eatenAt = Date.UTC(2026, 10, 3, 12, 15);

  function setup(entries: LocalMealEntry[]) {
    const db = {
      meals: { toArray: vi.fn().mockResolvedValue(entries) },
    } as unknown as TrainingDb;

    TestBed.configureTestingModule({ providers: [MealsExportSection, { provide: TRAINING_DB, useValue: db }] });
    return { section: TestBed.inject(MealsExportSection), db };
  }

  function entry(id: string, overrides: Partial<LocalMealEntry> = {}): LocalMealEntry {
    return {
      id,
      eatenOn: '2026-11-03',
      eatenAt,
      mealType: 'lunch',
      foodId: 'food-1',
      name: 'Rice bowl',
      quantityGrams: 250,
      kcal: 325,
      proteinG: 14,
      carbG: 48,
      fatG: 8,
      note: 'with vegetables',
      updatedAt,
      clientUpdatedAt: updatedAt,
      deletedAt: null,
      ...overrides,
    };
  }

  afterEach(() => TestBed.resetTestingModule());

  it('uses the meals key and reads entries from the database', async () => {
    const { section, db } = setup([]);

    expect(section.key).toBe('meals');
    await expect(section.build()).resolves.toEqual([]);
    expect(db.meals.toArray).toHaveBeenCalledOnce();
  });

  it('exports active meals ordered by date and time with every field mapped', async () => {
    const entries = [
      entry('later-date', { eatenOn: '2026-11-04', note: '' }),
      entry('later-time', { eatenAt: Date.UTC(2026, 10, 3, 13) }),
      entry('deleted', { deletedAt: updatedAt, note: 'must not export' }),
      entry('null-time', { eatenAt: null, clientUpdatedAt: Date.UTC(2026, 10, 3, 10), note: '' }),
      entry('earlier-time', { eatenAt: Date.UTC(2026, 10, 3, 11) }),
    ];
    const { section } = setup(entries);

    await expect(section.build()).resolves.toEqual([
      {
        id: 'null-time',
        eatenOn: '2026-11-03',
        eatenAt: null,
        mealType: 'lunch',
        foodId: 'food-1',
        name: 'Rice bowl',
        quantityGrams: 250,
        kcal: 325,
        proteinG: 14,
        carbG: 48,
        fatG: 8,
        note: null,
        updatedAt: new Date(Date.UTC(2026, 10, 3, 10)).toISOString(),
      },
      {
        id: 'earlier-time',
        eatenOn: '2026-11-03',
        eatenAt: new Date(Date.UTC(2026, 10, 3, 11)).toISOString(),
        mealType: 'lunch',
        foodId: 'food-1',
        name: 'Rice bowl',
        quantityGrams: 250,
        kcal: 325,
        proteinG: 14,
        carbG: 48,
        fatG: 8,
        note: 'with vegetables',
        updatedAt: new Date(updatedAt).toISOString(),
      },
      {
        id: 'later-time',
        eatenOn: '2026-11-03',
        eatenAt: new Date(Date.UTC(2026, 10, 3, 13)).toISOString(),
        mealType: 'lunch',
        foodId: 'food-1',
        name: 'Rice bowl',
        quantityGrams: 250,
        kcal: 325,
        proteinG: 14,
        carbG: 48,
        fatG: 8,
        note: 'with vegetables',
        updatedAt: new Date(updatedAt).toISOString(),
      },
      {
        id: 'later-date',
        eatenOn: '2026-11-04',
        eatenAt: new Date(eatenAt).toISOString(),
        mealType: 'lunch',
        foodId: 'food-1',
        name: 'Rice bowl',
        quantityGrams: 250,
        kcal: 325,
        proteinG: 14,
        carbG: 48,
        fatG: 8,
        note: null,
        updatedAt: new Date(updatedAt).toISOString(),
      },
    ]);
  });
});
