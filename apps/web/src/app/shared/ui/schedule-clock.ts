import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * O relógio do desligamento agendado, o mesmo na linha da janela de energia e no canto do botão de energia. Parado marca
 * 3:00; abrir a linha e ter um agendamento valendo adiantam meia hora cada um, e fechar ou cancelar volta o mesmo tanto.
 * Com o agendamento valendo o mostrador fica pintado. Não há laço nem animação ao aparecer: só a mudança de estado move
 * os ponteiros, e quem pediu menos movimento vê direto a posição final.
 */
@Component({
  selector: 'app-schedule-clock',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.active]': 'active()',
    '[style.--half-hours]': '(active() ? 1 : 0) + (open() ? 1 : 0)',
  },
  template: `
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle class="dial" cx="12" cy="12" r="8.5" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="8.5" />
      <line class="hour-hand" x1="12" y1="12" x2="12" y2="8.5" />
      <line class="minute-hand" x1="12" y1="12" x2="12" y2="7" />
    </svg>
  `,
  styleUrl: './schedule-clock.css',
})
export class ScheduleClock {
  /** Há um desligamento agendado. */
  readonly active = input(false);
  /** A linha que ele abre está aberta. */
  readonly open = input(false);
}
