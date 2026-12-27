import { ChangeDetectionStrategy, Component, input, output, viewChild } from '@angular/core';
import { CardSheet } from '../../shared/ui/card-sheet';
import { TvIcon } from '../../shared/ui/tv-icon';

/** The options of a control, or the regions; a touch picks one and closes. */
@Component({
  selector: 'app-vacuum-options-sheet',
  imports: [CardSheet, TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-card-sheet [heading]="heading()" (closed)="closed.emit()">
      <ul class="ui-group">
        @for (option of options(); track option.id) {
          <li>
            <button
              type="button"
              class="ui-row"
              [attr.aria-current]="option.id === current() ? 'true' : null"
              (click)="pick(option.id)"
            >
              <span class="ui-row-text">
                <span class="ui-row-title">{{ option.label }}</span>
              </span>
              <app-tv-icon class="check" [class.on]="option.id === current()" name="check" />
            </button>
          </li>
        }
      </ul>
    </app-card-sheet>
  `,
  styleUrl: '../../shared/ui/sheet-rows.css',
})
export class VacuumOptionsSheet {
  readonly heading = input.required<string>();
  readonly options = input.required<readonly { readonly id: string; readonly label: string }[]>();
  /** The id of the present option, when it is one of them. */
  readonly current = input.required<unknown>();
  readonly picked = output<string>();
  readonly closed = output<void>();

  private readonly sheet = viewChild.required(CardSheet);

  protected pick(id: string): void {
    this.picked.emit(id);
    this.sheet().close();
  }
}
