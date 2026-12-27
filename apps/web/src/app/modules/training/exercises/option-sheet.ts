import { ChangeDetectionStrategy, Component, input, output, viewChild } from '@angular/core';
import type { ChipOption } from '../shell/training-chips';
import { TrainingGlyph } from '../shell/training-glyph';
import { TrainingSheet } from '../shell/training-sheet';

export interface OptionGroup {
  readonly id: string;
  /** O nome do grupo, em cima dele; vazio quando a folha tem um grupo só. */
  readonly label: string;
  readonly options: readonly ChipOption[];
}

/**
 * Folha de escolha única (filtros do catálogo, músculo e equipamento do formulário): uma linha por opção, com a marca na
 * que está em uso. Um toque escolhe e fecha.
 */
@Component({
  selector: 'app-option-sheet',
  imports: [TrainingSheet, TrainingGlyph],
  template: `
    <app-training-sheet [heading]="heading()" [dismissLabel]="cancelLabel" (closed)="closed.emit()">
      @for (group of groups(); track group.id) {
        <section [attr.aria-labelledby]="group.label ? 'option-group-' + group.id : null">
          @if (group.label) {
            <h3 class="ui-section-label" [id]="'option-group-' + group.id">{{ group.label }}</h3>
          }
          <ul class="ui-group ui-plain">
            @for (option of group.options; track option.id) {
              <li>
                <button
                  type="button"
                  class="ui-row"
                  [attr.aria-pressed]="option.id === selected()"
                  (click)="pick(option.id)"
                >
                  <span class="ui-row-text">
                    <span class="ui-row-title">{{ option.label }}</span>
                  </span>
                  @if (option.id === selected()) {
                    <app-training-glyph name="check" />
                  }
                </button>
              </li>
            }
          </ul>
        </section>
      }
    </app-training-sheet>
  `,
  styles: `
    section {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
    }
    .ui-row {
      min-height: 52px;
    }
    .ui-row app-training-glyph {
      color: var(--a-accent-ink);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OptionSheet {
  private readonly sheet = viewChild.required(TrainingSheet);

  readonly heading = input.required<string>();
  readonly groups = input.required<readonly OptionGroup[]>();
  readonly selected = input('');
  readonly picked = output<string>();
  readonly closed = output<void>();

  protected readonly cancelLabel = $localize`:@@training.form.muscle-cancel:Cancelar`;

  protected pick(id: string): void {
    this.picked.emit(id);
    this.sheet().close();
  }
}
