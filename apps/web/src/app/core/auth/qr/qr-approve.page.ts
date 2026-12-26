import { Location } from '@angular/common';
import {
  Component,
  DestroyRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { ApiProblem, isStepUpRequired, problemOf } from '../api-problem';
import { AuthApi, QrLoginInfo } from '../auth-api';
import { AuthField } from '../auth-field';
import { AuthGlyph } from '../auth-glyph';
import { AuthLayout } from '../auth-layout';
import { AuthService } from '../auth.service';
import { deviceLabel } from './device-label';
import { QrApproveSkeleton } from './qr-approve-skeleton';

type View = 'loading' | 'ready' | 'invalid' | 'approved' | 'denied' | 'error';
type Problem = 'wrong-password' | 'locked' | 'network' | 'failed';

/** Um código aberto nesta tela. A identidade do objeto diz se uma resposta ainda é do que está à vista. */
interface Visit {
  readonly code: string;
}

/**
 * Tela do CELULAR (já com sessão) aberta pelo link do QR que um computador mostra: diz o que se sabe do computador e pede
 * a confirmação. Quem confirma entrega ao computador uma sessão inteira da conta, então o texto avisa para só confirmar
 * se foi a própria pessoa que abriu o QR, e a prova que a API pede (passkey ou senha) vem aqui, no celular, nunca no
 * computador. O código vem do `?codigo=`; outro código no mesmo endereço (o app instalado recebe o link na janela já aberta)
 * recomeça a tela.
 */
@Component({
  selector: 'app-qr-approve-page',
  imports: [AuthLayout, AuthField, AuthGlyph, QrApproveSkeleton, RouterLink],
  templateUrl: './qr-approve.page.html',
  styleUrl: './qr-approve.page.css',
})
export class QrApprovePage {
  private readonly api = inject(AuthApi);
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly injector = inject(Injector);
  private readonly location = inject(Location);

  private readonly passwordField = viewChild(AuthField);

  private visit: Visit | null = null;

  protected readonly view = signal<View>('loading');
  protected readonly info = signal<QrLoginInfo | null>(null);
  protected readonly busy = signal(false);
  protected readonly problem = signal<Problem | null>(null);
  protected readonly password = signal('');
  protected readonly passwordTouched = signal(false);

  /**
   * O código veio da folha "Atualizar Nome e Ícone" deste app (ADR 0055): a tela fala do app novo, não de um computador. Vem do
   * estado da navegação, que um link de fora não consegue escrever.
   */
  protected readonly newApp = signal(false);

  protected readonly device = computed(
    () =>
      deviceLabel(this.info()?.userAgent) ??
      (this.newApp()
        ? $localize`:@@auth.code.device-unknown:Aparelho desconhecido`
        : $localize`:@@auth.qr.device-unknown:Computador desconhecido`),
  );
  protected readonly needsPassword = computed(() => this.info()?.verification === 'password');
  protected readonly passwordError = computed(() => {
    if (this.problem() === 'wrong-password') {
      return $localize`:@@auth.qr.password-wrong:Senha incorreta.`;
    }
    return this.passwordTouched() && this.password().length === 0
      ? $localize`:@@auth.qr.password-required:Informe a sua senha.`
      : null;
  });

  constructor() {
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const code = params.get('codigo') ?? '';
      // O mesmo código de novo, ou um endereço sem código, deixa a tela como está.
      if (this.visit && (!code || code === this.visit.code)) return;
      this.open({ code });
    });
    // Fora da tela não há dados à vista: nada mais é aprovado daqui.
    inject(DestroyRef).onDestroy(() => (this.visit = null));
  }

  /** Deixa a tela como nova para o código e lê o que se sabe dele. */
  private open(visit: Visit): void {
    this.visit = visit;
    this.newApp.set((this.location.getState() as { newApp?: boolean } | null)?.newApp === true);
    this.view.set(visit.code ? 'loading' : 'invalid');
    this.info.set(null);
    this.busy.set(false);
    this.problem.set(null);
    this.password.set('');
    this.passwordTouched.set(false);
    if (visit.code) void this.load(visit);
  }

  private async load(visit: Visit): Promise<void> {
    try {
      const info = await this.auth.authorized((token) => this.api.qrInfo(token, visit.code), {
        stepUp: false,
      });
      if (this.visit !== visit) return;
      this.info.set(info);
      this.view.set('ready');
    } catch (error) {
      if (this.visit !== visit) return;
      this.view.set(this.isInvalid(error) ? 'invalid' : 'error');
    }
  }

  /** O código cujos dados estão à vista e podem ser respondidos agora, ou `null`. */
  private answerable(): Visit | null {
    return this.view() === 'ready' && !this.busy() ? this.visit : null;
  }

  protected async confirm(): Promise<void> {
    const visit = this.answerable();
    if (!visit) return;
    this.problem.set(null);
    if (this.needsPassword() && this.password().length === 0) {
      this.passwordTouched.set(true);
      this.passwordField()?.focus();
      return;
    }
    this.busy.set(true);
    try {
      // Com passkey a API responde "confirmação necessária": o `authorized` abre o diálogo e repete o pedido.
      const password = this.needsPassword() ? this.password() : null;
      await this.auth.authorized(async (token) => {
        // A renovação da sessão e a passkey levam tempo: se outro código tomou a tela, a aprovação deste não sai mais.
        if (this.visit === visit) await this.api.qrApprove(token, visit.code, password);
      });
      if (this.visit !== visit) return;
      this.password.set('');
      this.view.set('approved');
    } catch (error) {
      if (this.visit === visit) await this.failConfirm(error, visit);
    } finally {
      if (this.visit === visit) this.busy.set(false);
    }
  }

  protected async deny(): Promise<void> {
    const visit = this.answerable();
    if (!visit) return;
    this.busy.set(true);
    try {
      await this.auth.authorized((token) => this.api.qrDeny(token, visit.code), { stepUp: false });
      if (this.visit === visit) this.view.set('denied');
    } catch (error) {
      if (this.visit !== visit) return;
      if (this.isInvalid(error)) this.view.set('invalid');
      else this.problem.set(problemOf(error)?.isNetwork ? 'network' : 'failed');
    } finally {
      if (this.visit === visit) this.busy.set(false);
    }
  }

  private async failConfirm(error: unknown, visit: Visit): Promise<void> {
    const problem = error instanceof ApiProblem ? error : problemOf(error);
    if (!problem) return void this.problem.set('failed');
    if (this.isInvalid(problem)) return void this.view.set('invalid');
    if (problem.isNetwork) return void this.problem.set('network');
    // Passkey cancelada ou recusada no diálogo: a pessoa só decidiu não confirmar, o botão segue ali.
    if (isStepUpRequired(problem)) return;
    if (problem.kind === 'invalid-password') {
      this.problem.set('wrong-password');
      this.password.set('');
      afterNextRender(() => this.passwordField()?.focus(), { injector: this.injector });
      return;
    }
    if (problem.kind === 'qr-reauth-required') {
      // A sessão envelheceu entre abrir a tela e confirmar: relê o que é preciso (agora a senha).
      await this.load(visit);
      return;
    }
    this.problem.set(problem.status === 429 ? 'locked' : 'failed');
  }

  private isInvalid(error: unknown): boolean {
    const problem = problemOf(error);
    return problem?.status === 410 || problem?.status === 400;
  }
}
