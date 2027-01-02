import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  model,
  output,
} from '@angular/core';
import { ClimateIcon } from './climate-icon';
import { CLEAR, controlLabel, hoursOf, quickTexts } from './climate-labels';
import { ClimateOffSheet } from './climate-off-sheet';
import { ClimateOptionsSheet } from './climate-options-sheet';
import { ClimateStore } from './climate-store';
import { quickControls, type ClimateControl, type ClimateUnit } from './climate-types';

/**
 * The functions of the unit that are used every day, one touch away: a key turns one on or off, or opens the times of a
 * timer and then shows what is left of it. A blocked one still takes the touch, and says why.
 */
@Component({
  selector: 'app-climate-quick',
  imports: [ClimateIcon, ClimateOffSheet, ClimateOptionsSheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'group', 'aria-label': 'Funções', 'i18n-aria-label': '@@climate.quick' },
  template: `
    @for (key of keys(); track key.control.id) {
      <button
        type="button"
        class="quick-key"
        [attr.aria-label]="key.name"
        [attr.aria-pressed]="key.control.kind === 'switch' ? key.on : null"
        [attr.aria-haspopup]="key.control.kind === 'timer' ? 'dialog' : null"
        [attr.aria-disabled]="key.why ? 'true' : null"
        [attr.aria-describedby]="key.why ? 'quick-' + key.control.id : null"
        [class.on]="key.on"
        (click)="touch(key.control)"
      >
        <app-climate-icon [mode]="key.control.id" />
        <span class="word">{{ key.word }}</span>
      </button>
      @if (key.why) {
        <span class="ui-visually-hidden" [id]="'quick-' + key.control.id">{{ key.why }}</span>
      }
    }
    @if (open(); as control) {
      @if (control.id === 'offTimer') {
        <app-climate-off-sheet [unit]="unit()" [now]="now()" (closed)="opened.set(null)" />
      } @else {
        <app-climate-options-sheet
          [heading]="labelOf(control)"
          [options]="hoursOf(control)"
          [current]="control.value ?? clear"
          (picked)="pick(control, $event)"
          (closed)="opened.set(null)"
        />
      }
    }
  `,
  styleUrl: './climate-quick.css',
})
export class ClimateQuick {
  readonly unit = input.required<ClimateUnit>();
  /** The time now, for the timers. */
  readonly now = input.required<number>();
  /** Why the touched function does not work now. */
  readonly refused = output<string>();

  private readonly store = inject(ClimateStore);
  protected readonly clear = CLEAR;
  protected readonly hoursOf = hoursOf;
  protected readonly labelOf = controlLabel;
  /** The id of the timer whose sheet is open. */
  readonly opened = model<string | null>(null);
  protected readonly keys = computed(() =>
    quickControls(this.unit()).map((control) => {
      const { word, name, set } = quickTexts(control, this.unit(), this.now());
      return { control, word, name, on: set || control.value === true, why: control.blocked };
    }),
  );
  protected readonly open = computed(() =>
    quickControls(this.unit()).find(({ id }) => id === this.opened()),
  );

  protected touch(control: ClimateControl): void {
    if (control.blocked) this.refused.emit(`${controlLabel(control)}: ${control.blocked}`);
    else if (control.kind === 'timer') this.opened.set(control.id);
    else void this.store.change(this.unit().id, { [control.id]: control.value !== true });
  }

  protected pick({ id }: ClimateControl, option: string): void {
    void this.store.change(this.unit().id, { [id]: option === CLEAR ? null : Number(option) });
  }
}
