import {
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  afterRenderEffect,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { TvIcon } from '../../../shared/ui/tv-icon';
import type { AddFoundTv } from '../data/tv-add-api';
import { TvAddFlowState } from '../data/tv-add-flow';
import { ADD_KIND_LABELS } from '../data/tv-add-steps';
import { plainName } from '../data/tv-suggestions';

/** Up to this many TVs are cards side by side; more than that are a list. */
export const FOUND_CARDS_MAX = 2;
/** Up to this many TVs are found at a glance; more than that get a field to filter by name. */
export const FOUND_NO_FILTER_MAX = 8;

/** The last row starts to enter at this time at most, however many there are. */
const LAST_ROW_MS = 200;
const ROW_STEP_MS = 30;

/** The row that was touched, with the event of its button. */
export interface FoundTvPick {
  readonly event: Event;
  readonly tv: AddFoundTv;
}

/**
 * The found TVs when they are many: one row for each, scrolling inside the list so the title and the control below it stay
 * in sight. It asks nothing of the network: the filter runs on what is already here.
 */
@Component({
  selector: 'app-tv-found-list',
  imports: [TvIcon],
  templateUrl: './tv-found-list.html',
  styleUrls: [
    '../../../shared/ui/tv-drawing.css',
    '../../../shared/ui/edge-fade.css',
    './tv-found-list.css',
  ],
})
export class TvFoundList {
  protected readonly flow = inject(TvAddFlowState);
  private readonly changes = inject(ChangeDetectorRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  readonly tvs = input.required<readonly AddFoundTv[]>();
  readonly picked = output<FoundTvPick>();

  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');
  private readonly frame = viewChild<ElementRef<HTMLElement>>('frame');
  private readonly rows = viewChild<ElementRef<HTMLElement>>('rows');

  protected readonly filters = computed(() => this.tvs().length > FOUND_NO_FILTER_MAX);
  protected readonly typed = signal('');
  /** Rows that come back while the person types do not enter again. */
  protected readonly entered = signal(false);
  protected readonly matches = computed(() => {
    const wanted = plainName(this.typed());
    return this.tvs().filter((tv) => plainName(this.flow.tvName(tv)).includes(wanted));
  });
  protected readonly chosen = signal<string | null>(null);
  /** There are rows out of sight on each side. */
  protected readonly above = signal(false);
  protected readonly below = signal(false);
  /** Where the rows start, from the top of this list. */
  private start: number | null = null;

  constructor() {
    afterRenderEffect(() => {
      this.matches();
      this.filters();
      this.holdPlace();
      this.measure();
    });
    const sizes =
      typeof ResizeObserver === 'function' ? new ResizeObserver(() => this.measure()) : null;
    afterNextRender(() => sizes?.observe(this.host));
    inject(DestroyRef).onDestroy(() => sizes?.disconnect());
  }

  /** The kind, when the name does not say it already. */
  protected kindOf(tv: AddFoundTv): string | null {
    const kind = ADD_KIND_LABELS[tv.kind];
    return plainName(this.flow.tvName(tv)).includes(plainName(kind)) ? null : kind;
  }

  protected delay(at: number): number {
    return Math.min(at * ROW_STEP_MS, LAST_ROW_MS);
  }

  protected filter(value: string): void {
    this.entered.set(true);
    this.typed.set(value);
    const rows = this.rows()?.nativeElement;
    if (rows) rows.scrollTop = 0;
  }

  protected clear(): void {
    this.filter('');
    this.field()?.nativeElement.focus();
  }

  protected pick(event: Event, tv: AddFoundTv): void {
    // The list leaves in the same turn: the mark and its place are written before the step changes.
    this.chosen.set(tv.id);
    this.host.style.setProperty('--top', `${this.host.offsetTop}px`);
    this.host.style.setProperty('--height', `${this.host.offsetHeight}px`);
    this.changes.detectChanges();
    this.picked.emit({ event, tv });
  }

  protected measure(): void {
    const rows = this.rows()?.nativeElement;
    if (!rows) return;
    this.above.set(rows.scrollTop > 1);
    this.below.set(rows.scrollHeight - rows.clientHeight - rows.scrollTop > 1);
  }

  /** The field that comes with a late TV takes its room from the scroll: no row moves under the finger. */
  private holdPlace(): void {
    const frame = this.frame()?.nativeElement;
    const rows = this.rows()?.nativeElement;
    if (!frame || !rows) return;
    const start = frame.offsetTop - this.host.offsetTop;
    if (this.start !== null && start !== this.start) rows.scrollTop += start - this.start;
    this.start = start;
  }
}
