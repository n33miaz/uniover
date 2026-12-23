import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { InstallHintService } from '../../../core/pwa/install-hint.service';
import { PwaUpdateService } from '../../../core/pwa/pwa-update.service';
import { AccountScope } from '../../../core/session/account-scope';
import { SessionState } from '../../../core/session/session-state';
import { TvPermissionService } from '../../../core/tv-permission/tv-permission.service';
import { TourMarks } from './tour-marks';
import { TOUR_CONFIG, Tour, TourStep } from './tour-step';

/** Between two tries of a tour the person asked for: the sheet it was asked from is leaving. */
const REQUEST_RETRY_MS = 100;

/** The tour on the screen, with the steps that had a control to point at when it opened. */
export interface OpenTour {
  readonly tour: Tour;
  readonly account: string;
  readonly steps: readonly TourStep[];
  /** Who had the focus, to give it back. */
  readonly opener: Element | null;
}

/**
 * Which tour is on the screen, and when it may be. A tour opens by itself once per account and device, on the first visit
 * to a ready screen, and only after the other first-run screens (name question, TV permission, install hint): if one of
 * them shows during a visit, the tour waits for the next one. The mark is written before the tour opens, so a reload in the
 * middle never repeats it.
 */
@Injectable({ providedIn: 'root' })
export class TourService {
  private readonly doc = inject(DOCUMENT);
  private readonly config = inject(TOUR_CONFIG);
  private readonly marks = inject(TourMarks);
  private readonly account = inject(AccountScope).id;
  private readonly session = inject(SessionState);
  private readonly permission = inject(TvPermissionService);
  private readonly hint = inject(InstallHintService);
  private readonly update = inject(PwaUpdateService);

  private readonly visiting = signal<Tour | null>(null);
  private readonly requested = signal(false);
  private readonly _open = signal<OpenTour | null>(null);
  private readonly _index = signal(0);
  readonly open = this._open.asReadonly();
  readonly index = this._index.asReadonly();

  /** Something that goes before any tour is on the screen. */
  private readonly interrupted = computed(
    () =>
      this.session.needsWelcome() ||
      this.permission.current() !== null ||
      this.hint.sheet() !== null ||
      this.update.applyingUpdate(),
  );
  /** This visit already had another first-run screen. */
  private yielded = false;
  /** The area whose tour was asked for from outside it. */
  private awaited: string | null = null;
  /** A finger is on the screen: a live gesture is never cut. */
  private pressing = false;

  constructor() {
    const down = () => (this.pressing = true);
    const up = () => (this.pressing = false);
    this.doc.addEventListener('pointerdown', down, true);
    this.doc.addEventListener('pointerup', up, true);
    this.doc.addEventListener('pointercancel', up, true);
    inject(DestroyRef).onDestroy(() => {
      this.doc.removeEventListener('pointerdown', down, true);
      this.doc.removeEventListener('pointerup', up, true);
      this.doc.removeEventListener('pointercancel', up, true);
    });

    effect(() => {
      if (!this.interrupted()) return;
      this.yielded = true;
      untracked(() => this.close());
    });
    effect(() => {
      this.account();
      untracked(() => this.close());
    });
    effect((onCleanup) => {
      const tour = this.visiting();
      const account = this.account();
      const asked = this.requested();
      if (!this.config.enabled || tour === null || account === null) return;
      let timer: ReturnType<typeof setTimeout>;
      const arm = () =>
        (timer = setTimeout(attempt, asked ? REQUEST_RETRY_MS : this.config.delayMs));
      const attempt = () => {
        if (!asked && !this.mayOpenAlone(tour, account)) return;
        if (this.busy(tour, asked) || !this.show(tour, account, asked)) arm();
      };
      arm();
      onCleanup(() => clearTimeout(timer));
    });
  }

  /** The person is in the area of `tour` (`null`: in one without a tour). */
  visit(tour: Tour | null): void {
    if (tour === untracked(this.visiting)) return;
    this.close();
    this.requested.set(false);
    this.yielded = untracked(this.interrupted);
    this.visiting.set(tour);
  }

  /** "Ver o Tour": opens as soon as no sheet is in the way, whatever the marks say. */
  request(tour: Tour): void {
    this.visit(tour);
    this.requested.set(true);
  }

  /** Opens the tour of `area` as soon as the person gets there; going anywhere else first drops the request. */
  requestIn(area: string): void {
    this.awaited = area;
  }

  /** The person got to `area`: whether its tour was asked for on the way. */
  arrive(area: string): boolean {
    const asked = this.awaited === area;
    this.awaited = null;
    return asked;
  }

  /** There is something to show now. */
  available(tour: Tour): boolean {
    return this.config.enabled && this.stepsOf(tour).length > 0;
  }

  /** The account has not seen this tour to its end. */
  unfinished(tour: Tour): boolean {
    const account = this.account();
    return account !== null && !this.marks.read(account, tour.id)?.doneAt;
  }

  /** Goes to the next step; `false` on the last one. */
  next(): boolean {
    if (this._index() >= (this._open()?.steps.length ?? 0) - 1) return false;
    this._index.update((index) => index + 1);
    return true;
  }

  back(): void {
    this._index.update((index) => Math.max(0, index - 1));
  }

  /** The person ended the tour: the last step, "Pular", Esc or a tap outside. */
  markDone(): void {
    const open = this._open();
    if (open) this.marks.done(open.account, open.tour.id);
  }

  close(): void {
    this._open.set(null);
  }

  /** The control a step points at, if it is drawn. */
  anchorOf(step: TourStep): Element | null {
    const anchor = step.anchor ? this.doc.querySelector(step.anchor) : null;
    const box = anchor?.getBoundingClientRect();
    return box && box.width > 0 && box.height > 0 ? anchor : null;
  }

  private stepsOf(tour: Tour): readonly TourStep[] {
    return tour.steps
      .filter((step) => !step.anchor || this.anchorOf(step) !== null)
      .slice(0, this.config.maxSteps);
  }

  private mayOpenAlone(tour: Tour, account: string): boolean {
    return (
      this.config.autoOpen &&
      tour.autoOpen !== false &&
      !this.yielded &&
      this.marks.read(account, tour.id) === null
    );
  }

  private busy(tour: Tour, asked: boolean): boolean {
    return (
      this.doc.visibilityState !== 'visible' ||
      this.pressing ||
      this.interrupted() ||
      (!asked && this.hint.autoOpenAllowed()) ||
      this.doc.querySelector(tour.ready) === null ||
      this.doc.querySelector('dialog[open]') !== null
    );
  }

  /** `false` when there is nothing to point at yet. */
  private show(tour: Tour, account: string, asked: boolean): boolean {
    const steps = this.stepsOf(tour);
    if (steps.length === 0) return false;
    // A device that cannot keep the mark would show the tour on every visit: there it opens only when asked.
    if (!this.marks.start(account, tour.id) && !asked) return true;
    this.requested.set(false);
    this._index.set(0);
    this._open.set({ tour, account, steps, opener: this.doc.activeElement });
    return true;
  }
}
