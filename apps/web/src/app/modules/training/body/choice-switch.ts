import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { SlideSwitch } from '../../../shared/ui/slide-switch';

export interface Choice<T extends string = string> {
  readonly id: T;
  readonly label: string;
}

/**
 * Escolha única de duas a quatro opções numa linha, sobre a pílula que desliza do app (`shared/ui/slide-switch`). Troca o que a
 * tela mostra; num formulário o seletor leva botões de opção de verdade (`choice.css`).
 */
@Component({
  selector: 'app-choice-switch',
  imports: [SlideSwitch],
  template: `
    <div
      role="group"
      [attr.aria-label]="label()"
      [appSlideSwitch]="index()"
      [slideCount]="options().length"
      (slidePicked)="picked.emit(options()[$event].id)"
    >
      @for (option of options(); track option.id) {
        <button
          type="button"
          class="side"
          [attr.aria-pressed]="option.id === selected()"
          (click)="picked.emit(option.id)"
        >
          {{ option.label }}
        </button>
      }
    </div>
  `,
  styleUrl: '../../../shared/ui/slide-switch.css',
  styles: `
    :host {
      display: block;
    }
    .side {
      position: relative;
      display: grid;
      place-items: center;
      min-width: 0;
      min-height: var(--tap);
      padding: 0 var(--space-1);
      border: 0;
      border-radius: var(--radius-pill);
      background: none;
      color: var(--a-ink2);
      font: inherit;
      font-size: clamp(0.8125rem, 3.7vw, 1rem);
      font-weight: 650;
      white-space: nowrap;
      cursor: pointer;
      touch-action: manipulation;
    }
    .side[aria-pressed='true'] {
      color: var(--a-accent-ink);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChoiceSwitch<T extends string = string> {
  readonly options = input.required<readonly Choice<T>[]>();
  readonly selected = input.required<T>();
  /** O nome do conjunto, para o leitor de tela. */
  readonly label = input.required<string>();
  readonly picked = output<T>();

  protected readonly index = computed(() =>
    this.options().findIndex((option) => option.id === this.selected()),
  );
}
