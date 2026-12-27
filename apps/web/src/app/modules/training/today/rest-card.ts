import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
} from '@angular/core';
import { RestTimerService } from '../data/session-live/rest-timer.service';
import { LiveStore } from './live-store';
import { clockText } from './today-text';

/**
 * O descanso entre as séries: o anel irmão do direcional da TV, que se esvazia com o tempo dentro, e na barra de baixo "+15 s"
 * e a saída. Quando acaba, o disco vira o aviso do fim (cor cheia e o texto "Descanso terminou"): o iPhone não vibra, então a
 * tela é o aviso. O app só vibra; não toca som.
 *
 * O relógio sai do instante de fim guardado (`RestTimerService`), então voltar à aba ou recarregar mostra o tempo certo.
 */
@Component({
  selector: 'app-rest-card',
  template: `
    <section class="rest" [class.over]="timer.over()" aria-labelledby="rest-title">
      <div class="ring ui-rise" [style.--left]="left()">
        <div class="disk">
          <h3 id="rest-title" class="title">
            @if (timer.over()) {
              <span i18n="@@training.live.rest-over">Descanso terminou</span>
            } @else {
              <span i18n="@@training.live.rest">Descanso</span>
            }
          </h3>
          <p class="clock">
            <span class="time">{{ clock() }}</span>
          </p>
          @if (goal(); as meta) {
            <p class="goal" i18n="@@training.live.rest-goal">meta {{ meta }}</p>
          }
          @if (!timer.over()) {
            @if (canVibrate()) {
              <p class="note" i18n="@@training.live.rest-vibrate">Vibra no fim.</p>
            } @else {
              <p class="note" i18n="@@training.live.rest-no-vibrate">Sem vibração: olhe a tela.</p>
            }
          }
        </div>
      </div>
      <!-- A ação principal do descanso fica onde estava "Concluir Série": na barra fixa de baixo, sob o polegar. -->
      <div class="ui-action-bar">
        <div class="actions">
          @if (!timer.over()) {
            <button type="button" class="secondary ui-btn add" (click)="timer.add()">
              <span i18n="@@training.live.rest-add">+15 s</span>
            </button>
          }
          <button type="button" class="primary ui-btn skip" (click)="timer.skip()">
            @if (timer.over()) {
              <span i18n="@@training.live.rest-close">Fechar</span>
            } @else {
              <span i18n="@@training.live.rest-skip">Pular Descanso</span>
            }
          </button>
        </div>
      </div>
    </section>
  `,
  styleUrl: './rest-card.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RestCard {
  protected readonly timer = inject(RestTimerService);

  /** O aparelho vibra? O iPhone não: o aviso do fim do descanso fica só na tela. */
  readonly canVibrate = input(false);

  protected readonly clock = computed(() => clockText(this.timer.remaining()));
  private readonly live = inject(LiveStore);
  protected readonly goal = computed(() => {
    const seconds = this.live.restGoalS();
    return seconds === null ? null : clockText(seconds * 1000);
  });
  /** O anel cheio: a meta do descanso ou, com tempo somado, o maior tempo que já faltou. */
  private readonly full = linkedSignal<number, number>({
    source: () => this.timer.remaining(),
    computation: (remaining, previous) =>
      Math.max(remaining, previous?.value ?? (this.live.restGoalS() ?? 0) * 1000),
  });
  /** Quanto do anel ainda falta, de 1 a 0. */
  protected readonly left = computed(() =>
    this.full() > 0 ? this.timer.remaining() / this.full() : 0,
  );
}
