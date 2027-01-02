import { Component, computed, input } from '@angular/core';
import { Skeleton } from '../../shared/ui/skeleton/skeleton';
import { UsageWeekShape } from '../../shared/usage/usage-week-shape';
import { FamilyActivityShape } from './family-activity-shape';

/** A person, a thing with its tile, one that also says what comes later, or a row that opens a list and has no tile. */
type Row = 'face' | 'tile' | 'later' | 'one';

const PEOPLE: readonly Row[] = ['face', 'face', 'face'];
/** The TVs and the PCs, each with its list to choose from, the air and the shopping list. */
const THINGS: readonly Row[] = ['tile', 'one', 'tile', 'one', 'later', 'tile'];

/** What is drawn while a screen of the family loads: the same groups and rows, in the same places. */
@Component({
  selector: 'app-family-shape',
  imports: [FamilyActivityShape, Skeleton, UsageWeekShape],
  template: `
    @if (screen() === 'home') {
      <span appSkeleton class="button"></span>
    }
    @if (screen() === 'person') {
      <div class="who">
        <span appSkeleton class="face"></span>
        <span appSkeleton class="name"></span>
      </div>
      <div class="part">
        <span class="ui-section-label"><span appSkeleton class="label"></span></span>
        <div class="use ui-card"><app-usage-week-shape /></div>
      </div>
      <div class="part">
        <span class="ui-section-label"><span appSkeleton class="label"></span></span>
        <app-family-activity-shape />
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
        @for (row of rows(); track $index) {
          <div class="ui-row" [class.one]="row === 'one'">
            @if (row !== 'one') {
              <span appSkeleton [class]="row === 'face' ? 'face' : 'tile'"></span>
            }
            @if (row === 'later') {
              <span class="ui-row-text">
                <span class="ui-row-title words"><span appSkeleton class="bar"></span></span>
                <span class="ui-row-sub words"><span appSkeleton class="bar"></span></span>
              </span>
            } @else {
              <span appSkeleton class="line"></span>
            }
          </div>
        }
      </div>
    </div>
    @if (screen() === 'home') {
      <div class="ui-group">
        <div class="ui-row"><span appSkeleton class="line"></span></div>
      </div>
    }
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
    .use {
      padding: var(--space-4);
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
    /* What is inside a module starts where its name starts. */
    .one {
      padding-left: calc(var(--space-4) + 40px + var(--space-3));
    }
    /* A line keeps the height of its words: the bar is drawn inside it. */
    .words,
    .ui-section-label {
      position: relative;
    }
    .ui-section-label {
      line-height: 1.2;
    }
    .words::before,
    .ui-section-label::before {
      content: '\\00a0';
    }
    .label {
      position: absolute;
      inset: 2px auto 2px var(--space-1);
      width: 84px;
      min-height: 0;
    }
    .bar {
      position: absolute;
      inset: 2px 45% 2px 0;
      min-height: 0;
    }
    .ui-group > .ui-row + .ui-row {
      border-top: 1px solid var(--a-line);
    }
  `,
})
export class FamilyShape {
  readonly screen = input.required<'home' | 'invite' | 'family' | 'person'>();
  protected readonly rows = computed(() => (this.screen() === 'home' ? PEOPLE : THINGS));
}
