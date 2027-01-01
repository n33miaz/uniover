import { Component, computed, input } from '@angular/core';
import { Skeleton } from '../../shared/ui/skeleton/skeleton';

/** What is drawn while a screen of the family loads: the same groups and rows, in the same places. */
@Component({
  selector: 'app-family-shape',
  imports: [Skeleton],
  template: `
    @if (screen() === 'home') {
      <span appSkeleton class="button"></span>
    }
    @if (screen() === 'person') {
      <div class="who">
        <span appSkeleton class="face"></span>
        <span appSkeleton class="name"></span>
      </div>
    }
    @if (screen() === 'invite' || screen() === 'person') {
      <div class="part">
        <span class="ui-section-label"><span appSkeleton class="label"></span></span>
        <span appSkeleton class="pill"></span>
      </div>
    }
    <div class="part">
      <span class="ui-section-label"><span appSkeleton class="label"></span></span>
      <div class="ui-group">
        @for (row of rows(); track row) {
          <div class="ui-row">
            <span appSkeleton [class]="screen() === 'home' ? 'face' : 'tile'"></span>
            <span appSkeleton class="line"></span>
          </div>
        }
      </div>
    </div>
  `,
  styles: `
    :host,
    .part {
      display: flex;
      flex-direction: column;
      gap: var(--space-6);
    }
    .part {
      gap: var(--space-2);
    }
    .button,
    .pill {
      height: var(--tap);
      border-radius: var(--radius);
    }
    .pill {
      height: calc(var(--tap) + 10px);
      border-radius: var(--radius-pill);
    }
    .who {
      display: flex;
      align-items: center;
      gap: var(--space-3);
    }
    .face,
    .tile {
      flex: none;
      width: 40px;
      height: 40px;
      border-radius: var(--radius-sm);
    }
    .face {
      border-radius: 50%;
    }
    .name {
      width: 45%;
      height: 24px;
    }
    .line {
      width: 55%;
    }
    /* The line of a title keeps the height of its words: the bar is drawn inside it. */
    .ui-section-label {
      position: relative;
      line-height: 1.2;
    }
    .ui-section-label::before {
      content: '\\00a0';
    }
    .label {
      position: absolute;
      inset: 2px auto 2px var(--space-1);
      width: 84px;
      min-height: 0;
    }
    .ui-group > .ui-row + .ui-row {
      border-top: 1px solid var(--a-line);
    }
  `,
})
export class FamilyShape {
  readonly screen = input.required<'home' | 'invite' | 'family' | 'person'>();
  protected readonly rows = computed(() => (this.screen() === 'home' ? [1, 2] : [1, 2, 3, 4]));
}
