import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  model,
  viewChild,
} from '@angular/core';
import { clockTime } from '../../shared/ui/power-schedule';
import { PrefersReducedMotion } from '../../shared/ui/prefers-reduced-motion';
import { ClimateIcon } from './climate-icon';
import { degrees, stateLabel } from './climate-labels';
import { offAt, type ClimateUnit } from './climate-types';

/** The row of units that slides with the finger. `position` is where it is: 0 is the first card, 0.5 halfway to the next. */
@Component({
  selector: 'app-climate-cards',
  imports: [ClimateIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div #row class="cards" [class.single]="units().length === 1" (scroll)="slide()">
      @for (card of cards(); track card.unit.id; let i = $index) {
        <button
          type="button"
          class="card ui-card"
          [attr.data-mode]="card.unit.online && card.unit.state.power ? card.unit.state.mode : null"
          [attr.aria-current]="i === selected() ? 'true' : null"
          (click)="show(i)"
        >
          <app-climate-icon [mode]="card.unit.state.mode" />
          <span class="text">
            <span class="name">{{ card.unit.name }} </span>
            <span class="sub">{{ card.label }} </span>
            @if (card.off; as off) {
              <span class="sub" i18n="@@climate.card.off-at">desliga às {{ off }} </span>
            }
          </span>
          @if (card.unit.online && card.unit.state.target !== null) {
            <span class="degrees">{{ degrees(card.unit.state.target) }}°</span>
          }
        </button>
      }
    </div>
    @if (units().length > 1) {
      <div class="dots" aria-hidden="true">
        @for (unit of units(); track unit.id; let i = $index) {
          <span class="dot" [class.on]="i === selected()"></span>
        }
      </div>
    }
  `,
  styleUrl: './climate-cards.css',
})
export class ClimateCards {
  readonly units = input.required<readonly ClimateUnit[]>();
  /** The time now, for the timers. */
  readonly now = input.required<number>();
  readonly position = model.required<number>();

  private readonly row = viewChild.required<ElementRef<HTMLElement>>('row');
  private readonly motion = inject(PrefersReducedMotion);
  protected readonly degrees = degrees;
  protected readonly selected = computed(() => Math.round(this.position()));
  protected readonly cards = computed(() =>
    this.units().map((unit) => {
      const off = unit.online ? offAt(unit, this.now()) : null;
      return { unit, label: stateLabel(unit), off: off && clockTime(off) };
    }),
  );

  protected slide(): void {
    const width = this.cardWidth();
    // A card at rest may be a fraction of a pixel away from its place.
    if (width > 0)
      this.position.set(Math.round((this.row().nativeElement.scrollLeft / width) * 100) / 100);
  }

  protected show(index: number): void {
    const width = this.cardWidth();
    if (width === 0) return;
    this.row().nativeElement.scrollTo({
      left: index * width,
      behavior: this.motion.reduced() ? 'auto' : 'smooth',
    });
  }

  /** From the start of a card to the start of the next one. */
  private cardWidth(): number {
    const [first, second] = this.row().nativeElement.querySelectorAll<HTMLElement>('.card');
    return second ? second.offsetLeft - first.offsetLeft : 0;
  }
}
