import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { LoadingFrame } from '../../../shared/ui/skeleton/loading-frame';
import { Skeleton } from '../../../shared/ui/skeleton/skeleton';

/**
 * O esqueleto do Corpo enquanto os registros são lidos do aparelho, na forma da aba aberta. Sem ele os cartões "Sem
 * Registros" e a frase de "registre seu primeiro peso" apareciam por um instante como se não houvesse dado nenhum.
 * - `summary`: o cartão do peso (valor, dia e botão de registrar), as três linhas (medidas, gordura e avaliações), o cartão do
 *   gráfico e o do mapa;
 * - `records`: as três seções que se abrem (peso, perfil, medidas) e o cartão de energia.
 * As abas são as reais; só o conteúdo espera.
 */
@Component({
  selector: 'app-body-skeleton',
  imports: [LoadingFrame, Skeleton],
  template: `
    <app-loading-frame [label]="label">
      @if (withHead()) {
        <!-- As abas da tela, quando ela inteira ainda não existe (o banco abre). -->
        <div class="sk-head">
          <span appSkeleton class="sk-tabs"></span>
        </div>
      }
      @if (view() === 'summary') {
        <div class="sk-stack">
          <div class="sk-weight ui-card">
            <span appSkeleton class="sk-eyebrow"></span>
            <span appSkeleton class="sk-value"></span>
            <span appSkeleton class="sk-meta"></span>
            <span appSkeleton class="sk-action"></span>
          </div>
          <ul class="ui-group ui-plain">
            @for (row of sections; track row) {
              <li class="sk-row" [class.sk-signal]="row < 3">
                <span appSkeleton class="sk-tile"></span>
                <span class="sk-text">
                  <span appSkeleton class="sk-name"></span>
                  <span appSkeleton class="sk-sub"></span>
                </span>
              </li>
            }
          </ul>
          <div class="sk-chart ui-card">
            <span appSkeleton class="sk-name"></span>
            <span appSkeleton class="sk-tabs"></span>
            <span appSkeleton class="sk-plot"></span>
            <span appSkeleton class="sk-caption"></span>
          </div>
          <span appSkeleton class="sk-map"></span>
        </div>
      } @else {
        <div class="sk-stack">
          <ul class="ui-group ui-plain">
            @for (row of sections; track row) {
              <li class="sk-row">
                <span appSkeleton class="sk-tile"></span>
                <span class="sk-text">
                  <span appSkeleton class="sk-name"></span>
                  <span appSkeleton class="sk-sub"></span>
                </span>
              </li>
            }
          </ul>
          <span appSkeleton class="sk-energy"></span>
        </div>
      }
    </app-loading-frame>
  `,
  styles: `
    :host {
      display: block;
    }
    .sk-head {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
      margin-bottom: var(--space-3);
    }
    .sk-tabs {
      display: block;
      height: 54px;
      border-radius: var(--radius-pill);
    }
    .sk-stack {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
    }
    .sk-weight,
    .sk-chart {
      display: grid;
      gap: var(--space-3);
      padding: var(--space-4);
    }
    /* As linhas do cartão do peso: o rótulo (20 px), o número (47), o dia (20) e o botão (60), com 4 px entre elas. */
    .sk-weight {
      gap: var(--space-1);
    }
    .sk-eyebrow,
    .sk-meta {
      display: block;
      width: 20%;
      height: 14px;
      min-height: 0;
      margin-block: 3px;
    }
    .sk-meta {
      width: 45%;
    }
    .sk-value {
      display: block;
      width: 46%;
      height: 41px;
      margin-block: 3px;
    }
    .sk-plot {
      display: block;
      height: 180px;
      border-radius: var(--radius);
    }
    .sk-caption {
      display: block;
      width: 60%;
      height: 12px;
      min-height: 0;
    }
    .sk-map {
      display: block;
      height: 340px;
      border-radius: var(--radius-lg);
    }
    .sk-action {
      display: block;
      height: 60px;
      margin-top: var(--space-2);
      border-radius: var(--radius);
    }
    ul {
      margin: 0;
    }
    .sk-row {
      display: flex;
      align-items: center;
      gap: var(--space-3);
      min-height: 68px;
      padding: var(--space-3) var(--space-4);
    }
    .sk-row + .sk-row {
      border-top: 1px solid var(--a-line);
    }
    .sk-tile {
      display: block;
      flex: none;
      width: 40px;
      height: 40px;
      border-radius: var(--radius-sm);
    }
    .sk-text {
      display: flex;
      flex: 1 1 auto;
      flex-direction: column;
      gap: var(--space-2);
    }
    .sk-name {
      display: block;
      width: 45%;
      height: 16px;
      min-height: 0;
    }
    .sk-sub {
      display: block;
      width: 30%;
      height: 12px;
      min-height: 0;
    }
    .sk-energy {
      display: block;
      height: 220px;
      border-radius: var(--radius);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BodySkeleton {
  readonly view = input<'summary' | 'records'>('summary');
  /** Com as abas: a tela inteira ainda não existe. */
  readonly withHead = input(false);

  protected readonly label = $localize`:@@training.body.loading:Carregando seus registros…`;
  protected readonly sections = [1, 2, 3];
}

/** As fotos de progresso enquanto a lista é lida do aparelho: a mesma grade de duas colunas dos cartões de foto. */
@Component({
  selector: 'app-body-photos-skeleton',
  imports: [LoadingFrame, Skeleton],
  template: `
    <app-loading-frame [label]="label">
      <div class="sk-grid">
        @for (card of cards; track card) {
          <div class="sk-card ui-card">
            <span appSkeleton class="sk-image"></span>
            <span appSkeleton class="sk-date"></span>
          </div>
        }
      </div>
    </app-loading-frame>
  `,
  styles: `
    :host {
      display: block;
    }
    .sk-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: var(--space-2);
    }
    .sk-card {
      display: grid;
      gap: var(--space-1);
      padding: var(--space-2);
    }
    .sk-image {
      display: block;
      height: 150px;
      border-radius: var(--radius-sm);
    }
    .sk-date {
      display: block;
      width: 55%;
      height: 14px;
      min-height: 0;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BodyPhotosSkeleton {
  protected readonly label = $localize`:@@training.body.photos.loading:Carregando as fotos…`;
  protected readonly cards = [1, 2];
}

/** O miolo do cartão de energia enquanto os lançamentos do dia são lidos: o total e as três somas (proteína, carboidratos, gorduras). */
@Component({
  selector: 'app-body-meals-skeleton',
  imports: [LoadingFrame, Skeleton],
  template: `
    <app-loading-frame [label]="label">
      <div class="sk-meals">
        <span appSkeleton class="sk-total"></span>
        <div class="sk-macros">
          <span appSkeleton class="sk-macro"></span>
          <span appSkeleton class="sk-macro"></span>
          <span appSkeleton class="sk-macro"></span>
        </div>
      </div>
    </app-loading-frame>
  `,
  styles: `
    :host {
      display: block;
    }
    .sk-meals {
      display: grid;
      gap: var(--space-3);
    }
    .sk-total {
      display: block;
      width: 50%;
      height: 28px;
    }
    .sk-macros {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: var(--space-2);
    }
    .sk-macro {
      display: block;
      height: 52px;
      border-radius: var(--radius-sm);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BodyMealsSkeleton {
  protected readonly label = $localize`:@@training.body.energy.meals-loading:Lendo seus lançamentos locais…`;
}
