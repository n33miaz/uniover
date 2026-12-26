import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink, UrlTree } from '@angular/router';
import { skip } from 'rxjs';
import { problemOf } from '../../../core/auth/api-problem';
import { AuthLayout } from '../../../core/auth/auth-layout';
import { AuthService } from '../../../core/auth/auth.service';
import { SessionState } from '../../../core/session/session-state';
import { Skeleton } from '../../../shared/ui/skeleton/skeleton';
import { TvSelection } from '../data/tv-selection';
import { TvShareApi } from '../data/tv-share-api';
import { SHARE_JOIN_PATH, TvShareSecret } from '../data/tv-share-secret';

/** A forma do segredo do link (Base64Url de 32 bytes, como o servidor o gera). */
const SHARE_SECRET = /^[A-Za-z0-9_-]{20,64}$/;

type JoinState =
  'opening' | 'ask' | 'joining' | 'missing' | 'invalid' | 'forbidden' | 'offline' | 'failed';

/**
 * A entrada pelo link que compartilha uma TV (`/tv/convite#segredo`). Fica fora da casca e sem guarda, como o convite das
 * Compras: antes de qualquer navegação a tela guarda o segredo na memória (`TvShareSecret`) e tira o fragmento do endereço e
 * do histórico, e sem sessão manda para o login com `next=/tv/convite`. O link vale uma vez, então nada é aceito sem o toque
 * no botão. Toda recusa do link tem o mesmo texto; só a conta sem o módulo da TV tem o dela. Sem segredo (a página foi
 * recarregada no caminho) a tela pede para abrir o link de novo: ele não foi gasto.
 */
