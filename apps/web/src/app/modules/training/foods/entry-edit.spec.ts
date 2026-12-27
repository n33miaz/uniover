import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { LocalFood } from '../data/foods/food';
import type { FoodRepository } from '../data/foods/food-repository';
import type { LocalMealEntry } from '../data/meals/meal';
import { EntryEdit } from './entry-edit';
import { FoodSearch } from './food-search';
import { MealEntryForm } from './meal-entry-form';

describe('EntryEdit', () => {
  const rice = {
    id: 'rice',
    name: 'Arroz',
    kcalPer100g: 130,
    proteinPer100g: 2.5,
    carbsPer100g: 28,
    fatPer100g: 0.3,
  } as LocalFood;
  const entry = {
    id: 'entry',
    foodId: 'rice',
    name: 'Arroz',
    mealType: 'dinner',
    eatenAt: null,
    note: 'sem sal',
    quantityGrams: 150,
    kcal: 195,
    proteinGrams: 3.75,
    carbsGrams: 42,
    fatGrams: 0.45,
  } as unknown as LocalMealEntry;

  let get: ReturnType<typeof vi.fn<(id: string) => Promise<LocalFood | null>>>;
  let form: MealEntryForm;
  let edit: EntryEdit;

  beforeEach(() => {
    get = vi.fn(async () => rice);
    const foods = { get, revision: signal(0) } as unknown as FoodRepository;
    TestBed.runInInjectionContext(() => {
      form = new MealEntryForm(() => 'lunch');
      edit = new EntryEdit(form, new FoodSearch(foods), foods);
    });
  });

  it('fills the form with the entry and its food, with nothing to lose', async () => {
    edit.open(entry);
    await Promise.resolve();

    expect(edit.editingId()).toBe('entry');
    expect(form.mealType()).toBe('dinner');
    expect(form.note()).toBe('sem sal');
    expect(form.selectedFood()).toEqual(rice);
    expect(form.grams()).toBe('150');
    expect(form.changed()).toBe(false);
  });

  it('falls back to a free entry when the food cannot be read', async () => {
    get.mockRejectedValueOnce(new Error('database unavailable'));

    edit.open(entry);
    await new Promise((resolve) => setTimeout(resolve));

    expect(form.mode()).toBe('free');
    expect(form.freeName()).toBe('Arroz');
    expect(form.changed()).toBe(false);
  });

  it('ignores the food of an edit that was closed', async () => {
    edit.open(entry);
    edit.close();
    await Promise.resolve();

    expect(edit.editingId()).toBeNull();
    expect(form.selectedFood()).toBeNull();
  });
});
