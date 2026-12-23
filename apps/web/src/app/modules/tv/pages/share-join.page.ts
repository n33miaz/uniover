import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { skip } from 'rxjs';
import { problemOf } from '../../../core/auth/api-problem';
import { AuthLayout } from '../../../core/auth/auth-layout';
import { AuthService } from '../../../core/auth/auth.service';
import { SessionState } from '../../../core/session/session-state';
import { TvSelection } from '../data/tv-selection';
import { TvShareApi } from '../data/tv-share-api';

/** A forma do segredo do link (Base64Url de 32 bytes, como o servidor o gera). */
const SHARE_SECRET = /^[A-Za-z0-9_-]{20,64}$/;

/** O endereço da tela, sempre sem o segredo: é o que fica no histórico e o que vai no `next` do login. */
export const SHARE_JOIN_PATH = '/tv/convite';

/** Onde o segredo espera enquanto a pessoa entra (só nesta aba; apagado com a resposta definitiva). */
export const SHARE_SECRET_KEY = 'uniover.tv.share';

type JoinState = 'opening' | 'ask' | 'joining' | 'invalid' | 'forbidden' | 'offline' | 'failed';

/**
 * A entrada pelo link que compartilha uma TV (`/tv/convite#segredo`). Fica fora da casca e sem guarda, como o convite das
 * Compras: antes de qualquer navegação a tela guarda o segredo nesta aba e tira o fragmento do endereço e do histórico, e
 * sem sessão manda para o login com `next=/tv/convite`. O link vale uma vez, então nada é aceito sem o toque no botão. Toda
 * recusa do link tem o mesmo texto; só a conta sem o módulo da TV tem o dela.
 */
@Component({
  selector: 'app-tv-share-join-page',
  imports: [AuthLayout, RouterLink],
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
    }
  `,
  template: `
    <app-auth-layout [attr.data-screen-ready]="'tv'">
      <h1 i18n="@@tv.join.title">Uma TV para Você</h1>
      @switch (state()) {
        @case ('opening') {
          <p class="text" role="status" i18n="@@tv.join.opening">Abrindo…</p>
        }
        @case ('ask') {
          <p class="text" i18n="@@tv.join.ask">
            Alguém compartilhou uma TV com você. Aceite para usar o controle com a sua conta.
          </p>
        }
        @case ('joining') {
          <p class="text" role="status" i18n="@@tv.join.joining">Aceitando…</p>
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
          <p class="ui-notice warn" role="alert" i18n="@@tv.join.failed">
            Não deu certo. Tente de novo.
          </p>
        }
      }
      @if (state() === 'ask') {
        <button
          type="button"
          class="ui-btn primary block"
          (click)="accept()"
          i18n="@@tv.join.accept"
        >
          Aceitar a TV
        </button>
      }
      @if (state() === 'offline' || state() === 'failed') {
        <button
          type="button"
          class="ui-btn primary block"
          (click)="accept()"
          i18n="@@tv.join.retry"
        >
          Tentar de Novo
        </button>
      }
      @if (state() !== 'opening' && state() !== 'joining') {
        <a class="ui-btn block" routerLink="/" i18n="@@tv.join.home">Ir para o Início</a>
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
  /** Só em memória, para o botão: nunca na tela. */
  #secret: string | null = null;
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
    if (fragment && SHARE_SECRET.test(fragment)) stash(fragment);
    if (fragment !== null || location.pathname !== SHARE_JOIN_PATH || location.search) {
      history.replaceState(null, '', SHARE_JOIN_PATH);
    }
    // O roteador ainda guarda o endereço com o fragmento e o devolveria à barra numa navegação que falhasse.
    const forgotten =
      fragment !== null
        ? this.router.navigateByUrl(SHARE_JOIN_PATH, { replaceUrl: true }).catch(() => false)
        : Promise.resolve(true);
    void this.start(forgotten);
  }

  private async start(forgotten: Promise<unknown>): Promise<void> {
    const attempt = ++this.#attempt;
    this.state.set('opening');
    await forgotten;
    await this.auth.init();
    if (attempt !== this.#attempt) return;
    if (this.auth.status() === 'anonymous') {
      await this.goToLogin();
      return;
    }
    // Conta nova: a pergunta do nome vem antes, e volta para cá (o segredo continua guardado nesta aba).
    await this.auth.ensureUser();
    if (attempt !== this.#attempt) return;
    if (this.session.needsWelcome()) {
      await this.router.navigateByUrl(this.auth.welcomeUrlTree(SHARE_JOIN_PATH), {
        replaceUrl: true,
      });
      return;
    }
    this.#secret = stashed();
    this.state.set(this.#secret ? 'ask' : 'invalid');
  }

  private goToLogin(): Promise<boolean> {
    return this.router.navigateByUrl(this.auth.loginUrlTree(SHARE_JOIN_PATH), { replaceUrl: true });
  }

  protected async accept(): Promise<void> {
    const secret = this.#secret;
    if (!secret || this.state() === 'joining') return;
    const attempt = ++this.#attempt;
    this.state.set('joining');
    try {
      const { tvId } = await this.api.accept(secret);
      if (attempt !== this.#attempt) return;
      forget();
      this.selection.prefer(tvId);
      await this.router.navigateByUrl('/tv', { replaceUrl: true });
    } catch (error) {
      if (attempt !== this.#attempt) return;
      const problem = problemOf(error);
      // A sessão acabou no meio: o segredo segue guardado nesta aba e vale na volta do login.
      if (problem?.status === 401 && this.auth.status() === 'anonymous') await this.goToLogin();
      else if (problem?.isNetwork) this.state.set('offline');
      else if (problem?.status === 410) this.refuse('invalid');
      else if (problem?.status === 403) this.refuse('forbidden');
      else this.state.set('failed');
    }
  }

  private refuse(state: JoinState): void {
    forget();
    this.#secret = null;
    this.state.set(state);
  }
}

function stash(secret: string): void {
  try {
    sessionStorage.setItem(SHARE_SECRET_KEY, secret);
  } catch {
    // Sem armazenamento (aba privada restrita) o link não atravessa o login: a tela diz que ele não vale.
  }
}

function stashed(): string | null {
  try {
    const secret = sessionStorage.getItem(SHARE_SECRET_KEY);
    return secret && SHARE_SECRET.test(secret) ? secret : null;
  } catch {
    return null;
  }
}

function forget(): void {
  try {
    sessionStorage.removeItem(SHARE_SECRET_KEY);
  } catch {
    // Sem armazenamento não há o que apagar.
  }
}
