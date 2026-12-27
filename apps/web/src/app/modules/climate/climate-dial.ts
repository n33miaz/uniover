import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  input,
  linkedSignal,
  output,
  viewChild,
} from '@angular/core';
import { ClimateIcon } from './climate-icon';
import { degrees, stateLabel } from './climate-labels';
import {
  baseTarget,
  controlOf,
  fitTarget,
  limitsOf,
  type ClimateLimits,
  type ClimateUnit,
} from './climate-types';

/** The arc starts at the bottom left (degrees, clockwise from the right) and leaves a quarter open below; the CSS repeats it. */
const START = 135;
const SWEEP = 270;
const CENTER = 100;
const RADIUS = 84;
/** The degrees a finger at `x`,`y` from the center points at; in the gap below, the nearer end. */
export function valueAt(x: number, y: number, limits: ClimateLimits): number {
  const turned = ((Math.atan2(y, x) * 180) / Math.PI - START + 720) % 360;
  const end = turned > SWEEP + (360 - SWEEP) / 2 ? 0 : 1;
  const fraction = turned > SWEEP ? end : turned / SWEEP;
  return fitTarget(limits.min + fraction * (limits.max - limits.min), limits);
}

/** How full the arc of a unit is, from 0 to 1; empty without degrees to show. */
function fractionOf({ state }: ClimateUnit, limits: ClimateLimits | null): number {
  if (state.target === null || (state.power && state.mode === 'fan')) return 0;
  if (!limits || limits.max <= limits.min) return 0;
  return Math.min(1, Math.max(0, (state.target - limits.min) / (limits.max - limits.min)));
}

/**
 * The ring of a unit, the twin of the directional ring of the TV: the same border, disc and light on entry. Inside it an arc
 * and the degrees, turned with the finger or the arrow keys. In fan mode a fan takes the place of the number and there is
 * nothing to turn. A mode without limits shows the number, which nobody can turn, below the fan when it is the fan mode.
 * `--turn` is how full the arc is: the two halves of the arc and the knob only rotate by it (`climate-dial.css`).
 */
@Component({
  selector: 'app-climate-dial',
  imports: [ClimateIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[style.--turn]': 'fraction()', '[class.held]': 'held() !== null' },
  template: `
    <div #ring class="ring" [class.off]="!unit().state.power">
      <!-- Another unit is another light: it goes round once. -->
      @for (id of [unit().id]; track id) {
        <span class="rim ui-sweep sweep" aria-hidden="true"></span>
      }
      <span class="plate"></span>
      <svg viewBox="0 0 200 200" aria-hidden="true">
        <circle class="track" cx="100" cy="100" [attr.r]="radius" pathLength="360" />
      </svg>
      @for (half of ['first', 'second']; track half) {
        <svg class="half" [class]="half" viewBox="0 0 200 200" aria-hidden="true">
          <circle class="arc" cx="100" cy="100" [attr.r]="radius" pathLength="360" />
        </svg>
      }
      <svg viewBox="0 0 200 200" aria-hidden="true">
        @if (limits() && !fan()) {
          <circle class="start" [attr.cx]="center + radius" cy="100" r="4" />
          <circle class="knob" [attr.cx]="center + radius" cy="100" r="8" />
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
        @if (fan()) {
          <app-climate-icon class="fan" [class.small]="!limits()" [mode]="'fan'" />
        }
        @if (!limits()) {
          <div class="number">
            @for (text of [shown()]; track text) {
              <span [attr.data-move]="move()">{{ text }}</span>
            }
          </div>
        } @else if (!fan()) {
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
            @for (text of [shown()]; track text) {
              <span [attr.data-move]="move()">{{ text }}</span>
            }
          </div>
        }
        <p class="mode">{{ label() }}</p>
        @if (blocked(); as reason) {
          <p class="why">{{ reason }}</p>
        }
      </div>
    </div>
  `,
  styleUrl: './climate-dial.css',
})
export class ClimateDial {
  readonly unit = input.required<ClimateUnit>();
  /** The degrees under a finger that is still turning. */
  readonly previewed = output<number>();
  /** The degrees that were chosen. */
  readonly changed = output<number>();
  /** An arrow key asks for one degree more or less than what is chosen now. */
  readonly nudged = output<1 | -1>();

  private readonly ring = viewChild.required<ElementRef<HTMLElement>>('ring');
  protected readonly radius = RADIUS;
  protected readonly center = CENTER;
  protected readonly label = computed(() => stateLabel(this.unit()));
  /** Why the degrees do not change now. */
  protected readonly blocked = computed(() => controlOf(this.unit(), 'target')?.blocked);
  protected readonly limits = computed(() => limitsOf(this.unit()));
  protected readonly fraction = computed(() => fractionOf(this.unit(), this.limits()));
  /** The number of the ring; a unit that does not tell its target, nor takes one, shows the air of its room. */
  private readonly value = computed(() => {
    const { target, current } = this.unit().state;
    return target ?? (this.limits() ? null : current);
  });
  /** The side a new number comes in from: below when it grows, above when it falls. */
  protected readonly move = linkedSignal<number | null, 'up' | 'down' | null>({
    source: this.value,
    computation: (now, before) => {
      if (now === null || before === undefined || before.source === null) return null;
      return now > before.source ? 'up' : 'down';
    },
  });
  protected readonly shown = computed(() => {
    const value = this.value();
    return value === null ? '--' : `${degrees(value)}°`;
  });
  protected readonly fan = computed(
    () => this.unit().state.power && this.unit().state.mode === 'fan',
  );
  protected readonly turns = computed(
    () => this.unit().state.power && !this.fan() && !!this.limits(),
  );
  /** The degrees under the finger, while it holds the dial; none when the dial can no longer turn. */
  protected readonly held = linkedSignal<boolean, number | null>({
    source: this.turns,
    computation: () => null,
  });
  protected readonly base = computed(() => {
    const limits = this.limits();
    return limits && baseTarget(this.unit(), limits);
  });
  protected readonly valueText = computed(() => {
    const { target } = this.unit().state;
    return target === null
      ? $localize`:@@climate.dial.unknown:Não informada`
      : $localize`:@@climate.dial.value:${degrees(target)}:degrees: graus`;
  });
  protected key(event: KeyboardEvent): void {
    const limits = this.limits();
    if (!limits || !this.turns()) return;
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
        this.changed.emit(limits.min);
        break;
      case 'End':
        this.changed.emit(limits.max);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  protected grab(event: PointerEvent): void {
    const limits = this.limits();
    if (!limits || event.button !== 0) return;
    (event.target as Element).setPointerCapture?.(event.pointerId);
    const value = this.under(event, limits);
    this.held.set(value);
    this.previewed.emit(value);
  }

  protected turn(event: PointerEvent): void {
    const limits = this.limits();
    const held = this.held();
    if (!limits || held === null) return;
    const next = this.under(event, limits);
    // Through the gap below, the other end is one step away on the screen but not in the room.
    if (next === held || Math.abs(next - held) > (limits.max - limits.min) / 2) return;
    this.held.set(next);
    this.previewed.emit(next);
  }

  protected release(): void {
    const held = this.held();
    if (held === null) return;
    this.changed.emit(held);
    this.held.set(null);
  }

  private under({ clientX, clientY }: PointerEvent, limits: ClimateLimits): number {
    const { left, top, width, height } = this.ring().nativeElement.getBoundingClientRect();
    return valueAt(clientX - left - width / 2, clientY - top - height / 2, limits);
  }
}
