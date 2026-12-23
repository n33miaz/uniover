import { DOCUMENT } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  afterRenderEffect,
  computed,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { closeDialog, leaveDialog, restoreDialogFocus } from '../dialog-motion';
import { PrefersReducedMotion } from '../prefers-reduced-motion';
import { OpenTour, TourService } from './tour.service';

/** How often the ring checks that its control has not moved (rotation, a notice that pushes the screen). */
const FOLLOW_MS = 250;
/** Space between the control and the ring, and between the ring and the edge of the screen. */
const RING_GAP = 6;
const EDGE = 4;

interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  /** Room left under the ring. */
  readonly below: number;
}

/**
 * One step of a tour: the screen dims, a ring marks the control and a card beside it explains it. It is a modal `<dialog>`,
 * so the screen behind is inert and Esc works. Nothing advances by itself and no gesture is asked for.
 */
@Component({
  selector: 'app-tour-card',
  templateUrl: './tour-card.html',
  styleUrl: './tour-card.css',
  // A tap outside the card lands on the <dialog> itself, which fills the screen; its keyboard equivalent is Esc.
  host: {
    '(pointerdown)': 'pressedOutside = isOutside($event)',
    '(click)': 'onClick($event)',
    '(keydown)': 'onKey($event)',
  },
})
export class TourCard {
  readonly open = input.required<OpenTour>();

  protected readonly tours = inject(TourService);
  protected readonly motion = inject(PrefersReducedMotion);
  private readonly win = inject(DOCUMENT).defaultView!;
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  protected readonly step = computed(() => this.open().steps[this.tours.index()]);
  protected readonly last = computed(() => this.tours.index() === this.open().steps.length - 1);
  /** Where the ring goes; `null` centres the card. */
  protected readonly box = signal<Box | null>(null, {
    equal: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  /** The card goes to the side of the control with more room, in line with it. */
  protected readonly place = computed(() => {
    const box = this.box();
    if (!box) return null;
    const mid = `${box.x + box.w / 2}px`;
    return box.below >= box.y
      ? { side: 'below', at: `${box.y + box.h}px`, mid }
      : { side: 'above', at: `${box.below + box.h}px`, mid };
  });
  protected pressedOutside = false;

  constructor() {
    afterRenderEffect(() => {
      const step = this.step();
      const heading = this.heading()?.nativeElement;
      untracked(() => {
        const dialog = this.dialog().nativeElement;
        if (!dialog.open) dialog.showModal();
        this.tours.anchorOf(step)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        this.measure();
        heading?.focus({ preventScroll: true });
      });
    });
    const follow = setInterval(() => this.measure(), FOLLOW_MS);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(follow);
      closeDialog(this.dialog().nativeElement);
      restoreDialogFocus(this.open().opener);
    });
  }

  protected next(): void {
    if (!this.tours.next()) this.end();
  }

  /** Seen: the mark is written at once and the card leaves. */
  protected end(event?: Event): void {
    event?.preventDefault();
    this.tours.markDone();
    leaveDialog(this.dialog().nativeElement, () => this.tours.close());
  }

  protected isOutside(event: Event): boolean {
    return event.target === this.dialog().nativeElement;
  }

  protected onClick(event: Event): void {
    if (this.pressedOutside && this.isOutside(event)) this.end();
    this.pressedOutside = false;
  }

  /** Enter and Space go on from the title, which has the focus; on a button they press that button. */
  protected onKey(event: KeyboardEvent): void {
    if ((event.key !== 'Enter' && event.key !== ' ') || event.repeat) return;
    if ((event.target as Element).closest('button')) return;
    event.preventDefault();
    this.next();
  }

  private measure(): void {
    const rect = this.tours.anchorOf(this.step())?.getBoundingClientRect();
    if (!rect) {
      this.box.set(null);
      return;
    }
    const x = Math.max(EDGE, rect.left - RING_GAP);
    const y = Math.max(EDGE, rect.top - RING_GAP);
    const right = Math.min(this.win.innerWidth - EDGE, rect.right + RING_GAP);
    const bottom = Math.min(this.win.innerHeight - EDGE, rect.bottom + RING_GAP);
    this.box.set({ x, y, w: right - x, h: bottom - y, below: this.win.innerHeight - bottom });
  }
}
