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
} from './dialog-motion';
import { TvIcon } from './tv-icon';

let sheets = 0;

/** The floating card of the TV panels as a sheet: a title, the way out and what is put inside. */
@Component({
  selector: 'app-card-sheet',
  imports: [TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dialog
      #dialog
      class="ui-dialog"
      [attr.aria-labelledby]="titleId"
      (cancel)="$event.preventDefault(); close()"
    >
      <span class="handle" aria-hidden="true"></span>
      <div class="top">
        <h2 [id]="titleId">{{ heading() }}</h2>
        <button
          type="button"
          class="x"
          aria-label="Fechar"
          i18n-aria-label="@@shared.sheet.close"
          (click)="close()"
        >
          <app-tv-icon name="close" />
        </button>
      </div>
      <ng-content />
    </dialog>
  `,
  styleUrl: './card-sheet.css',
})
export class CardSheet {
  readonly heading = input.required<string>();
  readonly closed = output<void>();

  protected readonly titleId = `card-sheet-${++sheets}`;
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private opener: Element | null = null;
  private gone = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.gone = true));
    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;
      this.opener = document.activeElement;
      dialog.showModal();
      onDialogBackdropClick(dialog, () => this.close());
    });
  }

  close(): void {
    const dialog = this.dialog().nativeElement;
    leaveDialog(dialog, () => {
      if (this.gone) return;
      closeDialog(dialog);
      restoreDialogFocus(this.opener);
      this.closed.emit();
    });
  }
}
