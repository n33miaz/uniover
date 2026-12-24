import { effect, signal } from '@angular/core';
import type { FoodRepository } from '../data/foods/food-repository';
import type { LocalFood } from '../data/foods/food';

type SearchState =
  'idle' | 'loading' | 'ok' | 'offline' | 'rate-limited' | 'not-configured' | 'unavailable';

/**
 * The food search of the diary: what is typed, the foods found and what to say about the catalog. Typing lists the foods
 * saved on the device; `searchOnline` also asks the catalog. Only the latest request may change the results, and online
 * results stay until the text changes, even when the local foods do.
 *
 * Created by the page, in its injection context.
 */
export class FoodSearch {
  private readonly _foods = signal<LocalFood[]>([]);
  private readonly _state = signal<SearchState>('idle');
  private readonly _searching = signal(false);
  private request = 0;
  private observedQuery = '';
  private pendingOnlineQuery: string | null = null;
  private onlineResultsQuery: string | null = null;
  private savingOwnFoodQuery: string | null = null;

  readonly query = signal('');
  readonly foods = this._foods.asReadonly();
  readonly state = this._state.asReadonly();
  readonly searching = this._searching.asReadonly();

  constructor(private readonly repository: FoodRepository) {
    effect(() => {
      this.repository.revision();
      const query = this.query().trim();
      if (query !== this.observedQuery) {
        this.observedQuery = query;
        if (this.pendingOnlineQuery !== query) this.pendingOnlineQuery = null;
        if (this.onlineResultsQuery !== query) this.onlineResultsQuery = null;
        this._searching.set(false);
        if (this._state() === 'loading') this._state.set('idle');
      }
      if (this.savingOwnFoodQuery === query) return;
      if (!query) {
        ++this.request;
        this._foods.set([]);
        return;
      }
      if (this.pendingOnlineQuery === query || this.onlineResultsQuery === query) return;
      void this.searchLocal(query, ++this.request);
    });
  }

  async searchOnline(): Promise<void> {
    const query = this.query().trim();
    const request = ++this.request;
    this.pendingOnlineQuery = query;
    this.onlineResultsQuery = null;
    this._searching.set(true);
    this._state.set('loading');
    try {
      const result = await this.repository.searchOnline(query);
      if (request !== this.request || query !== this.query().trim()) return;
      this.pendingOnlineQuery = null;
      this.onlineResultsQuery = query;
      this._foods.set([...result.foods]);
      this._state.set(result.status === 'invalid-query' ? 'ok' : result.status);
    } catch {
      if (request !== this.request || query !== this.query().trim()) return;
      this.pendingOnlineQuery = null;
      this._state.set('unavailable');
      await this.searchLocal(query, request);
    } finally {
      if (request === this.request) this._searching.set(false);
    }
  }

  private async searchLocal(query: string, request: number): Promise<void> {
    try {
      const foods = await this.repository.searchLocal(query);
      if (request === this.request && query === this.query().trim()) this._foods.set(foods);
    } catch {
      if (request === this.request && query === this.query().trim()) {
        this._foods.set([]);
        this._state.set('unavailable');
      }
    }
  }

  /** Keeps the results still while an own food is saved. Returns the request to give to `showOwnFood`. */
  holdForOwnFood(): number {
    const request = ++this.request;
    this.pendingOnlineQuery = null;
    this.onlineResultsQuery = null;
    this.savingOwnFoodQuery = this.query().trim();
    return request;
  }

  /** Makes the saved food the only result. `false` when another search started since `holdForOwnFood`. */
  showOwnFood(request: number, food: LocalFood): boolean {
    if (request !== this.request) return false;
    this.observedQuery = food.name;
    this.onlineResultsQuery = food.name;
    this.query.set(food.name);
    this._foods.set([food]);
    this._searching.set(false);
    this._state.set('ok');
    return true;
  }

  /** Ends `holdForOwnFood`, saved or not. */
  releaseOwnFood(): void {
    this.savingOwnFoodQuery = null;
  }

  message(): string {
    switch (this._state()) {
      case 'offline':
        return $localize`:@@training.food.offline:Sem conexão. Mostrando alimentos salvos neste aparelho; você ainda pode cadastrar um alimento próprio.`;
      case 'rate-limited':
        return $localize`:@@training.food.rate-limited:O catálogo externo recebeu muitas consultas. Os resultados locais continuam disponíveis.`;
      case 'not-configured':
        return $localize`:@@training.food.off-not-configured:O catálogo externo não está configurado. Você pode buscar alimentos locais ou cadastrar os seus.`;
      case 'unavailable':
        return $localize`:@@training.food.unavailable:Não foi possível consultar o catálogo externo. Os alimentos locais continuam disponíveis.`;
      default:
        return '';
    }
  }
}
