import { Component, ElementRef, inject, signal, viewChild } from '@angular/core';
import { isStepUpRequired, problemOf } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { SessionState } from '../../core/session/session-state';
import { closeDialog, leaveDialog, onDialogBackdropClick } from '../../shared/ui/dialog-motion';
import { familyError } from './family-api';

/**
 * The confirmation of who gives more than before, only when the server asks for it. The passkey of the administrator comes from
 * the interceptor; the other accounts type their password here, and what they asked for is done again.
 */
@Component({
  selector: 'app-family-confirm',
  template: `
    <dialog
      #dialog
      class="sheet flat ui-dialog"
      aria-labelledby="family-confirm-title"
      (cancel)="$event.preventDefault(); giveUp()"
    >
      <h2 id="family-confirm-title" i18n="@@family.confirm.title">Confirme com a Sua Senha</h2>
      <form (submit)="submit($event)">
        <div class="ui-field">
          <label for="family-password" i18n="@@family.confirm.password">Senha</label>
          @if (asking()) {
            <input
              #field
              id="family-password"
              class="ui-input"
              type="password"
              autocomplete="current-password"
              [value]="password()"
              (input)="password.set(field.value)"
            />
          }
        </div>
        @if (error(); as error) {
          <p class="ui-notice bad" role="alert">{{ error }}</p>
        }
        <div class="sheet-buttons">
          <button type="button" class="ui-btn" (click)="giveUp()" i18n="@@family.cancel">
            Voltar
          </button>
          <button type="submit" class="ui-btn primary" [disabled]="busy() || !password()">
            <ng-container i18n="@@family.confirm.submit">Confirmar</ng-container>
          </button>
        </div>
      </form>
    </dialog>
  `,
  styles: `
    form {
      display: flex;
      flex-direction: column;
      gap: var(--space-4);
    }
  `,
})
export class FamilyConfirm {
  private readonly auth = inject(AuthService);
  private readonly api = inject(AuthApi);
  private readonly isGuest = inject(SessionState).isGuest;
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  protected readonly asking = signal(false);
  protected readonly password = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  /** The confirmation that the server waits for, and who waits for the answer of the person. */
  private pending: { action: string; settle: (confirmed: boolean) => void } | null = null;
  private listening = false;

  /**
   * Does it, and again after each confirmation: an invite may ask for two, and one password serves both. What was already done
   * must not be done twice by `work`.
   */
  async run<T>(work: () => Promise<T>): Promise<T> {
    const confirmed = new Set<string>();
    try {
      for (;;) {
        try {
          return await work();
        } catch (error) {
          const problem = problemOf(error);
          const action = problem && isStepUpRequired(problem) ? problem.action : null;
          if (!action || !this.isGuest() || confirmed.has(action)) throw error;
          if (!(await this.confirm(action))) throw error;
          confirmed.add(action);
        }
      }
    } finally {
      this.close();
    }
  }

  private async confirm(action: string): Promise<boolean> {
    if (this.password() && (await this.send(action))) return true;
    return new Promise((settle) => {
      this.pending = { action, settle };
      this.open();
    });
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    const pending = this.pending;
    if (!pending || this.busy() || !this.password()) return;
    if (!(await this.send(pending.action)) || this.pending !== pending) return;
    this.pending = null;
    pending.settle(true);
  }

  private async send(action: string): Promise<boolean> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.auth.authorized(
        (token) => this.api.stepUpWithPassword(token, action, this.password()),
        { stepUp: false },
      );
      return true;
    } catch (error) {
      this.error.set(familyError(error));
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  protected giveUp(): void {
    this.pending?.settle(false);
    this.pending = null;
  }

  private open(): void {
    this.asking.set(true);
    const dialog = this.dialog().nativeElement;
    if (!this.listening) onDialogBackdropClick(dialog, () => this.giveUp());
    this.listening = true;
    if (dialog.open) return;
    dialog.classList.remove('closing');
    dialog.showModal();
    setTimeout(() => dialog.querySelector('input')?.focus());
  }

  private close(): void {
    this.password.set('');
    this.error.set(null);
    this.asking.set(false);
    const dialog = this.dialog().nativeElement;
    if (dialog.open) leaveDialog(dialog, () => closeDialog(dialog));
  }
}
