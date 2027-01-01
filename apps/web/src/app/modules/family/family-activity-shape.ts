import { Component } from '@angular/core';
import { Skeleton } from '../../shared/ui/skeleton/skeleton';
import { ONLY_YOURS } from './family-activity-words';

/** What is drawn while the activities load: three lines, the button and the last words, in the same places. */
@Component({
  selector: 'app-family-activity-shape',
  imports: [Skeleton],
  template: `
    <div class="ui-group">
      @for (row of [1, 2, 3]; track row) {
        <div class="ui-row">
          <span class="ui-row-text">
            <span class="ui-row-title"><span appSkeleton></span></span>
            <span class="ui-row-sub"><span appSkeleton></span></span>
          </span>
        </div>
      }
    </div>
    <span appSkeleton class="button"></span>
    <span class="hint">
      <span class="said">{{ onlyYours }}</span>
      <span appSkeleton></span>
    </span>
  `,
  styleUrl: './family.css',
  styles: `
    :host {
      gap: var(--space-2);
      max-width: none;
      margin: 0;
    }
    .ui-group > .ui-row + .ui-row {
      border-top: 1px solid var(--a-line);
    }
    .button {
      height: var(--tap);
      border-radius: var(--radius);
    }
    /* A line keeps the height of its words: the bar is drawn inside it. */
    .ui-row-title,
    .ui-row-sub,
    .hint {
      position: relative;
    }
    :is(.ui-row-title, .ui-row-sub)::before {
      content: '\\00a0';
    }
    /* The real words, unseen: with a wide font they take two lines, and the wait has to take them too. */
    .said {
      visibility: hidden;
    }
    .ui-skeleton:not(.button) {
      position: absolute;
      inset: 2px auto 2px 0;
      width: 60%;
      min-height: 0;
    }
    .ui-row-sub > .ui-skeleton:not(.button) {
      width: 30%;
    }
  `,
})
export class FamilyActivityShape {
  protected readonly onlyYours = ONLY_YOURS;
}
