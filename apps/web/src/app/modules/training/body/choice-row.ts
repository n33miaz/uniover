import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { TrainingGlyph } from '../shell/training-glyph';
import { TrainingSheet } from '../shell/training-sheet';
import type { Choice } from './choice-switch';

/** Escolha única que não cabe numa linha: a linha mostra a escolhida e abre a folha com todas. */
@Component({
  selector: 'app-choice-row',
  imports: [TrainingGlyph, TrainingSheet],
  template: `
    <div class="ui-group">
      <button type="button" class="ui-row" [attr.aria-haspopup]="'dialog'" (click)="open.set(true)">
        <span class="ui-row-text"
          ><span class="ui-row-title">{{ label() }}</span></span
        >
        <span class="value">{{ current() }}</span>
        <app-training-glyph name="next" />
      </button>
    </div>
    @if (open()) {
      <app-training-sheet #sheet [heading]="label()" (closed)="open.set(false)">
        <ul class="ui-group ui-plain">
          @for (option of options(); track option.id) {
            <li>
              <button
                type="button"
                class="ui-row"
                [attr.aria-pressed]="option.id === selected()"
                (click)="picked.emit(option.id); sheet.close()"
              >
                <span class="ui-row-text"
                  ><span class="ui-row-title">{{ option.label }}</span></span
                >
                @if (option.id === selected()) {
                  <app-training-glyph class="on" name="check" />
                }
              </button>
            </li>
          }
        </ul>
      </app-training-sheet>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .value {
      color: var(--a-ink2);
      font-variant-numeric: tabular-nums;
    }
    app-training-glyph {
      color: var(--a-ink3);
    }
    .on {
      color: var(--a-accent-ink);
    }
    /* O grupo corta o que passa da borda: o anel do foco fica por dentro. */
    .ui-row:focus-visible {
      outline-offset: -3px;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChoiceRow<T extends string = string> {
  readonly options = input.required<readonly Choice<T>[]>();
  readonly selected = input.required<T>();
  readonly label = input.required<string>();
  readonly picked = output<T>();

  protected readonly open = signal(false);
  protected readonly current = computed(
    () => this.options().find((option) => option.id === this.selected())?.label ?? '',
  );
}
