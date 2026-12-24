import { DOCUMENT } from '@angular/common';
import {
  Component,
  DestroyRef,
  InjectionToken,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ApiProblem, isGuestPaused } from './api-problem';
import { AuthField } from './auth-field';
import { AuthLayout } from './auth-layout';
import { AuthBanner, AuthCountdown, AuthNotice, AuthTone } from './auth-notice';
import { AuthGlyphName } from './auth-glyph';
import { isPlausibleEmail } from './auth-validation';
import { QrLoginPanel } from './qr/qr-login-panel';
import { AuthService } from './auth.service';
import { createCountdown, describeWait, formatCountdown } from './countdown';
import { SessionState } from '../session/session-state';
import { SignOutMark } from './sign-out-mark';
import { safeNextUrl } from './next-url';
import { GoogleMark } from './google-mark';
import { ThemeToggle } from './theme-toggle';
import { VersionLine } from '../version/version-line';

type LoginError =
  | 'invalid'
  | 'bad-request'
  | 'network'
  | 'failed'
  | 'rate-limited'
  | 'paused'
  | 'sign-out-pending'
  | 'factor-required'
  | 'factor-invalid';

/** A partir de quantas entradas recusadas seguidas, nesta tela, o aviso também aconselha esperar. */
export const REFUSALS_BEFORE_WAIT_HINT = new InjectionToken<number>('REFUSALS_BEFORE_WAIT_HINT', {
  providedIn: 'root',
  factory: () => 3,
});

/**
 * Tela de entrada. A mensagem de erro é a mesma para toda entrada recusada, com ou sem conta (a API também não
 * distingue). Depois de entrar, volta para o `next` da URL só se for um caminho relativo da própria origem.
 *
 * Validação gentil: o aviso de um campo só aparece depois de ele perder o foco ou de um envio, nunca a cada tecla,
 * e o botão nunca fica desabilitado por campo vazio (ele leva ao aviso). Só desabilita enquanto envia e durante a
 * espera do limite de tentativas, que termina sozinha.
 */
@Component({
  selector: 'app-login-page',
  imports: [
    AuthLayout,
    AuthField,
    AuthNotice,
    QrLoginPanel,
    RouterLink,
    ThemeToggle,
    GoogleMark,
    VersionLine,
  ],
  templateUrl: './login.page.html',
  styleUrl: './login.page.css',
})
export class LoginPage {
  private readonly auth = inject(AuthService);
  private readonly session = inject(SessionState);
  private readonly signOut = inject(SignOutMark);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly doc = inject(DOCUMENT);
  private readonly injector = inject(Injector);

  private readonly emailField = viewChild.required<AuthField>('emailField');
  private readonly passwordField = viewChild.required<AuthField>('passwordField');
  private readonly notice = viewChild(AuthNotice);
  /** O QR de entrar pelo celular, quando aparece (só no computador), vai para o lado do formulário na janela larga. */
  private readonly qr = viewChild(QrLoginPanel);
  protected readonly hasQr = computed(() => this.qr()?.visible() ?? false);

  /** "Criar Conta" ou "Continuar com Google" foi tocado: ainda não existem, a tela só avisa que vêm aí. */
  protected readonly soon = signal(false);
  protected readonly email = signal('');
  protected readonly password = signal('');
  protected readonly factor = signal('');
  protected readonly factorRequired = signal(false);
  protected readonly emailTouched = signal(false);
  protected readonly passwordTouched = signal(false);
  protected readonly submitted = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<LoginError | null>(null);

  /** Entradas recusadas em sequência nesta tela, com qualquer e-mail: a tela conta sozinha, a API não informa nada. */
  private readonly refusals = signal(0);
  private readonly refusalsBeforeHint = inject(REFUSALS_BEFORE_WAIT_HINT);

  /** Espera do limite de tentativas por endereço. */
  private readonly wait = createCountdown();
  /** Quanto durou a espera que está correndo: dá a largura da barra e a frase para o leitor de tela. */
  protected readonly waitTotal = signal(0);
  protected readonly countdown = computed<AuthCountdown>(() => ({
    label: formatCountdown(this.wait.remaining()),
    words: describeWait(this.waitTotal()),
    total: this.waitTotal(),
  }));
  protected readonly blocked = computed(() => this.wait.remaining() > 0);

