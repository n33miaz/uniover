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
    <dialog #dialog class="pc-sheet" [attr.aria-label]="heading()" (cancel)="dismiss($event)">
      <span class="grab" aria-hidden="true"></span>
      @if (showHeading()) {
        <h2 #title tabindex="-1">{{ heading() }}</h2>
      }
      <ng-content />
    </dialog>
  `,
  styles: `
    .pc-sheet {
      box-sizing: border-box;
      width: min(100%, 32rem);
      max-width: 100%;
      margin: auto auto 0;
      padding: var(--space-2) var(--space-4) calc(var(--space-5) + var(--safe-bottom, 0px));
      border: 0;
      border-radius: var(--radius-sheet, 22px) var(--radius-sheet, 22px) 0 0;
      background: var(--a-surface);
      color: var(--a-ink);
    }
    .pc-sheet::backdrop {
      background: rgb(8 16 10 / 0.5);
    }
    .grab {
      display: block;
      width: 36px;
      height: 4px;
      margin: 0 auto var(--space-3);
      border-radius: 4px;
      background: var(--a-line);
    }
    h2 {
      margin: 0 0 var(--space-3);
      font-size: var(--fs-body);
      text-align: center;
    }
    /* Focused only by code: no outline. */
    h2:focus {
      outline: none;
    }
    .pc-sheet.closing {
      pointer-events: none;
    }
    @media (prefers-reduced-motion: no-preference) {
      .pc-sheet[open] {
        animation: pc-sheet-rise 200ms var(--ease-out) both;
      }
      .pc-sheet[open]::backdrop {
        animation: pc-sheet-shade 200ms var(--ease-out) both;
      }
      .pc-sheet.closing[open] {
        animation: pc-sheet-fall 200ms var(--ease-out) both;
      }
      .pc-sheet.closing[open]::backdrop {
        animation: pc-sheet-clear 200ms var(--ease-out) both;
      }
    }
    @keyframes pc-sheet-rise {
      from {
        transform: translateY(24px);
        opacity: 0;
      }
    }
    @keyframes pc-sheet-fall {
      to {
        transform: translateY(24px);
        opacity: 0;
      }
    }
    @keyframes pc-sheet-shade {
      from {
        opacity: 0;
      }
    }
    @keyframes pc-sheet-clear {
      to {
        opacity: 0;
      }
    }
  `,
})
export class PcSheet {
  readonly heading = input.required<string>();
  readonly showHeading = input(false);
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
