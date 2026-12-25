import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { isStepUpRequired, problemOf } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';

export type TotpAction = 'change' | 'renew' | 'disable';

/** O autenticador foi desligado; `password` só vem na troca de celular, para o cadastro seguir sem pedi-la de novo. */
export interface TotpDisabled {
  readonly password: string | null;
}

/** Com esta quantidade de códigos de recuperação ou menos, a tela lembra de gerar novos. */
export const LOW_RECOVERY_CODES = 3;

/** O autenticador ativo: trocar de celular, gerar novos códigos ou desativar, sempre com a senha e um código. */
@Component({
  selector: 'app-totp-manage',
  template: `
    @if (remaining() <= lowCodes()) {
      <p class="ui-notice warn" i18n="@@settings.totp.manage.low">
        Restam poucos códigos de recuperação. Gere novos.
      </p>
    }
    @if (action(); as current) {
      <form
        class="ui-rise"
        (submit)="submit($event, current)"
        novalidate
        aria-labelledby="totp-manage-title"
      >
        <h3 id="totp-manage-title">
          @switch (current) {
            @case ('change') {
              <ng-container i18n="@@settings.totp.manage.change">Trocar de Celular</ng-container>
            }
            @case ('renew') {
              <ng-container i18n="@@settings.totp.manage.renew">Gerar Novos Códigos</ng-container>
            }
            @case ('disable') {
              <ng-container i18n="@@settings.totp.manage.disable-title"
                >Desativar o Autenticador</ng-container
              >
            }
          }
        </h3>
        <p id="totp-manage-effect" class="hint">
          @switch (current) {
            @case ('change') {
              <ng-container i18n="@@settings.totp.manage.change-effect"
                >O celular atual e os códigos de recuperação de hoje param de valer. Em seguida,
                você lê um QR com o celular novo. Até terminar, a conta entra só com a
                senha.</ng-container
              >
            }
            @case ('renew') {
              <ng-container i18n="@@settings.totp.manage.renew-effect"
                >Os códigos de recuperação de hoje param de valer na hora. Os dez novos aparecem uma
                única vez.</ng-container
              >
            }
            @case ('disable') {
              <ng-container i18n="@@settings.totp.manage.disable-effect"
                >A conta passa a entrar só com a senha, e os códigos de recuperação param de
                valer.</ng-container
              >
            }
          }
        </p>
        <div class="ui-field">
          <label for="totp-manage-password" i18n="@@settings.totp.password">Senha atual</label>
          <input
            #passwordInput
            id="totp-manage-password"
            class="ui-input"
            type="password"
            name="password"
            autocomplete="current-password"
            aria-describedby="totp-manage-effect"
            [attr.aria-invalid]="invalid() === 'password' ? 'true' : null"
            [value]="password()"
            (input)="password.set(value($event))"
          />
        </div>
        <div class="ui-field">
          <label for="totp-manage-code" i18n="@@settings.totp.manage.code"
            >Código do aplicativo ou de recuperação</label
          >
          <input
            #codeInput
            id="totp-manage-code"
            class="ui-input"
            name="one-time-code"
            autocomplete="one-time-code"
            [attr.autocapitalize]="'none'"
            spellcheck="false"
            [attr.aria-invalid]="invalid() === 'code' ? 'true' : null"
            [value]="code()"
            (input)="code.set(value($event))"
          />
        </div>
        @if (message(); as text) {
          <p class="ui-notice bad ui-rise" role="alert">{{ text }}</p>
        }
        <button
          type="submit"
          class="ui-btn"
          [class.primary]="current !== 'disable'"
          [class.danger]="current === 'disable'"
          [disabled]="busy()"
        >
          @switch (current) {
            @case ('change') {
              <ng-container i18n="@@settings.totp.manage.change-confirm"
                >Desligar e Ler o QR</ng-container
              >
            }
            @case ('renew') {
              <ng-container i18n="@@settings.totp.manage.renew-confirm"
                >Trocar os Códigos</ng-container
              >
            }
            @case ('disable') {
              <ng-container i18n="@@settings.totp.manage.disable-confirm"
                >Desativar Agora</ng-container
              >
            }
          }
        </button>
        <button
          type="button"
          class="ui-btn secondary"
          [disabled]="busy()"
          (click)="close()"
          i18n="@@settings.totp.manage.cancel"
        >
          Cancelar
        </button>
      </form>
    } @else {
      <div class="actions">
        <button
          type="button"
          class="ui-btn secondary"
          id="totp-open-change"
          (click)="open('change')"
          i18n="@@settings.totp.manage.change"
        >
          Trocar de Celular
        </button>
        <button
          type="button"
          class="ui-btn secondary"
          id="totp-open-renew"
          (click)="open('renew')"
          i18n="@@settings.totp.manage.renew"
        >
          Gerar Novos Códigos
        </button>
        <button
          type="button"
          class="ui-btn secondary"
          id="totp-open-disable"
          (click)="open('disable')"
          i18n="@@settings.totp.manage.disable"
        >
          Desativar
        </button>
      </div>
    }
  `,
  styleUrl: './settings-shared.css',
  styles: `
    :host,
    form,
    .actions {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
    }
    h3,
    p {
      margin: 0;
    }
    h3 {
      font-size: var(--fs-body);
    }
  `,
})
export class TotpManage {
  private readonly auth = inject(AuthService);
  private readonly api = inject(AuthApi);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly passwordInput = viewChild<ElementRef<HTMLInputElement>>('passwordInput');
  private readonly codeInput = viewChild<ElementRef<HTMLInputElement>>('codeInput');