  protected readonly emailError = computed(() => {
    if (!this.emailTouched() && !this.submitted()) return null;
    const value = this.email().trim();
    if (value.length === 0) return $localize`:@@auth.login.email-required:Informe o seu e-mail.`;
    return isPlausibleEmail(value)
      ? null
      : $localize`:@@auth.login.email-format:Confira o e-mail: algo como nome@exemplo.com.`;
  });

  protected readonly passwordError = computed(() =>
    (this.passwordTouched() || this.submitted()) && this.password().length === 0
      ? $localize`:@@auth.login.password-required:Informe a sua senha.`
      : null,
  );

  protected readonly banner = computed<AuthBanner | null>(() => {
    // A sessão que acabou por pausa, ou sem o servidor confirmar a saída, já chega aqui avisada: o aviso vale até a
    // pessoa tentar entrar de novo (e o da saída some sozinho quando o servidor confirma).
    const error =
      this.error() ??
      (this.session.paused() ? 'paused' : this.signOut.pending() ? 'sign-out-pending' : null);
    if (!error) return null;
    switch (error) {
      case 'paused':
        return this.plain(
          'warn',
          'alert-circle',
          $localize`:@@auth.login.error.paused:Acesso Pausado`,
        );
      case 'sign-out-pending':
        return this.plain(
          'warn',
          'wifi-off',
          $localize`:@@auth.login.sign-out-pending:Você saiu, mas o servidor ainda não confirmou.`,
          $localize`:@@auth.login.sign-out-pending-detail:O app termina a saída quando a internet voltar.`,
        );
      case 'invalid':
        return this.plain(
          'bad',
          'alert-circle',
          $localize`:@@auth.login.error.invalid:E-mail ou senha incorretos.`,
          this.refusals() >= this.refusalsBeforeHint
            ? $localize`:@@auth.login.error.invalid-wait:Depois de várias tentativas, espere alguns minutos antes de tentar de novo.`
            : null,
        );
      case 'factor-required':
        return this.plain(
          'warn',
          'lock',
          $localize`:@@auth.login.factor-required:Informe o código do autenticador ou um código de recuperação.`,
        );
      case 'factor-invalid':
        return this.plain(
          'bad',
          'alert-circle',
          $localize`:@@auth.login.factor-invalid:Código inválido. Confira e tente novamente.`,
        );
      case 'bad-request':
        return this.plain(
          'bad',
          'alert-circle',
          $localize`:@@auth.login.error.bad-request:Confira o e-mail e a senha digitados.`,
        );
      case 'network':
        return this.plain(
          'warn',
          'wifi-off',
          $localize`:@@auth.login.error.network:Sem conexão com o servidor.`,
          $localize`:@@auth.login.error.network-detail:Verifique a sua internet e tente de novo.`,
        );
      case 'rate-limited':
        return this.waitBanner();
      default:
        return this.plain(
          'warn',
          'alert-circle',
          $localize`:@@auth.login.error.failed:Não foi possível entrar agora.`,
          $localize`:@@auth.login.error.failed-detail:Algo deu errado do nosso lado. Tente de novo em instantes.`,
        );
    }
  });

  private leaving = signal(false);
  private navigation: Promise<boolean> | null = null;
  protected readonly sending = computed(() => this.busy() || this.leaving());

  constructor() {
    // No computador o cursor já cai no e-mail. No celular não: focar sozinho abre o teclado e esconde a tela
    // antes de a pessoa ler qualquer coisa (e, para leitor de tela, pularia o título).
    afterNextRender(() => {
      const pointer = this.doc.defaultView?.matchMedia?.('(hover: hover) and (pointer: fine)');
      if (pointer?.matches) this.emailField().focus();
    });
    inject(DestroyRef).onDestroy(() => this.wait.stop());
    // Quem já tem sessão (cookie válido) não precisa digitar nada, nem quando ela se confirma depois (conferência que
    // demorou, entrada em outra aba): o destino abre assim que a sessão aparece.
    const checked = signal(false);
    void this.auth.init().then(() => checked.set(true));
    effect(() => {
      if (checked() && this.auth.status() === 'authenticated') untracked(() => void this.leave());
    });
  }

