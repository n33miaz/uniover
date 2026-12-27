import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
} from '@angular/core';
import type { UniOverVacuumControl } from '../../core/native/native-plugins';
import { TvIcon } from '../../shared/ui/tv-icon';
import { VacuumOptionsSheet } from './vacuum-options-sheet';
import { VacuumStore } from './vacuum-store';
import { valueText, type VacuumUnit } from './vacuum-types';

/** The controls without a place of their own, one row for each, with the look of the rows of "Ar". */
@Component({
  selector: 'app-vacuum-rows',
  imports: [NgTemplateOutlet, TvIcon, VacuumOptionsSheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ng-template #text let-row>
      <span class="ui-row-text">
        <span class="ui-row-title">{{ row.control.label }} </span>
        @if (row.failure) {
          <span class="ui-row-sub failure" [attr.role]="inSheet() ? 'alert' : null">{{
            row.failure
          }}</span>
        }
      </span>
    </ng-template>
    <ul class="ui-group">
      @for (row of rows(); track row.control.id) {
        <li>
          @switch (row.control.kind) {
            @case ('switch') {
              <label class="ui-row">
                <ng-container
                  [ngTemplateOutlet]="text"
                  [ngTemplateOutletContext]="{ $implicit: row }"
                />
                <input
                  type="checkbox"
                  role="switch"
                  class="ui-switch"
                  [checked]="row.control.value === true"
                  (change)="send(row.control, $any($event.target).checked)"
                />
              </label>
            }
            @case ('choice') {
              <button
                type="button"
                class="ui-row"
                [attr.aria-haspopup]="'dialog'"
                (click)="opened.set(row.control.id)"
              >
                <ng-container
                  [ngTemplateOutlet]="text"
                  [ngTemplateOutletContext]="{ $implicit: row }"
                />
                <span class="value">{{ row.value }}</span>
                <app-tv-icon class="go" name="right" />
              </button>
            }
            @case ('action') {
              <button type="button" class="ui-row" (click)="send(row.control)">
                <ng-container
                  [ngTemplateOutlet]="text"
                  [ngTemplateOutletContext]="{ $implicit: row }"
                />
              </button>
            }
            @default {
              <div class="ui-row">
                <ng-container
                  [ngTemplateOutlet]="text"
                  [ngTemplateOutletContext]="{ $implicit: row }"
                />
                <span class="value">{{ row.value }}</span>
              </div>
            }
          }
        </li>
      }
    </ul>
    @if (open(); as control) {
      <app-vacuum-options-sheet
        [heading]="control.label"
        [options]="control.options ?? []"
        [current]="control.value"
        (picked)="send(control, $event)"
        (closed)="opened.set(null)"
      />
    }
  `,
  styleUrl: '../../shared/ui/control-rows.css',
})
export class VacuumRows {
  readonly unit = input.required<VacuumUnit>();
  readonly controls = input.required<readonly UniOverVacuumControl[]>();
  /** Over the page: its notice is out of reach, so the row is the one that speaks. */
  readonly inSheet = input(false);

  private readonly store = inject(VacuumStore);
  /** The id of the control whose options are open; another robot closes them. */
  protected readonly opened = linkedSignal<string, string | null>({
    source: () => this.unit().id,
    computation: () => null,
  });
  protected readonly rows = computed(() => {
    const note = this.store.note();
    const failed = note?.kind === 'failed' && note.unit === this.unit().id ? note : null;
    return this.controls().map((control) => ({
      control,
      value: valueText(control),
      failure: failed?.control === control.id ? failed.text : null,
    }));
  });
  protected readonly open = computed(() => this.controls().find(({ id }) => id === this.opened()));

  protected send({ id }: UniOverVacuumControl, value?: boolean | string): void {
    this.store.command(
      this.unit().id,
      value === undefined ? { control: id } : { control: id, value },
    );
  }
}