  readonly remaining = input.required<number>();
  readonly lowCodes = input(LOW_RECOVERY_CODES);
  /** Os códigos novos, que a API só mostra nesta resposta. */
  readonly renewed = output<readonly string[]>();
  readonly disabled = output<TotpDisabled>();

  protected readonly action = signal<TotpAction | null>(null);
  protected readonly password = signal('');
  protected readonly code = signal('');
  protected readonly busy = signal(false);
  protected readonly invalid = signal<'password' | 'code' | null>(null);
  protected readonly message = signal<string | null>(null);

  protected value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected open(action: TotpAction): void {
    this.reset();
    this.action.set(action);
    this.focusLater(() => this.passwordInput()?.nativeElement);
  }

  protected close(): void {
    const opener = this.action();
    this.reset();
    this.focusLater(() =>
      this.host.nativeElement.querySelector<HTMLElement>(`#totp-open-${opener}`),
    );
  }

  protected async submit(event: Event, action: TotpAction): Promise<void> {
    event.preventDefault();
    if (this.busy()) return;
    const password = this.password();
    // Os aplicativos mostram o código em dois grupos ("123 456"); nenhum código tem espaço.
    const code = this.code().replace(/\s/g, '');
    this.refuse(null, null);
    if (!password) {
      return this.refuse(
        'password',
        $localize`:@@settings.totp.manage.password-required:Digite a senha atual.`,
      );
    }
    if (!code) {
      return this.refuse(
        'code',
        $localize`:@@settings.totp.manage.code-required:Digite um código do aplicativo ou de recuperação.`,
      );
    }

    this.busy.set(true);
    try {
      if (action === 'renew') {
        const result = await this.auth.authorized((token) =>
          this.api.renewRecoveryCodes(token, password, code),
        );
        this.reset();
        this.renewed.emit(result.recoveryCodes);
      } else {
        await this.auth.authorized((token) => this.api.disableTotp(token, password, code));
        this.finishDisabled(action, password);
      }
    } catch (error) {
      // Já estava desligado (outra aba, ou a resposta anterior se perdeu): é o estado que a pessoa pediu.
      if (problemOf(error)?.status === 409) this.finishDisabled(action, password);
      else this.explain(error, action);
    } finally {
      this.busy.set(false);
    }
  }

  private finishDisabled(action: TotpAction, password: string): void {
    this.reset();
    this.disabled.emit({ password: action === 'change' ? password : null });
  }

  private explain(error: unknown, action: TotpAction): void {
    const problem = problemOf(error);
    if (problem?.kind === 'invalid-password') {
      this.password.set('');
      return this.refuse('password', $localize`:@@settings.totp.invalid-password:Senha incorreta.`);
    }
    if (problem?.kind === 'invalid-second-factor' || problem?.status === 400) {
      this.code.set('');
      return this.refuse(
        'code',
        $localize`:@@settings.totp.manage.invalid-code:Código inválido ou já usado. Digite outro.`,
      );
    }
    if (problem?.status === 429) {
      return this.refuse(
        null,
        $localize`:@@settings.totp.manage.locked:Muitas tentativas. Aguarde um pouco antes de tentar novamente.`,
      );
    }
    if (problem && isStepUpRequired(problem)) {
      return this.refuse(
        null,
        $localize`:@@settings.totp.manage.step-up:Confirme com a passkey para continuar.`,
      );
    }
    if (problem?.isNetwork && action === 'renew') {
      // O pedido pode ter chegado: os códigos que valem agora seriam os que ninguém viu.
      return this.refuse(
        null,
        $localize`:@@settings.totp.manage.renew-unknown:Sem resposta. Os códigos antigos podem ter parado de valer. Gere novos quando a conexão voltar.`,
      );
    }
    this.refuse(
      null,
      problem?.isNetwork
        ? $localize`:@@settings.totp.manage.network:Sem conexão. Tente novamente.`
        : $localize`:@@settings.totp.manage.failed:Não foi possível concluir agora. Tente novamente.`,
    );
  }

  /** Mostra o motivo (anunciado pelo `role="alert"`) e leva o foco ao campo que precisa de outro valor. */
  private refuse(field: 'password' | 'code' | null, message: string | null): void {
    this.invalid.set(field);
    this.message.set(message);
    if (field) {
      this.focusLater(
        () => (field === 'password' ? this.passwordInput() : this.codeInput())?.nativeElement,
      );
    }
  }

  private reset(): void {
    this.action.set(null);
    this.password.set('');
    this.code.set('');
    this.refuse(null, null);
  }

  private focusLater(target: () => HTMLElement | null | undefined): void {
    afterNextRender({ read: () => target()?.focus() }, { injector: this.injector });
  }
}
