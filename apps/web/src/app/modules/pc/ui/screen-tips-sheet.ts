import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import {
  closeDialog,
  leaveDialog,
  onDialogBackdropClick,
  restoreDialogFocus,
} from '../../../shared/ui/dialog-motion';
import type { ScreenTip, ScreenTipIcon } from '../data/screen-tips';

/** One drawing per gesture, in the same 24x24 stroke style as the other PC sheets. */
export const SCREEN_TIP_ICONS: Readonly<Record<ScreenTipIcon, string>> = {
  tap: 'M12 12m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0M12 4v2M12 18v2M4 12h2M18 12h2',
  double:
    'M12 12m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0M12 12m-6.5 0a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0 -13 0',
  'two-tap':
    'M8.5 13m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0M15.5 13m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0M8.5 6v2M15.5 6v2',
  hold: 'M12 13m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0M12 4v3M8.5 5.5l1 1.5M15.5 5.5l-1 1.5',
  drag: 'M7 12m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0M11 12h9M16 8l4 4-4 4',
  pinch: 'M4 4l6 6M4 4h4M4 4v4M20 20l-6-6M20 20h-4M20 20v-4',
  // The double tap, between corners that close on it.
  'zoom-reset':
    'M12 12h.01M12 12m-3.25 0a3.25 3.25 0 1 0 6.5 0a3.25 3.25 0 1 0 -6.5 0M7 3v4H3M17 3v4h4M7 21v-4H3M17 21v-4h4',
  scroll: 'M12 4v16M8 8l4-4 4 4M8 16l4 4 4-4',
  move: 'M5 3l14 8-6 2-3 6z',
  pan: 'M12 4v16M4 12h16M9.5 6.5 12 4l2.5 2.5M9.5 17.5 12 20l2.5-2.5M6.5 9.5 4 12l2.5 2.5M17.5 9.5 20 12l-2.5 2.5',
  keyboard: 'M3 7h18v10H3zM7 11h.01M11 11h.01M15 11h.01M7 14h10',
  full: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
};

/**
 * The gestures sheet of the PC screen: rises from the bottom and lists, for the touch mode in use, what each finger
 * gesture does on the PC. Read only: closes by the X, Esc or a tap outside.
 */
@Component({
  selector: 'app-pc-screen-tips-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Escape stops here: it closes the sheet only, not also the full screen of the page behind it.
  host: { '(keydown.escape)': '$event.stopPropagation()' },
  template: `
    <dialog
      #dialog
      class="sheet ui-dialog flat"
      aria-labelledby="pc-screen-tips-title"
      (cancel)="dismiss($event)"
    >
      <span class="grabber" aria-hidden="true"></span>
      <header class="head">
        <h2 id="pc-screen-tips-title" tabindex="-1" i18n="@@pc.screen.tips.title">Gestos</h2>
        <button
          type="button"
          class="icon"
          aria-label="Fechar"
          i18n-aria-label="@@pc.screen.tips.close"
          (click)="dismiss()"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path [attr.d]="'M6 6l12 12M18 6 6 18'" />
          </svg>
        </button>
      </header>
      <ul class="tips">
        @for (tip of tips(); track tip.icon + tip.gesture; let index = $index) {
          <li class="tip" [style.--i]="index">
            <span class="glyph" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <path [attr.d]="icons[tip.icon]" />
              </svg>
            </span>
            <span class="gesture">{{ tip.gesture }}</span>
            <span class="result">{{ tip.result }}</span>
          </li>
        }
      </ul>
    </dialog>
  `,
  styleUrls: [
    './confirm-sheet.css',
    './shortcut-sheet.css',
    './pc-sheet-frame.css',
    './screen-tips-sheet.css',
  ],
})
export class ScreenTipsSheet {
  readonly tips = input.required<readonly ScreenTip[]>();
  readonly closed = output<void>();
  protected readonly icons = SCREEN_TIP_ICONS;

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private opener: Element | null = null;
  private gone = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.gone = true));
    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;
      this.opener = document.activeElement;
      dialog.showModal();
      onDialogBackdropClick(dialog, () => this.dismiss());
      dialog.querySelector<HTMLElement>('h2')?.focus();
    });
  }

  /** Closes the sheet (Esc lands here too; the page takes it out of the DOM). */
  protected dismiss(event?: Event): void {
    event?.preventDefault();
    const dialog = this.dialog().nativeElement;
    leaveDialog(dialog, () => {
      if (this.gone) return;
      closeDialog(dialog);
      restoreDialogFocus(this.opener);
      this.closed.emit();
    });
  }
}
