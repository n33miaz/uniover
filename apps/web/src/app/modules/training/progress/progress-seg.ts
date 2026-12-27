import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { SlideSwitch } from '../../../shared/ui/slide-switch';

export interface SegOption<T extends string = string> {
  readonly id: T;
  readonly label: string;
}

/**
 * Escolha única de poucas opções numa linha (métrica e período do gráfico, lado do corpo): botões do mesmo tamanho, com
 * `aria-pressed` no que está ligado, sobre a pílula que desliza do app (`shared/ui/slide-switch`).
 */
@Component({
  selector: 'app-progress-seg',
  imports: [SlideSwitch],
  template: `
    <div
      class="seg"
      role="group"
      [attr.aria-label]="label()"
      [appSlideSwitch]="side()"
      [slideCount]="options().length"
      (slidePicked)="selectedChange.emit(options()[$event].id)"
    >
      @for (option of options(); track option.id) {
        <button
          type="button"
          [attr.aria-pressed]="option.id === selected()"
          (click)="selectedChange.emit(option.id)"
        >
          {{ option.label }}
        </button>
      }
    </div>
  `,
  styleUrls: ['../../../shared/ui/slide-switch.css', './progress-seg.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProgressSeg {
  readonly options = input.required<readonly SegOption[]>();
  readonly selected = input.required<string>();
  /** O nome do conjunto, lido pelo leitor de tela ("Período do gráfico"). */
  readonly label = input.required<string>();
  readonly selectedChange = output<string>();

  protected readonly side = computed(() =>
    Math.max(
      0,
      this.options().findIndex((option) => option.id === this.selected()),
    ),
  );
}
