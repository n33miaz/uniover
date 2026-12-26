import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { ApiProblem, problemOf } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';

/** De onde vem o código do segundo passo: do aplicativo autenticador ou da lista de recuperação. */
type CodeSource = 'app' | 'recovery';

/**
 * Troca voluntária da senha da própria conta, sem encerrar a sessão em uso. Com o autenticador ativo a API pede um
 * código (428): o formulário ganha o campo dele e guarda o que já foi digitado.
 */
@Component({
  selector: 'app-password-section',
  templateUrl: './password-section.html',
  styleUrls: ['./settings-shared.css', './fold.css', './password-section.css'],
})
export class PasswordSection {
  private readonly auth = inject(AuthService);
  private readonly api = inject(AuthApi);
  private readonly injector = inject(Injector);
  private readonly form = viewChild<ElementRef<HTMLFormElement>>('passwordForm');
  private readonly codeInput = viewChild<ElementRef<HTMLInputElement>>('codeInput');

  protected readonly currentPassword = signal('');
  protected readonly newPassword = signal('');
  protected readonly confirmation = signal('');
  protected readonly busy = signal(false);
  protected readonly submitted = signal(false);
  protected readonly message = signal<string | null>(null);
  protected readonly saved = signal(false);
  /** O segundo passo: `null` até a API pedir o código. */
  protected readonly codeSource = signal<CodeSource | null>(null);
  protected readonly code = signal('');
  protected readonly codeIssue = signal<string | null>(null);

  protected readonly newPasswordIssue = computed(() => {
    const value = this.newPassword();
    if (value.length < 10)
      return $localize`:@@settings.password.minimum:A nova senha precisa ter pelo menos 10 caracteres.`;
    if (value.length > 256)
      return $localize`:@@settings.password.maximum:A nova senha pode ter no máximo 256 caracteres.`;
    if (value === this.currentPassword())
      return $localize`:@@settings.password.different:Escolha uma senha diferente da atual.`;
    return null;
  });

  protected readonly confirmationIssue = computed(() =>
    this.confirmation() !== this.newPassword()
      ? $localize`:@@settings.password.mismatch:As novas senhas não coincidem.`
      : null,
  );

  protected edit(field: 'current' | 'new' | 'confirmation', value: string): void {
    if (field === 'current') this.currentPassword.set(value);
    if (field === 'new') this.newPassword.set(value);
    if (field === 'confirmation') this.confirmation.set(value);
    this.message.set(null);
    this.saved.set(false);
  }

  protected editCode(value: string): void {
    this.code.set(value);
    this.codeIssue.set(null);
    this.message.set(null);
  }

  protected switchCodeSource(): void {
    this.askCode(this.codeSource() === 'app' ? 'recovery' : 'app', null);
    this.message.set(null);
  }

  protected async save(event: Event): Promise<void> {
    event.preventDefault();
    if (this.busy()) return;
    this.submitted.set(true);
    this.message.set(null);
    this.saved.set(false);
    if (!this.currentPassword() || this.newPasswordIssue() || this.confirmationIssue()) return;

    // Os aplicativos mostram o código em dois grupos ("123 456"); nenhum código tem espaço.
    const code = this.code().replace(/\s/g, '');
    const source = this.codeSource();
    if (source === 'app' && !/^\d{6}$/.test(code)) {
      return this.refuseCode(
        $localize`:@@settings.password.code-digits:Digite os 6 dígitos que o aplicativo mostra.`,
      );
    }
    if (source === 'recovery' && !code) {
      return this.refuseCode(
        $localize`:@@settings.password.recovery-code-required:Digite um código de recuperação.`,
      );
    }

    this.busy.set(true);
    try {
      const refused = await this.auth.authorized((token) => this.change(token, code), {
        stepUp: false,
      });
      if (refused) return this.explain(refused);
      this.currentPassword.set('');
      this.newPassword.set('');
      this.confirmation.set('');
      this.form()?.nativeElement.reset();
      this.submitted.set(false);
      this.codeSource.set(null);
      this.code.set('');
      this.codeIssue.set(null);
      this.saved.set(true);
    } catch (error) {
      this.explain(error);
    } finally {
      this.busy.set(false);
    }
  }

  /**
   * O código recusado volta como valor, não como erro: ele também é um 401, e `authorized` renovaria a sessão e
   * repetiria o pedido, o que contaria duas falhas para a conta.
   */
  private async change(token: string, code: string): Promise<ApiProblem | null> {
    try {
      await this.api.changePassword(
        token,
        this.currentPassword(),
        this.newPassword(),
        ...(code ? [code] : []),
      );
      return null;
    } catch (error) {
      const problem = problemOf(error);
      if (problem?.kind === 'second-factor-invalid') return problem;
      throw error;
    }
  }

  private explain(error: unknown): void {
    const kind = problemOf(error)?.kind;
    if (kind === 'second-factor-required') return this.askCode(this.codeSource() ?? 'app', null);
    if (kind === 'second-factor-invalid') {
      return this.askCode(
        this.codeSource() ?? 'app',
        $localize`:@@settings.password.invalid-code:Código inválido ou já usado. Digite outro.`,
      );
    }
    this.message.set(this.failureMessage(error));
  }

  /** Abre o campo do código, vazio e com o foco. */
  private askCode(source: CodeSource, issue: string | null): void {
    this.codeSource.set(source);
    this.code.set('');
    this.refuseCode(issue);
  }

  private refuseCode(issue: string | null): void {
    this.codeIssue.set(issue);
    afterNextRender(
      { read: () => this.codeInput()?.nativeElement.focus() },
      { injector: this.injector },
    );
  }

  private failureMessage(error: unknown): string {
    const problem = problemOf(error);
    if (problem instanceof ApiProblem) {
      if (problem.kind === 'invalid-password')
        return $localize`:@@settings.password.invalid-current:A senha atual está incorreta.`;
      if (problem.kind === 'login-locked' || problem.status === 429)
        return $localize`:@@settings.password.locked:Muitas tentativas. Aguarde um pouco antes de tentar novamente.`;
      if (problem.status === 400)
        return $localize`:@@settings.password.invalid-new:Confira a nova senha e tente novamente.`;
      if (problem.status === 503 && this.codeSource())
        return $localize`:@@settings.password.code-unavailable:Não foi possível conferir o código agora. Tente novamente em instantes.`;
      if (problem.isNetwork)
        return $localize`:@@settings.password.network:Sem conexão. Tente novamente.`;
    }
    return $localize`:@@settings.password.failed:Não foi possível trocar a senha agora.`;
  }
}