  /** O celular confirmou a entrada pelo QR e a sessão já está aberta: segue para o destino, como depois da senha. */
  protected onQrSignedIn(): void {
    void this.leave();
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    if (this.sending() || this.blocked()) return;
    this.submitted.set(true);
    this.error.set(null);
    // Campo inválido: o foco vai para o primeiro (a mensagem dele já está ligada ao campo).
    if (this.emailError()) return this.emailField().focus();
    if (this.passwordError()) return this.passwordField().focus();

    this.busy.set(true);
    try {
      if (this.factorRequired())
        await this.auth.login(this.email().trim(), this.password(), this.factor().trim());
      else await this.auth.login(this.email().trim(), this.password());
      this.password.set('');
      this.factor.set('');
      this.leaving.set(true);
      await this.leave();
      this.leaving.set(false);
    } catch (error) {
      this.fail(error);
    } finally {
      this.busy.set(false);
    }
  }

  private fail(error: unknown): void {
    const problem = error instanceof ApiProblem ? error : null;
    if (problem?.status === 429) {
      this.error.set('rate-limited');
      this.waitTotal.set(Math.max(0, Math.ceil(problem.retryAfterSeconds ?? 0)));
      this.wait.start(this.waitTotal());
    } else if (problem && isGuestPaused(problem)) {
      this.refusals.set(0);
      this.error.set('paused');
    } else if (problem?.kind === 'second-factor-required') {
      this.refusals.set(0);
      this.factorRequired.set(true);
      this.error.set('factor-required');
    } else if (problem?.kind === 'second-factor-invalid') {
      this.refusals.update((count) => count + 1);
      this.factorRequired.set(true);
      this.error.set('factor-invalid');
    } else if (problem?.status === 401) {
      this.refusals.update((count) => count + 1);
      this.error.set('invalid');
    } else if (problem?.status === 400) {
      this.error.set('bad-request');
    } else if (problem?.isNetwork) {
      this.error.set('network');
    } else {
      this.error.set('failed');
    }
    // O erro é anunciado (role="alert") e recebe o foco, para quem usa leitor de tela ou teclado.
    afterNextRender(() => this.notice()?.focus(), { injector: this.injector });
  }

  private plain(
    tone: AuthTone,
    icon: AuthGlyphName,
    heading: string,
    detail: string | null = null,
  ): AuthBanner {
    return { tone, role: 'alert', icon, heading, detail, waiting: false };
  }

  /**
   * Limite de tentativas por endereço: enquanto a espera corre, a faixa avisa e conta; quando ela acaba, a
   * mesma faixa vira "pronto" sozinha. Sem tempo informado pelo servidor não há contagem nem "pronto".
   */
  private waitBanner(): AuthBanner {
    if (this.waitTotal() > 0 && !this.blocked()) {
      return {
        tone: 'ok',
        role: 'status',
        icon: 'check-circle',
        heading: $localize`:@@auth.login.wait-over:Pronto, você já pode tentar de novo.`,
        detail: null,
        waiting: false,
      };
    }
    return {
      tone: 'warn',
      role: 'alert',
      icon: 'clock',
      heading: $localize`:@@auth.login.error.rate-limited:Muitas tentativas seguidas.`,
      detail: $localize`:@@auth.login.error.rate-limited-detail:Espere um pouco antes de tentar de novo.`,
      waiting: this.blocked(),
    };
  }

  /** Uma navegação só, venha de onde vier o aviso (senha, QR ou sessão que se confirmou). */
  private leave(): Promise<boolean> {
    const next = safeNextUrl(
      this.route.snapshot.queryParamMap.get('next'),
      this.doc.defaultView?.location.origin ?? 'http://localhost',
    );
    this.navigation ??= this.router.navigateByUrl(next ?? '/', { replaceUrl: true }).then(
      (done) => {
        if (!done) this.navigation = null;
        return done;
      },
      (error: unknown) => {
        this.navigation = null;
        throw error;
      },
    );
    return this.navigation;
  }
}
