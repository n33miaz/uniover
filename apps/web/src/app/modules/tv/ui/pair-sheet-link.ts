import { Component, ElementRef, afterNextRender, input, output, viewChild } from '@angular/core';
import { closeDialog, leaveDialog, restoreDialogFocus } from '../../../shared/ui/dialog-motion';
import { tvShortName } from '../data/tv-name';
import type { TvSummary } from '../data/tv-types';

/**
 * "É uma destas TVs?": the end of a pairing made by the phone. The account may already have this TV through a PC, and
 * only the person can tell; a name alone never joins two TVs. Closing the sheet answers "none".
 */
@Component({
  selector: 'app-tv-pair-link-sheet',
  templateUrl: './pair-sheet-link.html',
  styleUrls: ['../../../shared/ui/tv-drawing.css', './tv-cards.css', './pair-sheet.css'],
})
export class PairLinkSheet {
  readonly tvs = input.required<readonly TvSummary[]>();
  /** The id of the chosen TV, or `null`. */
  readonly answered = output<string | null>();

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private opener: Element | null = null;

  constructor() {
    afterNextRender(() => {
      this.opener = document.activeElement;
      this.dialog().nativeElement.showModal();
    });
  }

  protected nameOf(tv: TvSummary): string {
    return tvShortName(tv, this.tvs());
  }

  protected choose(tvId: string | null, event?: Event): void {
    event?.preventDefault();
    const dialog = this.dialog().nativeElement;
    leaveDialog(dialog, () => {
      closeDialog(dialog);
      restoreDialogFocus(this.opener);
      this.answered.emit(tvId);
    });
  }
}
