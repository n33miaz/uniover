import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/**
 * O que o descanso oferece além do relógio, abaixo dos campos da próxima série: encerrar o exercício ou o treino, e o
 * recorde, a última carga e a próxima série atrás de um toque.
 *
 * O recorde que acabou de sair aparece aqui e só aqui: durante o descanso a tela não repete o aviso próprio dele.
 */
@Component({
  selector: 'app-rest-more',
  template: `
    <div class="finish">
      <button type="button" class="ghost ui-btn" (click)="finishExercise.emit()">
        <span i18n="@@training.live.rest-finish-exercise">Concluir Exercício</span>
      </button>
      <button type="button" class="ghost ui-btn" (click)="finishWorkout.emit()">
        <span i18n="@@training.live.rest-finish-workout">Concluir Treino</span>
      </button>
    </div>
    @if (record() || last() || nextSet()) {
      <details class="references training-fold">
        <summary>
          @if (record()) {
            <span i18n="@@training.live.rest-show-record">Ver recorde e detalhes</span>
          } @else {
            <span i18n="@@training.live.rest-show-details">Detalhes da série</span>
          }
        </summary>
        <div class="details">
          @if (record()) {
            <p class="wide">
              <span i18n="@@training.live.rest-record">Recorde</span>
              {{ record() }}
            </p>
          }
          @if (last()) {
            <p>
              <span i18n="@@training.live.rest-last">Última carga</span>
              {{ last() }}
            </p>
          }
          @if (nextSet()) {
            <p>
              <span i18n="@@training.live.rest-next">Próxima</span>
              {{ nextSet() }}
            </p>
          }
        </div>
      </details>
    }
  `,
  styleUrls: ['../shell/training-fold.css', './rest-more.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RestMore {
  readonly record = input<string | null>(null);
  readonly last = input<string | null>(null);
  readonly nextSet = input<string | null>(null);
  readonly finishExercise = output<void>();
  readonly finishWorkout = output<void>();
}