@Component({
  selector: 'app-tv-share-join-page',
  imports: [AuthLayout, RouterLink, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    h1 {
      margin-bottom: var(--space-5);
      font-size: var(--auth-title);
      font-weight: 750;
      letter-spacing: -0.02em;
      text-align: center;
      text-wrap: balance;
    }
    p,
    button {
      margin-bottom: var(--space-3);
    }
    .text {
      color: var(--a-ink2);
      text-align: center;
      text-wrap: balance;
    }
    .bone {
      display: block;
      height: var(--tap);
      margin-bottom: var(--space-3);
      border-radius: var(--radius);
    }
    /* As três linhas da pergunta: o cartão nasce com a altura que vai ter. */
    .bone.lines {
      height: calc(3 * 1.4em);
    }
  `,
  template: `
    <app-auth-layout [attr.data-screen-ready]="'tv'">
      <h1 i18n="@@tv.join.title">Uma TV para Você</h1>
      @switch (state()) {
        @case ('opening') {
          <p class="ui-visually-hidden" role="status" i18n="@@tv.join.opening">Abrindo…</p>
          <span appSkeleton class="ui-wait bone lines"></span>
          <span appSkeleton class="ui-wait bone"></span>
          <span appSkeleton class="ui-wait bone"></span>
        }
        @case ('ask') {
          <p class="text" i18n="@@tv.join.ask">
            Alguém compartilhou uma TV com você. Aceite para usar o controle com a sua conta.
          </p>
        }
        @case ('joining') {
          <p class="text" i18n="@@tv.join.ask">
            Alguém compartilhou uma TV com você. Aceite para usar o controle com a sua conta.
          </p>
          <p class="ui-visually-hidden" role="status" i18n="@@tv.join.joining">Aceitando…</p>
        }
        @case ('missing') {
          <p class="ui-notice warn" role="alert" i18n="@@tv.join.missing">
            O convite se perdeu no caminho. Abra o link de novo.
          </p>
        }
        @case ('invalid') {
          <p class="ui-notice warn" role="alert" i18n="@@tv.join.invalid">
            Este link não vale mais. Peça outro a quem compartilhou.
          </p>
        }
        @case ('forbidden') {
          <p class="ui-notice warn" role="alert" i18n="@@tv.join.forbidden">
            Sua conta ainda não usa a TV. Peça ao administrador para liberar e abra o link de novo.
          </p>
        }
        @case ('offline') {
          <p class="ui-notice warn" role="alert" i18n="@@tv.join.offline">
            Sem sinal. Tente de novo quando voltar.
          </p>
        }
        @case ('failed') {
          <p class="ui-notice bad" role="alert" i18n="@@tv.join.failed">
            Não deu certo. Tente de novo.
          </p>
        }
      }
      <!-- O mesmo botão do pedido ao fim dele: enquanto aceita ele fica no lugar, e o cartão não pula. -->
      @if (canAccept()) {
        <button
          type="button"
          class="ui-btn primary block"
          [disabled]="state() === 'joining'"
          [attr.aria-busy]="state() === 'joining'"
          (click)="accept()"
        >
          @switch (state()) {
            @case ('joining') {
              <span class="ui-spinner" aria-hidden="true"></span>
              <span i18n="@@tv.join.joining">Aceitando…</span>
            }
            @case ('ask') {
              <span i18n="@@tv.join.accept">Aceitar a TV</span>
            }
            @default {
              <span i18n="@@tv.join.retry">Tentar de Novo</span>
            }
          }
        </button>
      }
      @if (state() !== 'opening') {
        <a
          class="ui-btn block"
          routerLink="/"
          [style.visibility]="state() === 'joining' ? 'hidden' : null"
          i18n="@@tv.join.home"
          >Ir para o Início</a
        >
      }
    </app-auth-layout>
  `,
})
export class ShareJoinPage {
  private readonly api = inject(TvShareApi);
  private readonly auth = inject(AuthService);
  private readonly session = inject(SessionState);
  private readonly selection = inject(TvSelection);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly state = signal<JoinState>('opening');
  protected readonly canAccept = computed(() =>
    ['ask', 'joining', 'offline', 'failed'].includes(this.state()),
  );
  private readonly secret = inject(TvShareSecret);
  /** A tentativa atual: a resposta de uma anterior (de outro link, por exemplo) não mexe mais na tela nem no segredo. */
  #attempt = 0;

  constructor() {
    this.open(this.route.snapshot.fragment);
    // Outro link aberto na mesma aba só muda o fragmento. A emissão vazia, de tirar o segredo do endereço, é ignorada.
    this.route.fragment
      .pipe(skip(1), takeUntilDestroyed())
      .subscribe((next) => next && this.open(next));
  }

  private open(fragment: string | null): void {
    // Tudo isto antes de qualquer espera ou navegação: o segredo sai do endereço já.
    const malformed = !!fragment && !SHARE_SECRET.test(fragment);
    if (malformed) this.secret.forget();
    else if (fragment) this.secret.keep(fragment);
    if (fragment !== null || location.pathname !== SHARE_JOIN_PATH || location.search) {
      history.replaceState(null, '', SHARE_JOIN_PATH);
    }
    // O roteador ainda guarda o endereço com o fragmento e o devolveria à barra numa navegação que falhasse.
    const forgotten =
      fragment !== null
        ? this.router.navigateByUrl(SHARE_JOIN_PATH, { replaceUrl: true }).catch(() => false)
        : Promise.resolve(true);
    void this.start(forgotten, malformed);
  }

  private async start(forgotten: Promise<unknown>, malformed: boolean): Promise<void> {
    const attempt = ++this.#attempt;
    this.state.set('opening');
    await forgotten;
    await this.auth.init();
    if (attempt !== this.#attempt) return;
    if (this.auth.status() === 'anonymous') {
      await this.goThrough(this.auth.loginUrlTree(SHARE_JOIN_PATH), attempt);
      return;
    }
    // Conta nova: a pergunta do nome vem antes, e volta para cá (o segredo continua na memória).
    await this.auth.ensureUser();
    if (attempt !== this.#attempt) return;
    if (this.session.needsWelcome()) {
      await this.goThrough(this.auth.welcomeUrlTree(SHARE_JOIN_PATH), attempt);
      return;
    }
    this.state.set(this.secret.read() ? 'ask' : malformed ? 'invalid' : 'missing');
  }

  /**
   * Vai para a entrada ou para a pergunta do nome, que voltam para cá. Se a tela não abre (a casca é de uma versão antiga),
   * solta o segredo: ele seguraria a recarga que conserta isso, e a pessoa ficaria presa em "Abrindo…".
   */
  private async goThrough(screen: UrlTree, attempt: number): Promise<void> {
    try {
      // Cancelada não é falha: a própria sessão, ao acabar, também leva ao login, e o segredo segue valendo.
      await this.router.navigateByUrl(screen, { replaceUrl: true });
    } catch {
      if (attempt !== this.#attempt) return;
      this.secret.forget();
      this.state.set('missing');
    }
  }

  protected async accept(): Promise<void> {
    const secret = this.secret.read();
    if (!secret || this.state() === 'joining') return;
    const attempt = ++this.#attempt;
    this.state.set('joining');
    try {
      const { tvId } = await this.api.accept(secret);
      if (attempt !== this.#attempt) return;
      this.secret.forget();
      this.selection.prefer(tvId);
      await this.router.navigateByUrl('/tv', { replaceUrl: true });
    } catch (error) {
      if (attempt !== this.#attempt) return;
      const problem = problemOf(error);
      // A sessão acabou no meio: o segredo segue na memória e vale na volta do login.
      if (problem?.status === 401 && this.auth.status() === 'anonymous')
        await this.goThrough(this.auth.loginUrlTree(SHARE_JOIN_PATH), attempt);
      else if (problem?.isNetwork) this.state.set('offline');
      else if (problem?.status === 410) this.refuse('invalid');
      else if (problem?.status === 403) this.refuse('forbidden');
      else this.state.set('failed');
    }
  }

  private refuse(state: JoinState): void {
    this.secret.forget();
    this.state.set(state);
  }
}
