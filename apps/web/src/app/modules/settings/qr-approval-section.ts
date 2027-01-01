import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { isStepUpRequired, problemOf } from '../../core/auth/api-problem';
import { SessionState } from '../../core/session/session-state';
import { LoadingSkeleton } from '../../shared/ui/skeleton/loading-skeleton';
import { QrApprovalApi } from './qr-approval-api';
import { SettingsGlyph } from './settings-glyph';

/**
 * "Always confirm the QR sign-in": off by default. Turning it on is saved at once; turning it off asks for the password here and
 * the switch only moves when the API accepts it.
 */
@Component({
  selector: 'app-qr-approval-section',
  imports: [LoadingSkeleton, SettingsGlyph],
  template: `
    @if (!missing()) {
      <section class="section" aria-labelledby="qr-approval-title">
        <h2 id="qr-approval-title" class="ui-section-label" i18n="@@settings.qr-approval.title">
          Entrada pelo QR
        </h2>
        @if (always() !== null) {
          <div class="ui-card">
            <label class="option">
              <span class="option-text">
                <span
                  id="qr-approval-name"
                  class="option-title"
                  i18n="@@settings.qr-approval.always"
                  >Sempre confirmar a entrada</span
                >
                <span id="qr-approval-hint" class="hint" i18n="@@settings.qr-approval.hint"
                  >Pede a passkey ou a senha toda vez que você aprovar outro aparelho pelo QR, mesmo
                  logo depois de entrar.</span
                >
              </span>
              <input
                #switch
                type="checkbox"
                role="switch"
                class="ui-switch"
                aria-labelledby="qr-approval-name"
                aria-describedby="qr-approval-hint"
                [checked]="always()"
                [disabled]="busy()"
                (change)="toggle($event)"
              />
            </label>
            @if (confirming()) {
              <form class="ui-rise" (submit)="turnOff($event)" novalidate>
                <div class="ui-field">
                  <label for="qr-approval-password" i18n="@@settings.qr-approval.password"
                    >Senha atual, para desligar</label
                  >
                  <input
                    #passwordInput
                    id="qr-approval-password"
                    class="ui-input"
                    type="password"
                    name="password"
                    autocomplete="current-password"
                    required
                    [value]="password()"
                    (input)="password.set(value($event))"
                  />
                </div>
                <div class="actions">
                  <button
                    type="button"
                    class="ui-btn secondary"
                    [disabled]="busy()"
                    (click)="cancel()"
                    i18n="@@settings.cancel"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    class="ui-btn danger"
                    [disabled]="busy() || password().length === 0"
                    i18n="@@settings.qr-approval.turn-off"
                  >
                    Desligar
                  </button>
                </div>
              </form>
            }
          </div>
          @if (message(); as text) {
            <p class="ui-notice bad ui-rise" role="alert">{{ text }}</p>
          }
        } @else if (loadFailed()) {
          <div class="failed ui-notice bad ui-rise">
            <app-settings-glyph name="alert" />
            <span role="alert" i18n="@@settings.qr-approval.load-failed"
              >Não foi possível ler esta opção agora.</span
            >
            <button
              type="button"
              class="retry secondary ui-btn"
              (click)="load()"
              i18n="@@settings.retry"
            >
              Tentar de Novo
            </button>
          </div>
        } @else {
          <app-loading-skeleton
            [kind]="'options'"
            [count]="1"
            i18n-label="@@settings.qr-approval.loading"
            label="Lendo a opção da entrada pelo QR…"
            [reload]="false"
            (retried)="load()"
          />
        }
      </section>
    }
  `,
  styleUrl: './settings-shared.css',
  styles: `
    .option {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--space-3);
      min-height: 48px;
      padding: var(--space-3) var(--space-4);
      cursor: pointer;
    }

    .option-text {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }

    .option-title {
      font-weight: 650;
    }

    form {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
      padding: 0 var(--space-4) var(--space-4);
    }
  `,
})
export class QrApprovalSection {
  private readonly api = inject(QrApprovalApi);
  private readonly session = inject(SessionState);
  private readonly injector = inject(Injector);
  private readonly switchInput = viewChild<ElementRef<HTMLInputElement>>('switch');
  private readonly passwordInput = viewChild<ElementRef<HTMLInputElement>>('passwordInput');

  /** What the account has now; `null` until it is read. */
  protected readonly always = signal<boolean | null>(null);
  protected readonly loadFailed = signal(false);
  /** An API from before this option: there is nothing to show. */
  protected readonly missing = signal(false);
  protected readonly confirming = signal(false);
  protected readonly password = signal('');
  protected readonly busy = signal(false);
  protected readonly message = signal<string | null>(null);

  constructor() {
    effect(() => {
      if (this.session.status() === 'authenticated') untracked(() => void this.load());
    });
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      const always = await this.api.get();
      this.always.set(always);
      this.missing.set(always === null);
    } catch {
      this.loadFailed.set(true);
    }
  }

  protected value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected toggle(event: Event): void {
    // The switch shows what the account has: it only moves with the answer of the API.
    (event.target as HTMLInputElement).checked = this.always() === true;
    if (this.busy()) return;
    this.message.set(null);
    if (this.always()) {
      if (this.confirming()) return this.cancel();
      this.confirming.set(true);
      this.focus(this.passwordInput);
    } else {
      void this.save(true);
    }
  }

  protected cancel(): void {
    this.confirming.set(false);
    this.password.set('');
    this.message.set(null);
    this.focus(this.switchInput);
  }

  protected async turnOff(event: Event): Promise<void> {
    event.preventDefault();
    if (this.busy() || !this.password()) return;
    await this.save(false, this.password());
  }

  private async save(always: boolean, password?: string): Promise<void> {
    this.busy.set(true);
    this.message.set(null);
    try {
      this.always.set(await this.api.set(always, password));
      this.confirming.set(false);
      this.password.set('');
      this.focus(this.switchInput);
    } catch (error) {
      this.fail(error);
    } finally {
      this.busy.set(false);
    }
  }

  private fail(error: unknown): void {
    const problem = problemOf(error);
    // The passkey was cancelled: the person only decided not to confirm.
    if (problem && isStepUpRequired(problem)) return;
    if (problem?.kind === 'invalid-password') {
      this.message.set($localize`:@@settings.qr-approval.invalid-password:Senha incorreta.`);
      this.password.set('');
      this.focus(this.passwordInput);
    } else if (problem?.status === 429) {
      this.message.set(
        $localize`:@@settings.qr-approval.locked:Muitas tentativas. Espere um pouco e tente de novo.`,
      );
    } else {
      this.message.set(
        $localize`:@@settings.qr-approval.save-failed:Não foi possível mudar a opção agora. Tente de novo.`,
      );
    }
  }

  private focus(target: () => ElementRef<HTMLInputElement> | undefined): void {
    afterNextRender({ read: () => target()?.nativeElement.focus() }, { injector: this.injector });
  }
}
