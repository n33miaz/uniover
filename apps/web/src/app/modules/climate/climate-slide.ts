import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { SlideSwitch } from '../../shared/ui/slide-switch';
import type { ClimateOption } from './climate-types';

/** A few options side by side in the sliding switch of the app: the wind, and any choice as short as it. */
@Component({
  selector: 'app-climate-slide',
  imports: [SlideSwitch],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="winds"
      role="group"
      [attr.aria-label]="label()"
      [class.off]="disabled()"
      [class.unknown]="index() < 0"
      [appSlideSwitch]="index()"
      [slideCount]="options().length"
      (slidePicked)="picked.emit(options()[$event].id)"
    >
      @for (option of options(); track option.id) {
        <button
          type="button"
          class="wind"
          [attr.aria-label]="label() + ' ' + option.label"
          [attr.aria-pressed]="option.id === value()"
          [disabled]="disabled()"
          (click)="picked.emit(option.id)"
        >
          {{ option.label }}
        </button>
      }
    </div>
  `,
  styleUrls: ['../../shared/ui/slide-switch.css', './climate-slide.css'],
})
export class ClimateSlide {
  readonly label = input.required<string>();
  readonly options = input.required<readonly ClimateOption[]>();
  /** The id of the present option. */
  readonly value = input.required<unknown>();
  readonly disabled = input(false);
  readonly picked = output<string>();

  protected readonly index = computed(() =>
    this.options().findIndex(({ id }) => id === this.value()),
  );
}
