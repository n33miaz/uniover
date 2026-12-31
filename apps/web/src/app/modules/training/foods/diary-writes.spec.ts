import { signal } from '@angular/core';
import { describe, expect, it, vi } from 'vitest';
import type { FoodRepository } from '../data/foods/food-repository';
import type { MealRepository } from '../data/meals/meal-repository';
import { DiaryWrites } from './diary-writes';
import { foodError, mealError } from './food-diary-text';
import type { FoodSearch } from './food-search';
import type { MealEntryForm } from './meal-entry-form';

const food = { id: 'food-1', name: 'Arroz' };
const foodDraft = { name: 'Arroz' };
const mealDraft = { foodId: 'food-1', grams: 100 };

function setup(editing: string | null = null) {
  const meals = {
    addEntry: vi.fn().mockResolvedValue({ status: 'saved' }),
    editEntry: vi.fn().mockResolvedValue({ status: 'saved' }),
    softDelete: vi.fn().mockResolvedValue({ status: 'saved' }),
  };
  const foods = { saveOwn: vi.fn().mockResolvedValue({ status: 'saved', food }) };
  const search = {
    holdForOwnFood: vi.fn().mockReturnValue(7),
    showOwnFood: vi.fn().mockReturnValue(true),
    releaseOwnFood: vi.fn(),
  };
  const form = {
    ownFoodDraft: vi.fn().mockReturnValue(foodDraft),
    clearOwnFood: vi.fn(),
    selectFood: vi.fn(),
    mealDraft: vi.fn().mockReturnValue(mealDraft),
  };
  const page = {
    day: signal('2026-01-15'),
    editingId: signal(editing),
    formError: signal('previous error'),
    savedMessage: signal('previous message'),
    confirmDelete: signal(true),
    leave: vi.fn<(message: string) => void>(),
    reload: vi.fn().mockResolvedValue(undefined),
  };
  const writes = new DiaryWrites(
    meals as unknown as MealRepository,
    foods as unknown as FoodRepository,
    search as unknown as FoodSearch,
    form as unknown as MealEntryForm,
    page,
  );
  return { writes, meals, foods, search, form, page };
}

describe('DiaryWrites.saveOwnFood', () => {
  it('saves the draft, shows and selects the food and confirms it', async () => {
    const { writes, foods, search, form, page } = setup();

    const pending = writes.saveOwnFood();
    expect(writes.savingFood()).toBe(true);
    await pending;

    expect(foods.saveOwn).toHaveBeenCalledWith(foodDraft);
    expect(form.clearOwnFood).toHaveBeenCalledOnce();
    expect(search.showOwnFood).toHaveBeenCalledWith(7, food);
    expect(form.selectFood).toHaveBeenCalledWith(food);
    expect(page.formError()).toBe('');
    expect(page.savedMessage()).toBe('Alimento salvo neste aparelho.');
    expect(search.releaseOwnFood).toHaveBeenCalledOnce();
    expect(writes.savingFood()).toBe(false);
  });

  it('does not select the food when the search has moved on', async () => {
    const { writes, search, form, page } = setup();
    search.showOwnFood.mockReturnValue(false);

    await writes.saveOwnFood();

    expect(form.clearOwnFood).toHaveBeenCalledOnce();
    expect(form.selectFood).not.toHaveBeenCalled();
    expect(page.savedMessage()).toBe('previous message');
    expect(search.releaseOwnFood).toHaveBeenCalledOnce();
    expect(writes.savingFood()).toBe(false);
  });

  it.each(['invalid', 'storage-full'])('keeps the draft on a %s result', async (status) => {
    const { writes, foods, search, form, page } = setup();
    foods.saveOwn.mockResolvedValue({ status });

    await writes.saveOwnFood();

    expect(page.formError()).toBe(foodError(status));
    expect(form.clearOwnFood).not.toHaveBeenCalled();
    expect(search.showOwnFood).not.toHaveBeenCalled();
    expect(search.releaseOwnFood).toHaveBeenCalledOnce();
    expect(writes.savingFood()).toBe(false);
  });

  it('reports a thrown error as unavailable', async () => {
    const { writes, foods, search, form, page } = setup();
    foods.saveOwn.mockRejectedValue(new Error('boom'));

    await writes.saveOwnFood();

    expect(page.formError()).toBe(foodError('unavailable'));
    expect(form.clearOwnFood).not.toHaveBeenCalled();
    expect(search.releaseOwnFood).toHaveBeenCalledOnce();
    expect(writes.savingFood()).toBe(false);
  });
});

