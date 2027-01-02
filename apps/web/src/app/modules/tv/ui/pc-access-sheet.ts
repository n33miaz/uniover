import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {
  closeDialog,
  leaveDialog,
  onDialogBackdropClick,
  restoreDialogFocus,
} from '../../../shared/ui/dialog-motion';
import { TvScene } from '../../../shared/ui/tv-scene';
import type { AddPc } from '../data/tv-add-api';
import { foundTvLabels } from '../data/tv-add-steps';
import { tvShortName } from '../data/tv-name';
import { DELIVERY_MS, TvPhoneAccess } from '../data/tv-phone-access';
import { accessStuckText, accessViews } from '../data/tv-phone-access-texts';
import { TvPrefs } from '../data/tv-prefs';
import { TvSelection } from '../data/tv-selection';
import type { TvSummary } from '../data/tv-types';

/** How often the time left of the code is measured. */
const TICK_MS = 1000;

/**
 * "Usar Também pelo PC": the steps of `TvPhoneAccess`, one at a time. Closing the sheet only gives up what was not sent yet.
 */
@Component({
  selector: 'app-tv-pc-access-sheet',
  imports: [NgTemplateOutlet, TvScene],
  templateUrl: './pc-access-sheet.html',
  styleUrls: [
    '../../../shared/ui/tv-drawing.css',
    './tv-cards.css',
    '../../../shared/ui/scene-sheet.css',
    './pair-sheet.css',
  ],
})
export class PcAccessSheet {
  protected readonly access = inject(TvPhoneAccess);
  private readonly prefs = inject(TvPrefs);
  private readonly selection = inject(TvSelection);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private opener: Element | null = null;

  readonly tv = input.required<TvSummary>();
  /** The PCs that may get the permission. */
  readonly pcs = input.required<readonly AddPc[]>();
  /** The person already asked to type the code that a PC shows. */
  readonly typing = input(false);
  readonly closed = output<void>();

  private readonly views = computed(() => accessViews(this.access.names()));
  protected readonly allViews = computed(() => Object.values(this.views()));
  protected readonly view = computed(() => this.views()[this.access.phase()]);
  protected readonly busy = computed(
    () => ['leave', 'wait'].includes(this.view().main) && !this.cards(),
  );
  protected readonly problem = computed(
    () => this.access.phase().includes(':') && this.view().main !== 'ready',
  );
  protected readonly stuck = computed(() =>
    this.access.stuck() && this.problem() ? accessStuckText(this.access.names()) : '',
  );
  /** What the person chooses from: the PC, or which of the TVs it found is this one. */
  protected readonly cards = computed(() => {
    const phase = this.access.phase();
    if (phase === 'choose') {
      return this.pcs().map((pc) => ({
        id: pc.slug,
        name: pc.name,
        choose: () => this.access.give(pc),
      }));
    }
    if (phase !== 'which') return null;
    const names = foundTvLabels(this.access.found());
    return this.access.found().map((tv) => ({
      id: tv.id,
      name: names.get(tv.id),
      choose: () => this.access.answer(tv),
    }));
  });
  protected readonly name = computed(
    () =>
      this.prefs.nameOf(this.tv()) || tvShortName(this.tv(), this.selection.tvs() ?? [this.tv()]),
  );
  /** How much of the time of the code is left, from 1 to 0. */
  protected readonly left = signal(1);

  constructor() {
    inject(DestroyRef).onDestroy(() => this.access.leave());
    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;
      this.opener = document.activeElement;
      dialog.showModal();
      onDialogBackdropClick(dialog, () => this.leave());
      this.access.open(this.tv(), this.pcs());
      if (this.typing() && this.access.phase() === 'code') this.access.answer(true);
    });
    effect((onCleanup) => {
      const until = this.view().scene === 'code' ? this.access.codeUntil() : null;
      const measure = () =>
        this.left.set(until === null ? 1 : Math.max(0, (until - Date.now()) / DELIVERY_MS));
      measure();
      if (until === null) return;
      const ticker = setInterval(measure, TICK_MS);
      onCleanup(() => clearInterval(ticker));
    });
    afterRenderEffect(() => {
      this.access.phase();
      const dialog = this.dialog().nativeElement;
      const at = document.activeElement;
      // Only who lost the focus with the phase before gets it back.
      if (!dialog.open || (at !== dialog && dialog.contains(at))) return;
      const main = dialog.querySelector<HTMLElement>('.footer .primary');
      (main ?? dialog.querySelector<HTMLElement>('.footer button'))?.focus();
    });
  }

  protected leave(event?: Event): void {
    event?.preventDefault();
    const dialog = this.dialog().nativeElement;
    this.access.leave();
    leaveDialog(dialog, () => {
      closeDialog(dialog);
      restoreDialogFocus(this.opener);
      this.closed.emit();
    });
  }
}
