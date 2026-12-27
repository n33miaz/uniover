import {
  Component,
  DestroyRef,
  ElementRef,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { TvIcon } from '../../shared/ui/tv-icon';
import { NoticeContent, TvNoticeBoard } from './data/tv-notice-board';

/** The last notice stays in the element this long, for the way out (`--dur-base` and a little more). */
const LEAVE_MS = 260;

/**
 * The one notice line of the TV screen: always the same element, in the same place under the header. With the class
 * `in-page` it takes its own room there, which opens and closes with it; without it (a page that has no place for it) it
 * lies over the top of the page. It draws what
 * `TvNoticeBoard` chose; a new notice replaces the content. Over an open panel (a modal `<dialog>`, in the top layer) it
 * goes to the top layer too, as a manual popover: only to be seen, because the page behind a modal is inert and the panel
 * itself speaks to screen readers.
 */
@Component({
  selector: 'app-tv-notice-line',
  imports: [TvIcon],
  templateUrl: './tv-page.notice.html',
  styleUrl: './tv-page.notice.css',
  host: { '[class.open]': 'board.current() !== null && !board.overPanel()' },
})
export class TvNoticeLine {
  protected readonly board = inject(TvNoticeBoard);
  private readonly line = viewChild.required<ElementRef<HTMLElement>>('line');
  /** What is in the element: the current notice or, on the way out, the last one. */
  protected readonly drawn = signal<NoticeContent | null>(null);
  private leaveTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    effect(() => {
      const current = this.board.current();
      clearTimeout(this.leaveTimer);
      if (current) this.drawn.set(current);
      else this.leaveTimer = setTimeout(() => this.drawn.set(null), LEAVE_MS);
    });
    effect(() => {
      const over = this.board.current() !== null && this.board.overPanel();
      const element = this.line().nativeElement;
      // A browser without popovers (and jsdom) keeps the line behind the panel, which still speaks.
      if (typeof element.showPopover !== 'function') return;
      if (over !== element.matches(':popover-open')) element.togglePopover(over);
    });
    inject(DestroyRef).onDestroy(() => clearTimeout(this.leaveTimer));
  }
}
