import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  input,
  signal,
} from '@angular/core';
import { Skeleton } from '../../../shared/ui/skeleton/skeleton';
import { PC_KEY_LOOK, type PcBottomKey } from './pc-bottom-keys';

/**
 * The remote while the first answer has not arrived: the same boxes as the mouse screen (switch, pad with its settings
 * button, bottom keys), so nothing moves when it comes. The shapes stand still, as on the TV remote, and the TV ring's
 * light laps the border of the pad; with reduced motion the light stands still too.
 */
@Component({
  selector: 'app-pc-loading',
  imports: [Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-busy': 'true' },
  template: `
    @if (withSwitch()) {
      <span appSkeleton class="switch"></span>
    }
    <span class="pad" aria-hidden="true">
      <span appSkeleton class="surface"></span>
      <span class="edge"
        ><span
          class="ui-sweep sweep-still"
          [class.sweep]="!resting()"
          (animationend)="lap($event)"
        ></span
      ></span>
      <span class="settings"></span>
    </span>
    @if (keys().length > 0) {
      <span class="keys" aria-hidden="true">
        @for (key of keys(); track key) {
          <span class="key">
            <span appSkeleton class="round"></span>
            <!-- The real word, unseen, gives each shape the width its key will have. -->
            <span appSkeleton class="word">{{ look[key].label }}</span>
          </span>
        }
      </span>
    }
  `,
  styleUrl: './pc-loading.css',
})
export class PcLoading {
  readonly withSwitch = input(true);
  readonly keys = input.required<readonly PcBottomKey[]>();
  /** The rest between two laps of the light, in milliseconds. */
  readonly sweepGapMs = input(400);

  protected readonly look = PC_KEY_LOOK;
  protected readonly resting = signal(false);
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  /** One lap ended (its fade is the last animation): the class comes off for a moment, so the next lap starts again. */
  protected lap(event: AnimationEvent): void {
    if (!event.animationName.endsWith('ring-sweep-out')) return;
    this.resting.set(true);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.resting.set(false), this.sweepGapMs());
  }
}
