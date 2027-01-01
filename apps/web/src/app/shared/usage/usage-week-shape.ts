import { Component } from '@angular/core';
import { Skeleton } from '../ui/skeleton/skeleton';

/** What is drawn while the time of use loads: the same lines, bars and rows, in the same places. */
@Component({
  selector: 'app-usage-week-shape',
  imports: [Skeleton],
  template: `
    <p class="shown">
      <span class="when"><span appSkeleton></span></span>
      <span class="total"><span appSkeleton></span></span>
    </p>
    <div class="days">
      @for (day of days; track day) {
        <span class="day">
          <span appSkeleton class="bar"></span>
          <span class="short"><span appSkeleton></span></span>
        </span>
      }
    </div>
    <div class="modules">
      @for (row of rows; track row) {
        <div class="module">
          <span appSkeleton class="ui-tile"></span>
          <span class="name"><span appSkeleton></span></span>
        </div>
      }
    </div>
  `,
  styleUrl: './usage-week.css',
  styles: `
    /* A line keeps the height of its words: the bar is drawn inside it. */
    .when,
    .total,
    .short,
    .name {
      position: relative;
    }
    :is(.when, .total, .short, .name)::before {
      content: '\\00a0';
    }
    .ui-skeleton:not(.bar, .ui-tile) {
      position: absolute;
      inset: 2px auto 2px 0;
      width: 72px;
      min-height: 0;
    }
    .total > .ui-skeleton {
      width: 128px;
    }
    .short > .ui-skeleton {
      inset-inline: 25%;
      width: auto;
    }
    .total {
      animation: none;
    }
    .bar {
      min-height: 0;
    }
  `,
})
export class UsageWeekShape {
  protected readonly days = Array.from({ length: 7 }, (_, day) => day);
  /** The TV and the PC: the modules that have a time. */
  protected readonly rows = [1, 2];
}