describe('DiaryWrites.remove', () => {
  it('does nothing while adding a new entry', async () => {
    const { writes, meals, page } = setup(null);

    await writes.remove();

    expect(meals.softDelete).not.toHaveBeenCalled();
    expect(page.formError()).toBe('previous error');
    expect(page.confirmDelete()).toBe(true);
    expect(writes.deleting()).toBe(false);
  });

  it('deletes the open entry, leaves and reloads', async () => {
    const { writes, meals, page } = setup('meal-1');

    const pending = writes.remove();
    expect(writes.deleting()).toBe(true);
    await pending;

    expect(meals.softDelete).toHaveBeenCalledWith('meal-1');
    expect(page.formError()).toBe('');
    expect(page.confirmDelete()).toBe(false);
    expect(page.leave).toHaveBeenCalledWith('Refeição apagada.');
    expect(page.reload).toHaveBeenCalledOnce();
    expect(writes.deleting()).toBe(false);
  });

  it.each(['not-found', 'storage-full'])('stays on the entry on a %s result', async (status) => {
    const { writes, meals, page } = setup('meal-1');
    meals.softDelete.mockResolvedValue({ status });

    await writes.remove();

    expect(page.formError()).toBe(mealError(status));
    expect(page.confirmDelete()).toBe(false);
    expect(page.leave).not.toHaveBeenCalled();
    expect(page.reload).not.toHaveBeenCalled();
    expect(writes.deleting()).toBe(false);
  });

  it('reports a thrown error and keeps the confirmation open', async () => {
    const { writes, meals, page } = setup('meal-1');
    meals.softDelete.mockRejectedValue(new Error('boom'));

    await writes.remove();

    expect(page.formError()).toBe(mealError('unavailable'));
    expect(page.confirmDelete()).toBe(true);
    expect(page.leave).not.toHaveBeenCalled();
    expect(writes.deleting()).toBe(false);
  });
});

describe('DiaryWrites.saveEntry', () => {
  it('asks for a food when there is no draft', async () => {
    const { writes, meals, form, page } = setup();
    form.mealDraft.mockReturnValue(null);

    await writes.saveEntry();

    expect(form.mealDraft).toHaveBeenCalledWith('2026-01-15');
    expect(page.formError()).toBe('Escolha um alimento da lista ou cadastre um alimento próprio.');
    expect(page.savedMessage()).toBe('');
    expect(meals.addEntry).not.toHaveBeenCalled();
    expect(meals.editEntry).not.toHaveBeenCalled();
    expect(writes.saving()).toBe(false);
  });

  it('adds a new entry, leaves and reloads', async () => {
    const { writes, meals, page } = setup();

    const pending = writes.saveEntry();
    expect(writes.saving()).toBe(true);
    await pending;

    expect(meals.addEntry).toHaveBeenCalledWith(mealDraft);
    expect(meals.editEntry).not.toHaveBeenCalled();
    expect(page.formError()).toBe('');
    expect(page.savedMessage()).toBe('');
    expect(page.leave).toHaveBeenCalledWith('Refeição registrada neste aparelho.');
    expect(page.reload).toHaveBeenCalledOnce();
    expect(writes.saving()).toBe(false);
  });

  it('edits the open entry, leaves and reloads', async () => {
    const { writes, meals, page } = setup('meal-1');

    await writes.saveEntry();

    expect(meals.editEntry).toHaveBeenCalledWith('meal-1', mealDraft);
    expect(meals.addEntry).not.toHaveBeenCalled();
    expect(page.leave).toHaveBeenCalledWith('Refeição atualizada neste aparelho.');
    expect(page.reload).toHaveBeenCalledOnce();
    expect(writes.saving()).toBe(false);
  });

  it.each(['invalid', 'not-found', 'storage-full'])(
    'stays on the form on a %s result',
    async (status) => {
      const { writes, meals, page } = setup();
      meals.addEntry.mockResolvedValue({ status });

      await writes.saveEntry();

      expect(page.formError()).toBe(mealError(status));
      expect(page.leave).not.toHaveBeenCalled();
      expect(page.reload).not.toHaveBeenCalled();
      expect(writes.saving()).toBe(false);
    },
  );

  it('reports a thrown error as unavailable', async () => {
    const { writes, meals, page } = setup('meal-1');
    meals.editEntry.mockRejectedValue(new Error('boom'));

    await writes.saveEntry();

    expect(page.formError()).toBe(mealError('unavailable'));
    expect(page.leave).not.toHaveBeenCalled();
    expect(writes.saving()).toBe(false);
  });
});
