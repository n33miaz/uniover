import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ApiProblem } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { QrCode } from '../../core/auth/qr/qr-code';
import { registerUnsavedWork } from '../../core/pwa/unsaved-work';
import { SessionState } from '../../core/session/session-state';
import { LoadingSkeleton } from '../../shared/ui/skeleton/loading-skeleton';
import { SettingsGlyph } from './settings-glyph';
import { TotpDisabled, TotpManage } from './totp-section-manage';

/** O segredo e os códigos ficam apenas nesta tela; a API mostra cada um uma única vez. */
@Component({
  selector: 'app-totp-section',
  imports: [LoadingSkeleton, NgTemplateOutlet, QrCode, SettingsGlyph, TotpManage],
  template: `
    <section class="section" aria-labelledby="totp-title">
      <h2
        #title
        id="totp-title"
        class="ui-section-label"
        tabindex="-1"
        i18n="@@settings.totp.title"
      >
        Aplicativo Autenticador
      </h2>
      <div class="panel ui-card">
        @if (recoveryCodes().length) {
          @if (renewed()) {
            <p role="status" i18n="@@settings.totp.renewed">
              Códigos trocados: os antigos não valem mais. Estes aparecem somente agora.
            </p>
          } @else {
            <p role="status" i18n="@@settings.totp.active">
              Autenticador ativado. Estes códigos aparecem somente agora.
            </p>
          }
          <ng-container [ngTemplateOutlet]="explain" />
          <ul aria-label="Códigos de recuperação" i18n-aria-label="@@settings.totp.codes-label">
            @for (code of recoveryCodes(); track code) {
              <li>
                <input
                  class="recovery-code ui-input"
                  readonly
                  [value]="code"
                  aria-label="Código de recuperação"
                  i18n-aria-label="@@settings.totp.recovery-code"
                />
              </li>
            }
          </ul>
          <button
            type="button"
            class="ui-btn secondary"
            (click)="closeCodes()"
            i18n="@@settings.totp.saved"
          >
            Já Guardei os Códigos
          </button>
        } @else if (active()) {
          <p role="status" i18n="@@settings.totp.already-active">
            O autenticador já está ativo nesta conta. Restam {{ remaining() }} códigos de
            recuperação.
          </p>
          <app-totp-manage
            [remaining]="remaining()"
            (renewed)="showRenewed($event)"
            (disabled)="afterDisabled($event)"
          />
        } @else if (loading()) {
          <app-loading-skeleton
            [kind]="'options'"
            [count]="1"
            i18n-label="@@settings.totp.loading"
            label="Verificando o autenticador…"
            [reload]="false"
            (retried)="load()"
          />
        } @else if (failed()) {
          <div class="failed ui-notice bad ui-rise">
            <app-settings-glyph name="alert" />
            <span role="alert" i18n="@@settings.totp.status-failed"
              >Não foi possível verificar o autenticador agora.</span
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
        } @else if (!available()) {
          <p role="status" i18n="@@settings.totp.unavailable">
            O aplicativo autenticador ainda não está disponível nesta instalação.
          </p>
        } @else if (provisioningUri()) {
          @if (changing()) {
            <p role="status" i18n="@@settings.totp.change-scan">
              O celular antigo foi desligado. No celular novo, leia o QR no aplicativo autenticador
              e informe o código de seis dígitos.
            </p>
          } @else {
            <p i18n="@@settings.totp.scan">
              Leia o QR no aplicativo autenticador e informe o código de seis dígitos.
            </p>
          }
          <app-qr-code
            [value]="provisioningUri()!"
            label="QR do aplicativo autenticador"
            i18n-label="@@settings.totp.qr-label"
          />
          <form (submit)="confirm($event)">
            <div class="ui-field">
              <label for="totp-code" i18n="@@settings.totp.code">Código do aplicativo</label>
              <input
                id="totp-code"
                class="ui-input"
                name="one-time-code"
                autocomplete="one-time-code"
                [attr.inputmode]="'numeric'"
                maxlength="6"
                [value]="code()"
                (input)="code.set(value($event))"
              />
            </div>
            <button
              type="submit"
              class="ui-btn primary"
              [disabled]="busy()"
              i18n="@@settings.totp.confirm"
            >
              Ativar
            </button>
          </form>
          @if (stale()) {
            <button
              type="button"
              class="ui-btn secondary"
              [disabled]="busy()"
              (click)="restart()"
              i18n="@@settings.totp.restart"
            >
              Começar de Novo
            </button>
          }
        } @else {
          @if (changing()) {
            <p role="status" i18n="@@settings.totp.change-pending">
              O celular antigo foi desligado. Cadastre o celular novo para terminar.
            </p>
          } @else if (turnedOff()) {
            <p role="status" i18n="@@settings.totp.turned-off">
              Autenticador desativado. A conta agora entra só com a senha.
            </p>
          }
          <form (submit)="start($event)">
            <div class="ui-field">
              <label for="totp-password" i18n="@@settings.totp.password">Senha atual</label>
              <input
                id="totp-password"
                class="ui-input"
                type="password"
                name="password"
                autocomplete="current-password"
                [value]="password()"
                (input)="password.set(value($event))"
              />
            </div>
            <button
              type="submit"
              class="ui-btn secondary"
              [disabled]="busy()"
              i18n="@@settings.totp.start"
            >
              Cadastrar Autenticador
            </button>
          </form>
        }
        @if (message(); as text) {
          <p class="ui-notice bad ui-rise" role="alert">{{ text }}</p>
        }
        @if (!recoveryCodes().length) {
          <ng-container [ngTemplateOutlet]="explain" />
        }
      </div>
    </section>

    <ng-template #explain>
      <p class="hint" i18n="@@settings.totp.explain">
        Use um código do aplicativo ao entrar. Guarde os códigos de recuperação em lugar seguro.
      </p>
    </ng-template>
  `,
  styleUrl: './settings-shared.css',
  styles: `
    h2:focus {
      outline: none;
    }
    .panel,
    form,
    ul {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
    }
    .panel {
      padding: var(--space-4);
    }
    p {
      margin: 0;
      text-wrap: pretty;
    }
    app-qr-code {
      display: block;
      width: min(100%, 15rem);
      margin-inline: auto;
    }
    ul {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .recovery-code {
      padding-inline: var(--space-2);
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      /* Os 32 caracteres cabem inteiros a partir de 320 px. */
      font-size: clamp(11px, 3.4vw, 15px);
      text-align: center;
    }
  `,
})
export class TotpSection {
  private readonly auth = inject(AuthService);
  private readonly api = inject(AuthApi);
  private readonly session = inject(SessionState);
  protected readonly password = signal('');
  protected readonly code = signal('');
  protected readonly provisioningUri = signal<string | null>(null);
  protected readonly recoveryCodes = signal<readonly string[]>([]);
  protected readonly active = signal(false);
  protected readonly available = signal(false);
  protected readonly remaining = signal(0);
  protected readonly loading = signal(true);
  /** O estado não pôde ser lido: a tela diz só isso, nunca que o autenticador não existe aqui. */
  protected readonly failed = signal(false);
  protected readonly busy = signal(false);
  protected readonly message = signal<string | null>(null);
  /** O cadastro na tela venceu ou teve um código recusado: dá para começar outro. */
  protected readonly stale = signal(false);
  /** Os códigos na tela substituíram os anteriores (e não vieram de uma ativação). */
  protected readonly renewed = signal(false);
  /** Troca de celular em andamento: o antigo já foi desligado e falta ativar o novo. */
  protected readonly changing = signal(false);
  protected readonly turnedOff = signal(false);
  private readonly injector = inject(Injector);
  private readonly title = viewChild.required<ElementRef<HTMLElement>>('title');
  private expiry: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.expiry));

    // Os códigos de recuperação e o QR aparecem uma vez só e vivem só nesta tela: nada os recarrega nem os tira dela.
    registerUnsavedWork(
      () => this.recoveryCodes().length > 0 || this.provisioningUri() !== null,
      'secret',
    );
    effect(() => {
      if (this.session.status() === 'authenticated') untracked(() => void this.load());
    });
  }

  protected async load(): Promise<void> {
    // Ao ler de novo volta a espera; numa sessão confirmada outra vez, o que está na tela (o QR, um formulário) fica.
    if (this.failed()) this.loading.set(true);
    this.failed.set(false);
    try {
      const status = await this.auth.authorized((token) => this.api.totpStatus(token));
      this.active.set(status.active);
      this.available.set(status.available);
      this.remaining.set(Number(status.recoveryCodesRemaining));
    } catch {
      this.failed.set(!this.active() && !this.available());
    } finally {
      this.loading.set(false);
    }
  }

  protected value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected async start(event: Event): Promise<void> {
    event.preventDefault();
    if (this.busy() || !this.password()) return;
    await this.enroll(this.password());
  }

  private async enroll(password: string): Promise<void> {
    this.busy.set(true);
    this.message.set(null);
    try {
      const enrollment = await this.auth.authorized((token) => this.api.startTotp(token, password));
      this.provisioningUri.set(enrollment.provisioningUri);
      this.password.set('');
      this.expiry = setTimeout(
        () => this.stale.set(true),
        Date.parse(enrollment.expiresAt) - Date.now(),
      );
    } catch (caught) {
      const problem = caught instanceof ApiProblem ? caught : null;
      if (problem?.status === 409) this.active.set(true);
      else
        this.message.set(
          problem?.kind === 'invalid-password'
            ? $localize`:@@settings.totp.invalid-password:Senha incorreta.`
            : $localize`:@@settings.totp.start-failed:Não foi possível iniciar o cadastro agora.`,
        );
    } finally {
      this.busy.set(false);
    }
  }

  protected async confirm(event: Event): Promise<void> {
    event.preventDefault();
    if (this.busy() || !/^\d{6}$/.test(this.code())) return;
    this.busy.set(true);
    this.message.set(null);
    try {
      const result = await this.auth.authorized((token) =>
        this.api.confirmTotp(token, this.code()),
      );
      this.renewed.set(false);
      this.changing.set(false);
      this.turnedOff.set(false);
      this.recoveryCodes.set(result.recoveryCodes);
      this.provisioningUri.set(null);
      this.code.set('');
      this.active.set(true);
      this.remaining.set(result.recoveryCodes.length);
      clearTimeout(this.expiry);
    } catch (caught) {
      if (caught instanceof ApiProblem && caught.status === 400) this.stale.set(true);
      this.message.set(
        $localize`:@@settings.totp.invalid-code:Código inválido ou cadastro vencido. Tente novamente.`,
      );
    } finally {
      this.busy.set(false);
    }
  }

  protected restart(): void {
    clearTimeout(this.expiry);
    this.stale.set(false);
    this.provisioningUri.set(null);
    this.code.set('');
    this.message.set(null);
  }

  protected closeCodes(): void {
    this.recoveryCodes.set([]);
    this.focusTitle();
  }

  protected showRenewed(codes: readonly string[]): void {
    this.renewed.set(true);
    this.recoveryCodes.set(codes);
    this.remaining.set(codes.length);
    this.focusTitle();
  }

  /** Na troca de celular o cadastro segue direto para o QR; se ele não abrir, a pessoa continua pelo formulário de sempre. */
  protected async afterDisabled({ password }: TotpDisabled): Promise<void> {
    this.restart();
    this.active.set(false);
    this.remaining.set(0);
    this.changing.set(password !== null);
    this.turnedOff.set(password === null);
    this.focusTitle();
    if (password !== null) await this.enroll(password);
  }

  /** O botão que tinha o foco saiu da tela: a leitura continua do título da seção. */
  private focusTitle(): void {
    afterNextRender(
      { read: () => this.title().nativeElement.focus() },
      { injector: this.injector },
    );
  }
}
