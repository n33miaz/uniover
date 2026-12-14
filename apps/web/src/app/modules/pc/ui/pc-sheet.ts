import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  input,
  output,
  viewChild,
} from '@angular/core';
import {
  closeDialog,
  onDialogBackdropClick,
  restoreDialogFocus,
} from '../../../shared/ui/dialog-motion';

/**
 * A bottom sheet for the PC remote (power, menu): rises from the bottom, closes with Esc, a tap outside or `close()`.
 * The heading names the dialog for screen readers; `showHeading` decides whether it is also shown.
 */
@Component({
  selector: 'app-pc-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dialog #dialog class="pc-sheet" [attr.aria-label]="heading()" (cancel)="dismiss($event)">
      <span class="grab" aria-hidden="true"></span>
      @if (showHeading()) {
        <h2>{{ heading() }}</h2>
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
    @media (prefers-reduced-motion: no-preference) {
      .pc-sheet[open] {
        animation: pc-sheet-rise 200ms var(--ease-out) both;
      }
    }
    @keyframes pc-sheet-rise {
      from {
        transform: translateY(24px);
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
  private opener: Element | null = null;

  constructor() {
    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;
      this.opener = document.activeElement;
      dialog.showModal();
      onDialogBackdropClick(dialog, () => this.close());
    });
  }

  protected dismiss(event: Event): void {
    event.preventDefault();
    this.close();
  }

  close(): void {
    closeDialog(this.dialog().nativeElement);
    restoreDialogFocus(this.opener);
    this.closed.emit();
  }
}
