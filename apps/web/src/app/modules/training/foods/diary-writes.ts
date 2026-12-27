import { signal, type Signal, type WritableSignal } from '@angular/core';
import type { FoodRepository } from '../data/foods/food-repository';
import type { MealRepository } from '../data/meals/meal-repository';
import { foodError, mealError } from './food-diary-text';
import type { FoodSearch } from './food-search';
import type { MealEntryForm } from './meal-entry-form';

/** What the writes read from the page and report back to it. */
export interface DiaryWritePage {
  readonly day: Signal<string>;
  /** `null` while the form is adding a new entry. */
  readonly editingId: Signal<string | null>;
  readonly formError: WritableSignal<string>;
  readonly savedMessage: WritableSignal<string>;
  readonly confirmDelete: WritableSignal<boolean>;
  /** The entry was written: the sheet goes down showing the message. */
  leave(message: string): void;
  reload(): Promise<void>;
}

/** What the diary writes to this device: the open entry, its removal and an own food. */
export class DiaryWrites {
  readonly saving = signal(false);
  readonly savingFood = signal(false);
  readonly deleting = signal(false);

  constructor(
    private readonly meals: MealRepository,
    private readonly foodRepository: FoodRepository,
    private readonly foodSearch: FoodSearch,
    private readonly form: MealEntryForm,
    private readonly page: DiaryWritePage,
  ) {}

  async saveOwnFood(): Promise<void> {
    this.page.formError.set('');
    this.savingFood.set(true);
    const request = this.foodSearch.holdForOwnFood();
    const draft = this.form.ownFoodDraft();
    try {
      const result = await this.foodRepository.saveOwn(draft);
      if (result.status !== 'saved') {
        this.page.formError.set(foodError(result.status));
        return;
      }
      this.form.clearOwnFood();
      if (!this.foodSearch.showOwnFood(request, result.food)) return;
      this.form.selectFood(result.food);
      this.page.savedMessage.set(
        $localize`:@@training.food.food-saved:Alimento salvo neste aparelho.`,
      );
    } catch {
      this.page.formError.set(foodError('unavailable'));
    } finally {
      this.foodSearch.releaseOwnFood();
      this.savingFood.set(false);
    }
  }

  async remove(): Promise<void> {
    const id = this.page.editingId();
    if (id === null) return;
    this.page.formError.set('');
    this.deleting.set(true);
    try {
      const result = await this.meals.softDelete(id);
      this.page.confirmDelete.set(false);
      if (result.status === 'saved') {
        this.page.leave($localize`:@@training.food.deleted:Refeição apagada.`);
        await this.page.reload();
      } else this.page.formError.set(mealError(result.status));
    } catch {
      this.page.formError.set(mealError('unavailable'));
    } finally {
      this.deleting.set(false);
    }
  }

  async saveEntry(): Promise<void> {
    this.page.formError.set('');
    this.page.savedMessage.set('');
    const draft = this.form.mealDraft(this.page.day());
    if (!draft) {
      this.page.formError.set(
        $localize`:@@training.food.choose-food:Escolha um alimento da lista ou cadastre um alimento próprio.`,
      );
      return;
    }
    this.saving.set(true);
    const id = this.page.editingId();
    try {
      const result = id ? await this.meals.editEntry(id, draft) : await this.meals.addEntry(draft);
      if (result.status !== 'saved') {
        this.page.formError.set(mealError(result.status));
        return;
      }
      this.page.leave(
        id
          ? $localize`:@@training.food.entry-updated:Refeição atualizada neste aparelho.`
          : $localize`:@@training.food.entry-saved:Refeição registrada neste aparelho.`,
      );
      await this.page.reload();
    } catch {
      this.page.formError.set(mealError('unavailable'));
    } finally {
      this.saving.set(false);
    }
  }
}
