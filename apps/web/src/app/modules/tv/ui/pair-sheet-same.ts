import {
  Component,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import { closeDialog, leaveDialog, restoreDialogFocus } from '../../../shared/ui/dialog-motion';
import { tvShortName } from '../data/tv-name';
import { TvPrefs } from '../data/tv-prefs';
import { TvSelection } from '../data/tv-selection';
import type { TvSummary } from '../data/tv-types';

/**
 * "É a mesma TV?": the account already has the TV this phone paired, or one that says it is the same device. Only the
 * person decides. Closing the sheet is no answer.
 */
@Component({
  selector: 'app-tv-pair-same-sheet',
  templateUrl: './pair-sheet-same.html',
  styleUrls: ['../../../shared/ui/tv-drawing.css', './tv-cards.css', './pair-sheet.css'],
})
export class PairSameSheet {
  private readonly prefs = inject(TvPrefs);
  private readonly selection = inject(TvSelection);

  /** The TV of the account. */
  readonly tv = input.required<TvSummary>();
  readonly answered = output<'same' | 'other' | null>();

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private opener: Element | null = null;

  /** As the list of TVs shows it. */
  protected readonly name = computed(
    () =>
      this.prefs.nameOf(this.tv()) || tvShortName(this.tv(), this.selection.tvs() ?? [this.tv()]),
  );

  constructor() {
    afterNextRender(() => {
      this.opener = document.activeElement;
      this.dialog().nativeElement.showModal();
    });
  }

  protected choose(answer: 'same' | 'other' | null, event?: Event): void {
    event?.preventDefault();
    const dialog = this.dialog().nativeElement;
    leaveDialog(dialog, () => {
      closeDialog(dialog);
      restoreDialogFocus(this.opener);
      this.answered.emit(answer);
    });
  }
}
