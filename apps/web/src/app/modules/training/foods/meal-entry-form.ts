import { signal, type WritableSignal } from '@angular/core';
import type { LocalFood } from '../data/foods/food';
import type { OwnFoodDraft } from '../data/foods/food-repository';
import type { LocalMealEntry, MealType } from '../data/meals/meal';
import type { MealDraft } from '../data/meals/meal-repository';

type EntryMode = 'food' | 'free';

const amountFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });

/** "33,5": grams and calories as they are read in Brazil, with two decimals at most. */
export const formatAmount = (value: number): string => amountFormat.format(value);

/** The meal people usually have at this hour (0 to 23): the form starts on it and one tap changes it. */
export function mealAt(hour: number): MealType {
  if (hour >= 5 && hour < 11) return 'breakfast';
  if (hour >= 11 && hour < 15) return 'lunch';
  return hour >= 18 ? 'dinner' : 'snack';
}

/**
 * The entry form of the diary: what is typed or chosen for a meal (a food with its grams, or a free entry) and for an own
 * food, the drafts made from it, and whether it changed since it was last clean. Saving, messages and which entry is being
 * edited stay with the page.
 */
export class MealEntryForm {
  readonly selectedFood = signal<LocalFood | null>(null);
  readonly mode = signal<EntryMode>('food');
  readonly mealType: WritableSignal<MealType>;
  readonly grams = signal('100');
  readonly time = signal('');
  readonly note = signal('');
  readonly freeName = signal('');
  readonly freeKcal = signal('');
  readonly freeProtein = signal('');
  readonly freeCarbs = signal('');
  readonly freeFat = signal('');
  readonly ownName = signal('');
  readonly ownBrand = signal('');
  readonly ownKcal = signal('');
  readonly ownProtein = signal('');
  readonly ownCarbs = signal('');
  readonly ownFat = signal('');
  readonly scaledKcal = () => this.scaled('kcal');
  readonly scaledProtein = () => this.scaled('proteinG');
  readonly scaledCarbs = () => this.scaled('carbsPer100g');
  readonly scaledFat = () => this.scaled('fatPer100g');
  /** The form when it was last clean: empty, or as opening an entry filled it. */
  private baseline: string;

  /** `suggestedMeal` is the meal an empty form starts on. */
  constructor(private readonly suggestedMeal: () => MealType = () => 'breakfast') {
    this.mealType = signal(this.suggestedMeal());
    this.baseline = this.snapshot();
  }

  /** Something typed or chosen differs from the last clean state. */
  changed(): boolean {
    return this.snapshot() !== this.baseline;
  }

  /** Takes the current values as the clean state. */
  markClean(): void {
    this.baseline = this.snapshot();
  }

  /** Everything typed or chosen, in a single text, to compare with the baseline. */
  private snapshot(): string {
    return JSON.stringify([
      this.mealType(),
      this.selectedFood()?.id ?? null,
      this.grams(),
      this.time(),
      this.note(),
      this.freeName(),
      this.freeKcal(),
      this.freeProtein(),
      this.freeCarbs(),
      this.freeFat(),
      this.ownName(),
      this.ownBrand(),
      this.ownKcal(),
      this.ownProtein(),
      this.ownCarbs(),
      this.ownFat(),
    ]);
  }

  selectFood(food: LocalFood): void {
    this.selectedFood.set(food);
    this.mode.set('food');
    this.grams.set(String(food.defaultPortionGrams ?? 100));
  }

  useFreeEntry(entry: LocalMealEntry): void {
    this.mode.set('free');
    this.selectedFood.set(null);
    this.freeName.set(entry.name);
    this.freeKcal.set(String(entry.kcal));
    this.freeProtein.set(String(entry.proteinG));
    this.freeCarbs.set(String(entry.carbG));
    this.freeFat.set(String(entry.fatG));
  }

  /** The meal to save on `day`, or `null` while no food is chosen in food mode. */
  mealDraft(day: string): MealDraft | null {
    const eatenAt = this.time() ? this.dateTimeStamp(day, this.time()) : null;
    if (this.mode() === 'food') {
      const food = this.selectedFood();
      if (!food) return null;
      return {
        foodId: food.id,
        grams: this.num(this.grams()),
        eatenOn: day,
        mealType: this.mealType(),
        eatenAt,
        note: this.note(),
      };
    }
    return {
      name: this.freeName(),
      nutrition: {
        kcal: this.num(this.freeKcal()),
        proteinG: this.num(this.freeProtein()),
        carbG: this.num(this.freeCarbs()),
        fatG: this.num(this.freeFat()),
      },
      eatenOn: day,
      mealType: this.mealType(),
      eatenAt,
      note: this.note(),
    };
  }

  ownFoodDraft(): OwnFoodDraft {
    return {
      name: this.ownName(),
      brand: this.ownBrand(),
      kcalPer100g: this.num(this.ownKcal()),
      proteinPer100g: this.num(this.ownProtein()),
      carbsPer100g: this.num(this.ownCarbs()),
      fatPer100g: this.num(this.ownFat()),
    };
  }

  clearOwnFood(): void {
    this.ownName.set('');
    this.ownBrand.set('');
    this.ownKcal.set('');
    this.ownProtein.set('');
    this.ownCarbs.set('');
    this.ownFat.set('');
  }

  /** Empties every field; the empty form is the new clean state. */
  reset(): void {
    this.selectedFood.set(null);
    this.mode.set('food');
    this.mealType.set(this.suggestedMeal());
    this.grams.set('100');
    this.time.set('');
    this.note.set('');
    this.freeName.set('');
    this.freeKcal.set('');
    this.freeProtein.set('');
    this.freeCarbs.set('');
    this.freeFat.set('');
    this.clearOwnFood();
    this.markClean();
  }

  private scaled(field: 'kcal' | 'proteinG' | 'carbsPer100g' | 'fatPer100g'): string {
    const food = this.selectedFood();
    const grams = this.num(this.grams());
    if (!food || !Number.isFinite(grams) || grams <= 0) return '—';
    const value =
      field === 'kcal'
        ? food.kcalPer100g
        : field === 'proteinG'
          ? food.proteinPer100g
          : field === 'carbsPer100g'
            ? food.carbsPer100g
            : food.fatPer100g;
    return formatAmount(Math.round(value * grams) / 100);
  }

  private num(value: string): number {
    return value.trim() === '' ? Number.NaN : Number(value.replace(',', '.'));
  }

  private dateTimeStamp(day: string, time: string): number {
    return new Date(`${day}T${time}:00`).getTime();
  }
}
