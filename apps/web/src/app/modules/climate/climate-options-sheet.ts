import { ChangeDetectionStrategy, Component, input, output, viewChild } from '@angular/core';
import { TvIcon } from '../../shared/ui/tv-icon';
import { ClimateSheet } from './climate-sheet';
import type { ClimateOption } from './climate-types';

/** The options of a control that do not fit in one line; a touch picks one and closes. */
@Component({
  selector: 'app-climate-options-sheet',
  imports: [ClimateSheet, TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-climate-sheet [heading]="heading()" (closed)="closed.emit()">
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
    </app-climate-sheet>
  `,
  styleUrl: './climate-sheet-rows.css',
})
export class ClimateOptionsSheet {
  readonly heading = input.required<string>();
  readonly options = input.required<readonly ClimateOption[]>();
  /** The id of the present option, when it is one of them. */
  readonly current = input.required<unknown>();
  readonly picked = output<string>();
  readonly closed = output<void>();

  private readonly sheet = viewChild.required(ClimateSheet);

  protected pick(id: string): void {
    this.picked.emit(id);
    this.sheet().close();
  }
}
