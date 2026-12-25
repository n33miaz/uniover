import { effect, signal, untracked, type Signal, type WritableSignal } from '@angular/core';
import type { LocalMealEntry, MealType } from '../data/meals/meal';
import type { MealRepository } from '../data/meals/meal-repository';

/**
 * The day on screen in the diary and its entries. The entries load again when the day or the saved meals change, and only
 * the latest load of the current day may change them.
 *
 * Created by the page, in its injection context.
 */
export class DiaryDay {
  private readonly _day: WritableSignal<string>;
  private readonly _loaded = signal(false);
  private readonly _loadError = signal('');
  private readonly _entries = signal<LocalMealEntry[]>([]);
  /** The "today" the diary follows: only a diary that was on it moves to the new day by itself. */
  private followedToday: string;
  private request = 0;
  /** The day the entries on screen belong to. */
  private shownDay: string | null = null;

  /** `YYYY-MM-DD`, never after today. */
  readonly day: Signal<string>;
  readonly loaded = this._loaded.asReadonly();
  readonly loadError = this._loadError.asReadonly();
  readonly entries = this._entries.asReadonly();

  /** `inUse` says whether something is being typed or edited, which holds the move to the new day. */
  constructor(
    private readonly meals: MealRepository,
    private readonly today: Signal<string>,
    inUse: () => boolean,
  ) {
    this._day = signal(this.today());
    this.day = this._day.asReadonly();
    this.followedToday = this._day();
    effect(() => {
      this.meals.revision();
      void this.load();
    });
    // The day turned with the diary on "today": it follows as soon as nothing is being typed. A day the person chose
    // stays.
    effect(() => {
      const today = this.today();
      const held = inUse();
      untracked(() => {
        const following = this._day() === this.followedToday;
        if (following && held) return;
        this.followedToday = today;
        if (following) this._day.set(today);
      });
    });
  }

  async load(): Promise<void> {
    const request = ++this.request;
    const day = this._day();
    // Reading the same day again (a meal was saved) keeps its entries on screen: the wait would push the page down.
    if (day !== this.shownDay) this._loaded.set(false);
    this._loadError.set('');
    try {
      const entries = await this.meals.entriesOf(day);
      if (this.isCurrent(request, day)) {
        this._entries.set(entries);
        this.shownDay = day;
      }
    } catch {
      if (this.isCurrent(request, day)) {
        this._entries.set([]);
        this.shownDay = null;
        this._loadError.set(
          $localize`:@@training.food.load-failed:Não foi possível ler os lançamentos deste dia. Tente novamente.`,
        );
      }
    } finally {
      if (this.isCurrent(request, day)) this._loaded.set(true);
    }
  }

  private isCurrent(request: number, day: string): boolean {
    return request === this.request && day === this._day();
  }

  /** Goes to the requested day. An empty or future one becomes today. */
  choose(requested: string): void {
    this._day.set(requested && requested <= this.today() ? requested : this.today());
  }

  /** Goes `offset` days from the current one. `false` when that is after today, and the day stays. */
  move(offset: number): boolean {
    const date = new Date(`${this._day()}T12:00:00`);
    date.setDate(date.getDate() + offset);
    const next = localDate(date);
    if (next > this.today()) return false;
    this._day.set(next);
    return true;
  }

  entriesOf(type: MealType): LocalMealEntry[] {
    return this._entries().filter((entry) => entry.mealType === type);
  }

  /** The energy of a meal, rounded to two decimals to drop the floating point noise. */
  kcalOf(type: MealType): number {
    const total = this.entriesOf(type).reduce((sum, entry) => sum + entry.kcal, 0);
    return Math.round(total * 100) / 100;
  }
}

function localDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
