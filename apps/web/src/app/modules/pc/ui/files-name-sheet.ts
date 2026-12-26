import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  linkedSignal,
  output,
  viewChild,
} from '@angular/core';
import type { PcPlaceRow } from '../data/pc-files-manager';
import { PcSheet } from './pc-sheet';

/** The name of a new folder, or the new name of an item. It stays open with what was typed until the PC takes it. */
@Component({
  selector: 'app-pc-files-name-sheet',
  imports: [PcSheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-pc-sheet #sheet [heading]="heading()" (opened)="choose(field)" (closed)="closed.emit()">
      <form (submit)="submit($event)">
        <h2>{{ heading() }}</h2>
        <div class="ui-field">
          <label for="pc-files-name" i18n="@@pc.files.name.label">Nome</label>
          <input
            #field
            id="pc-files-name"
            class="ui-input"
            type="text"
            autocomplete="off"
            [attr.autocapitalize]="'sentences'"
            [attr.enterkeyhint]="'done'"
            maxlength="255"
            [value]="initial()"
            [readonly]="busy()"
            [attr.aria-invalid]="error() ? 'true' : null"
            [attr.aria-describedby]="error() ? 'pc-files-name-error' : null"
            (input)="typed.set(field.value)"
          />
          @if (error(); as text) {
            <p id="pc-files-name-error" class="error" role="alert">{{ text }}</p>
          }
        </div>
        <div class="sheet-buttons">
          <button type="button" class="ui-btn" (click)="cancel()" i18n="@@pc.files.cancel">
            Cancelar
          </button>
          <button
            type="submit"
            class="ui-btn primary"
            [attr.aria-busy]="busy()"
            [disabled]="busy() || empty()"
          >
            {{ confirmLabel() }}
          </button>
        </div>
      </form>
    </app-pc-sheet>
  `,
  styles: `
    form {
      display: grid;
      gap: var(--space-4);
    }
    h2 {
      margin: 0;
      text-align: center;
    }
    /* The border and the ring already show the focus; the outline returns with forced colors. */
    .ui-input:focus-visible {
      outline-color: transparent;
    }
    .error {
      margin: 0;
      color: var(--a-bad-ink);
      font-size: var(--fs-small);
      font-weight: 650;
    }
  `,
})
export class PcFilesNameSheet {
  readonly heading = input.required<string>();
  readonly confirmLabel = input.required<string>();
  readonly initial = input('');
  /** What is being named: a dot in the name of a folder starts no extension. */
  readonly kind = input<PcPlaceRow['kind']>('file');
  readonly busy = input(false);
  readonly error = input<string | null>(null);

  readonly accepted = output<string>();
  /** The person gave up while the PC was working. */
  readonly stopped = output<void>();
  readonly closed = output<void>();

  protected readonly typed = linkedSignal(() => this.initial());
  protected readonly empty = computed(() => this.typed().trim() === '');
  private readonly sheet = viewChild.required<PcSheet>('sheet');

  close(): void {
    this.sheet().close();
  }

  /**
   * The extension is what opens the file: the person changes the name before it. Once, after the sheet opened: WebKit
   * drops a selection made while the dialog is still giving the focus.
   */
  protected choose(field: HTMLInputElement): void {
    const dot = this.kind() === 'file' ? field.value.lastIndexOf('.') : -1;
    field.setSelectionRange(0, dot > 0 ? dot : field.value.length);
  }

  protected submit(event: Event): void {
    event.preventDefault();
    if (!this.busy() && !this.empty()) this.accepted.emit(this.typed());
  }

  protected cancel(): void {
    if (this.busy()) this.stopped.emit();
    this.close();
  }
}
