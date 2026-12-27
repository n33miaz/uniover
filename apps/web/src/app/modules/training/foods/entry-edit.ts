import { signal, type Signal } from '@angular/core';
import type { FoodRepository } from '../data/foods/food-repository';
import type { LocalMealEntry } from '../data/meals/meal';
import type { FoodSearch } from './food-search';
import type { MealEntryForm } from './meal-entry-form';

/** The saved entry open for editing: it fills the form and finds the entry's food, ignoring a late answer. */
export class EntryEdit {
  private readonly _editingId = signal<string | null>(null);
  private request = 0;

  /** `null` while the form is adding a new entry. */
  readonly editingId: Signal<string | null> = this._editingId.asReadonly();

  constructor(
    private readonly form: MealEntryForm,
    private readonly foodSearch: FoodSearch,
    private readonly foods: FoodRepository,
  ) {}

  /** Loads the entry into the form and marks those values as the starting point. */
  open(entry: LocalMealEntry): void {
    const request = ++this.request;
    this._editingId.set(entry.id);
    this.form.mealType.set(entry.mealType);
    this.form.time.set(
      entry.eatenAt === null ? '' : new Date(entry.eatenAt).toTimeString().slice(0, 5),
    );
    this.form.note.set(entry.note);
    const food = this.foodSearch.foods().find((item) => item.id === entry.foodId);
    if (entry.foodId) {
      this.form.mode.set('food');
      this.form.selectedFood.set(null);
      void this.foods
        .get(entry.foodId)
        .then((match) => {
          if (request !== this.request || this._editingId() !== entry.id) return;
          // Só vira o novo ponto de partida se a pessoa ainda não mexeu: o que ela digitou nesse meio-tempo continua a perder.
          const untouched = !this.form.changed();
          if (match) {
            this.form.selectFood(match);
            this.form.grams.set(String(entry.quantityGrams));
          } else this.form.useFreeEntry(entry);
          if (untouched) this.form.markClean();
        })
        .catch(() => {
          if (request === this.request && this._editingId() === entry.id) {
            const untouched = !this.form.changed();
            this.form.useFreeEntry(entry);
            if (untouched) this.form.markClean();
          }
        });
      if (food) {
        this.form.selectFood(food);
        this.form.grams.set(String(entry.quantityGrams));
      }
    } else this.form.useFreeEntry(entry);
    this.form.markClean();
  }

  /** Leaves the edit. A food still being looked up no longer reaches the form. */
  close(): void {
    this.request++;
    this._editingId.set(null);
  }
}
