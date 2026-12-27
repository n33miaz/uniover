import { ChangeDetectionStrategy, Component } from '@angular/core';
import { LoadingFrame } from '../../../shared/ui/skeleton/loading-frame';
import { Skeleton } from '../../../shared/ui/skeleton/skeleton';

/** O destaque (métrica, valor, quando) e o gráfico, com as alturas do cartão pronto (`evolution-card.css`). */
@Component({
  selector: 'app-progress-chart-shape',
  imports: [Skeleton],
  template: `
    <div class="read">
      <span appSkeleton class="metric"></span>
      <span appSkeleton class="value"></span>
      <span appSkeleton class="when"></span>
    </div>
    <span appSkeleton class="plot"></span>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
    }
    .read {
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      height: calc(1.4 * var(--fs-label) + 1.15 * var(--fs-display) + var(--tap));
    }
    .read > *,
    .plot {
      display: block;
      min-height: 0;
    }
    .metric {
      width: 30%;
      height: 12px;
    }
    .value {
      width: 65%;
      height: 28px;
    }
    .when {
      width: 50%;
      height: 14px;
      margin-bottom: 15px;
    }
    .plot {
      height: 172px;
      border-radius: var(--radius);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProgressChartShape {}

/**
 * O esqueleto da aba Progresso, com a forma da tela pronta: a linha do exercício, o cartão da evolução (destaque, gráfico,
 * período e métrica) e o grupo das três seções (recordes, semana, frequência).
 */
@Component({
  selector: 'app-progress-skeleton',
  imports: [LoadingFrame, ProgressChartShape, Skeleton],
  template: `
    <app-loading-frame [label]="label">
      <div class="sk-progress">
        <div class="sk-exercise ui-card"><span appSkeleton class="sk-title"></span></div>
        <div class="sk-card ui-card">
          <app-progress-chart-shape />
          <span appSkeleton class="sk-seg"></span>
          <span appSkeleton class="sk-seg"></span>
        </div>
        <ul class="sk-sections ui-group ui-plain">
          @for (row of rows; track row) {
            <li class="sk-row"><span appSkeleton class="sk-title"></span></li>
          }
        </ul>
      </div>
    </app-loading-frame>
  `,
  styles: `
    :host {
      display: block;
    }
    .sk-progress {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
      max-width: var(--col-read);
      margin-inline: auto;
    }
    .sk-exercise {
      display: flex;
      align-items: center;
      height: 54px;
      padding-inline: var(--space-4);
    }
    .sk-card {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
      padding: var(--space-4);
    }
    .sk-seg {
      display: block;
      height: 54px;
      border-radius: var(--radius-pill);
    }
    ul {
      margin: 0;
    }
    .sk-row {
      display: flex;
      align-items: center;
      min-height: 69px;
      padding: var(--space-3) var(--space-4);
    }
    .sk-title {
      display: block;
      width: 50%;
      height: 16px;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProgressSkeleton {
  protected readonly label = $localize`:@@training.progress.loading:Carregando o progresso…`;
  protected readonly rows = [1, 2, 3];
}

/** O destaque e o gráfico da evolução enquanto a série do exercício é lida: o cartão em volta já é o real. */
@Component({
  selector: 'app-progress-chart-skeleton',
  imports: [LoadingFrame, ProgressChartShape],
  template: `
    <app-loading-frame [label]="label">
      <app-progress-chart-shape />
    </app-loading-frame>
  `,
  styles: `
    :host {
      display: block;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProgressChartSkeleton {
  protected readonly label = $localize`:@@training.progress.chart.loading:Carregando o gráfico…`;
}
