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

/**
 * A bottom sheet for the PC remote (power, menu, media, clipboard): rises from the bottom and goes back down with Esc, a
 * tap outside or `close()`. The heading names the dialog for screen readers; `showHeading` decides whether it is also shown
 * (it then takes the first focus, so no button looks switched on and no field opens the phone keyboard).
 */
@Component({
  selector: 'app-pc-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dialog
      #dialog
      class="sheet ui-dialog flat"
      [attr.aria-label]="heading()"
      (cancel)="dismiss($event)"
    >
      <span class="grabber" aria-hidden="true"></span>
      @if (showHeading()) {
        <h2 #title tabindex="-1">{{ heading() }}</h2>
      }
      <ng-content />
    </dialog>
  `,
  styles: `
    /* The shared sheet (shared/ui/sheet.css), closer to the top because of the grabber; the content brings its own gaps. */
    .sheet {
      width: min(100%, 34rem);
      margin-inline: auto;
      padding-top: var(--space-2);
    }
    .sheet[open] {
      gap: 0;
    }
    h2 {
      margin: 0 0 var(--space-3);
      text-align: center;
    }
    /* Focused only by code: no outline. */
    h2:focus {
      outline: none;
    }
  `,
})
export class PcSheet {
  readonly heading = input.required<string>();
  readonly showHeading = input(false);
  /** The dialog is on screen and gave its first focus. */
  readonly opened = output<void>();
  readonly closed = output<void>();

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly title = viewChild<ElementRef<HTMLElement>>('title');
  private opener: Element | null = null;
  private gone = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.gone = true));
    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;
      this.opener = document.activeElement;
      dialog.showModal();
      this.title()?.nativeElement.focus();
      this.opened.emit();
      onDialogBackdropClick(dialog, () => this.close());
    });
  }

  protected dismiss(event: Event): void {
    event.preventDefault();
    this.close();
  }

  /** Plays the way out and then tells the page. */
  close(): void {
    leaveDialog(this.dialog().nativeElement, () => this.closeNow());
  }

  /** Closes with no way out: what comes next needs the page, and its focus, in this same tap. */
  closeNow(): void {
    if (this.gone) return;
    closeDialog(this.dialog().nativeElement);
    restoreDialogFocus(this.opener);
    this.closed.emit();
  }
}
