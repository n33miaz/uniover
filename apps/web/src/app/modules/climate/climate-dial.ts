import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  input,
  output,
  viewChild,
} from '@angular/core';
import { degrees, stateLabel } from './climate-labels';
import { baseTarget, fitTarget, type ClimateAbilities, type ClimateUnit } from './climate-types';

/** The arc starts at the bottom left (degrees, clockwise from the right) and leaves a quarter open below. */
const START = 135;
const SWEEP = 270;
const CENTER = 100;
const RADIUS = 84;
/** More marks than this would touch each other. */
const MAX_MARKS = 60;

const onArc = (fraction: number, radius: number) => {
  const angle = ((START + SWEEP * fraction) * Math.PI) / 180;
  return [CENTER + radius * Math.cos(angle), CENTER + radius * Math.sin(angle)].map((n) =>
    n.toFixed(2),
  );
};

/** The degrees a finger at `x`,`y` from the center points at; in the gap below, the nearer end. */
export function valueAt(x: number, y: number, can: ClimateAbilities): number {
  const turned = ((Math.atan2(y, x) * 180) / Math.PI - START + 720) % 360;
  const end = turned > SWEEP + (360 - SWEEP) / 2 ? 0 : 1;
  const fraction = turned > SWEEP ? end : turned / SWEEP;
  return fitTarget(can.min + fraction * (can.max - can.min), can);
}

/**
 * The round dial of a unit: an arc with marks and the degrees inside, turned with the finger or the arrow keys. In fan mode a
 * fan takes the place of the number and there is nothing to turn. `value` and `fraction` are what it draws, which between two
 * units is neither one's; the color comes from `--tone`.
 */
@Component({
  selector: 'app-climate-dial',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (unit().state.power) {
      <span
        class="air"
        aria-hidden="true"
        [attr.data-mode]="unit().state.mode"
        [attr.data-wind]="unit().state.fan"
        ><i></i
      ></span>
    }
    <svg #ring class="ring" viewBox="0 0 200 200" aria-hidden="true">
      <path class="marks" [attr.d]="marks()" />
      <circle class="track" cx="100" cy="100" [attr.r]="radius" pathLength="360" />
      <circle
        class="arc"
        cx="100"
        cy="100"
        [attr.r]="radius"
        pathLength="360"
        [attr.stroke-dasharray]="dash()"
        [class.empty]="fraction() === 0"
      />
      @if (!windOnly()) {
        <circle class="knob" [attr.cx]="knob()[0]" [attr.cy]="knob()[1]" r="8" />
      }
      @if (turns()) {
        <circle
          class="hit"
          cx="100"
          cy="100"
          [attr.r]="radius"
          (pointerdown)="grab($event)"
          (pointermove)="turn($event)"
          (pointerup)="release()"
          (pointercancel)="release()"
        />
      }
    </svg>
    <div class="inside">
      @if (windOnly()) {
        <svg
          class="blades"
          viewBox="0 0 24 24"
          aria-hidden="true"
          [attr.data-wind]="unit().state.fan"
        >
          <path [attr.d]="blades" />
        </svg>
      } @else {
        <div
          class="number"
          role="slider"
          tabindex="0"
          aria-label="Temperatura"
          i18n-aria-label="@@climate.dial.label"
          [attr.aria-valuemin]="unit().can.min"
          [attr.aria-valuemax]="unit().can.max"
          [attr.aria-valuenow]="base()"
          [attr.aria-valuetext]="valueText()"
          [attr.aria-disabled]="turns() ? null : 'true'"
          (keydown)="key($event)"
        >
          {{ value() === null ? '--' : degrees(value()!) + '°' }}
        </div>
      }
      <p class="mode">{{ label() }}</p>
      <ng-content />
    </div>
  `,
  styleUrl: './climate-dial.css',
})
export class ClimateDial {
  readonly unit = input.required<ClimateUnit>();
  readonly value = input.required<number | null>();
  /** How much of the arc is filled, from 0 to 1. */
  readonly fraction = input.required<number>();
  /** The degrees under a finger that is still turning. */
  readonly previewed = output<number>();
  /** The degrees that were chosen. */
  readonly changed = output<number>();
  /** An arrow key asks for one degree more or less than what is chosen now. */
  readonly nudged = output<1 | -1>();

  private readonly ring = viewChild.required<ElementRef<SVGElement>>('ring');
  /** The degrees under the finger, while it holds the dial. */
  private held: number | null = null;

  protected readonly radius = RADIUS;
  protected readonly degrees = degrees;
  protected readonly blades =
    'M12 10.4c-1.6-2.4-1.8-6.9 1-7.4 3-.5 4.3 3.8.8 7.5 M13.6 12c2.4-1.6 6.9-1.8 7.4 1 .5 3-3.8 4.3-7.5.8 M12 13.6c1.6 2.4 1.8 6.9-1 7.4-3 .5-4.3-3.8-.8-7.5 M10.4 12c-2.4 1.6-6.9 1.8-7.4-1-.5-3 3.8-4.3 7.5-.8 M12 10.4a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2z';
  protected readonly label = computed(() => stateLabel(this.unit()));
  protected readonly windOnly = computed(
    () => this.unit().state.power && this.unit().state.mode === 'fan',
  );
  protected readonly turns = computed(() => this.unit().state.power && !this.windOnly());
  protected readonly base = computed(() => baseTarget(this.unit()));
  protected readonly valueText = computed(() =>
    this.unit().state.target === null
      ? $localize`:@@climate.dial.unknown:Não informada`
      : $localize`:@@climate.dial.value:${degrees(this.base())}:degrees: graus`,
  );
  protected readonly dash = computed(() => `${(SWEEP * this.fraction()).toFixed(2)} 360`);
  protected readonly knob = computed(() => onArc(this.fraction(), RADIUS));
  protected readonly marks = computed(() => {
    const { min, max } = this.unit().can;
    const count = Math.min(MAX_MARKS, Math.max(1, Math.round(max - min)));
    return Array.from(
      { length: count + 1 },
      (_, i) => `M${onArc(i / count, 66).join(' ')}L${onArc(i / count, 71).join(' ')}`,
    ).join('');
  });

  protected key(event: KeyboardEvent): void {
    if (!this.turns()) return;
    const { min, max } = this.unit().can;
    switch (event.key) {
      case 'ArrowUp':
      case 'ArrowRight':
        this.nudged.emit(1);
        break;
      case 'ArrowDown':
      case 'ArrowLeft':
        this.nudged.emit(-1);
        break;
      case 'Home':
        this.changed.emit(min);
        break;
      case 'End':
        this.changed.emit(max);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  protected grab(event: PointerEvent): void {
    if (event.button !== 0) return;
    (event.target as Element).setPointerCapture?.(event.pointerId);
    this.held = this.under(event);
    this.previewed.emit(this.held);
  }

  protected turn(event: PointerEvent): void {
    if (this.held === null) return;
    const next = this.under(event);
    const { min, max } = this.unit().can;
    // Through the gap below, the other end is one step away on the screen but not in the room.
    if (next === this.held || Math.abs(next - this.held) > (max - min) / 2) return;
    this.held = next;
    this.previewed.emit(next);
  }

  protected release(): void {
    if (this.held === null) return;
    this.changed.emit(this.held);
    this.held = null;
  }

  private under({ clientX, clientY }: PointerEvent): number {
    const { left, top, width, height } = this.ring().nativeElement.getBoundingClientRect();
    return valueAt(clientX - left - width / 2, clientY - top - height / 2, this.unit().can);
  }
}
