import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { LoadingFrame } from '../../../shared/ui/skeleton/loading-frame';
import { Skeleton } from '../../../shared/ui/skeleton/skeleton';

/**
 * O esqueleto do diário enquanto os lançamentos do dia são lidos: o cartão do total com o botão de adicionar (`sk-editor`), nas mesmas
 * alturas da tela pronta. As refeições não têm forma de espera, de propósito: o dia que mais se abre ainda não tem nenhuma.
 * Com `page` (a espera pelo banco antes de a tela existir) o esqueleto também desenha a pílula do dia.
 */
@Component({
  selector: 'app-food-diary-skeleton',
  imports: [LoadingFrame, Skeleton],
  template: `
    <app-loading-frame [label]="label">
      @if (page()) {
        <span appSkeleton class="sk-day-card"></span>
      }
      <div class="sk-editor ui-card">
        <span appSkeleton class="sk-kcal"></span>
        <span appSkeleton class="sk-go"></span>
      </div>
    </app-loading-frame>
  `,
  styles: `
    :host {
      display: block;
    }
    .sk-day-card {
      display: block;
      height: 54px;
      margin-bottom: var(--space-3);
      border-radius: var(--radius-pill);
    }
    .sk-editor {
      display: grid;
      gap: var(--space-3);
      padding: var(--space-4);
    }
    .sk-kcal {
      display: block;
      width: 44%;
      height: 36px;
      margin-block: 4px;
    }
    .sk-go {
      display: block;
      height: 60px;
      border-radius: var(--radius);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FoodDiarySkeleton {
  /** A tela ainda nem existe: desenha também a pílula do dia. */
  readonly page = input(false);
  protected readonly label = $localize`:@@training.food.loading:Carregando lançamentos…`;
}

/** Os resultados da busca de alimentos enquanto a consulta volta: as mesmas linhas de 52 px da lista de resultados. */
@Component({
  selector: 'app-food-search-skeleton',
  imports: [LoadingFrame, Skeleton],
  template: `
    <app-loading-frame [label]="label">
      <div class="sk-results">
        @for (row of rows; track row) {
          <span appSkeleton class="sk-result"></span>
        }
      </div>
    </app-loading-frame>
  `,
  styles: `
    :host {
      display: block;
    }
    .sk-results {
      display: grid;
      gap: var(--space-2);
    }
    .sk-result {
      display: block;
      height: 52px;
      border-radius: var(--radius-sm);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FoodSearchSkeleton {
  protected readonly label = $localize`:@@training.food.searching:Buscando…`;
  protected readonly rows = [1, 2, 3];
}
