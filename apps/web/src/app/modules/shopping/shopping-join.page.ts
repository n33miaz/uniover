import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { skip } from 'rxjs';
import { problemOf } from '../../core/auth/api-problem';
import { AuthLayout } from '../../core/auth/auth-layout';
import { AuthService } from '../../core/auth/auth.service';
import { SessionState } from '../../core/session/session-state';
import { ShoppingPeopleApi } from './shopping-people-api';

/** A forma do segredo do convite (o mesmo Base64Url de 32 bytes que o servidor gera). */
const INVITE_SECRET = /^[A-Za-z0-9_-]{20,64}$/;

/** O endereço da tela, sempre sem o segredo: é o que fica no histórico e o que vai no `next` do login. */
export const JOIN_PATH = '/compras/convite';

/** Onde o segredo espera enquanto a pessoa entra (só nesta aba; apagado com a resposta definitiva). */
export const JOIN_SECRET_KEY = 'uniover.shopping.invite';

function stash(secret: string): void {
  try {
    sessionStorage.setItem(JOIN_SECRET_KEY, secret);
  } catch {
    // Sem armazenamento (aba privada restrita): o segredo fica só em memória, e vale se a sessão já existir.
  }
}

function stashed(): string | null {
  try {
    const secret = sessionStorage.getItem(JOIN_SECRET_KEY);
    return secret && INVITE_SECRET.test(secret) ? secret : null;
  } catch {
    return null;
  }
}

/** O convite teve resposta definitiva (entrou, ou não adianta repetir): o segredo não fica guardado. */
function forget(): void {
  try {
    sessionStorage.removeItem(JOIN_SECRET_KEY);
  } catch {
    // Sem armazenamento não há o que apagar.
  }
}

type JoinState =
  'joining' | 'invalid' | 'elsewhere' | 'changed' | 'forbidden' | 'offline' | 'failed';

/**
 * A entrada pelo convite do grupo de Compras (`/compras/convite#segredo`, do link ou do QR). O segredo vem no
 * fragmento, que o navegador nunca envia a ninguém. A tela fica fora da casca e sem guarda (como `/convite`): guarda
 * nenhum chega a ver o fragmento, e ele nunca vai para o `?next=` do login nem da pergunta do nome. Antes de qualquer
 * navegação a tela guarda o segredo nesta aba (sessionStorage) e tira o fragmento do endereço e do histórico. Sem
 * sessão, vai para o login com `next=/compras/convite`; na volta, lê o segredo e o manda no corpo do pedido. Só uma
 * resposta definitiva o apaga: a sessão ainda por confirmar pode acabar durante o pedido, e o login precisa dele na
 * volta. Deu certo, segue para Compras.
 */
@Component({
  selector: 'app-shopping-join-page',
  imports: [AuthLayout, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './shopping-screen.css',
  // O título segue o das outras telas de entrada (tamanho dado pelo cartão, numa linha).
  styles: `
    h1 {
      margin-bottom: var(--space-5);
      font-size: var(--auth-title);
      font-weight: 750;
      letter-spacing: -0.02em;
      text-align: center;
      text-wrap: balance;
    }
    .messages {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
    }
    .joining {
      color: var(--a-ink2);
      text-align: center;
    }
  `,
  template: `
    <app-auth-layout [attr.data-screen-ready]="'shopping'">
      <h1 i18n="@@shopping.join.title">Convite para as Compras</h1>
      <div class="messages">
        @switch (state()) {
          @case ('joining') {
            <p class="joining" role="status" i18n="@@shopping.join.joining">Entrando no grupo…</p>
          }
          @case ('invalid') {
            <p class="ui-notice warn" role="alert" i18n="@@shopping.join.invalid">
              Este convite não vale mais. Peça outro a quem convidou.
            </p>
          }
          @case ('elsewhere') {
            <p class="ui-notice warn" role="alert" i18n="@@shopping.join.elsewhere">
              Você já tem uma lista com itens ou compras registradas. Tire todos os itens da lista
              ou saia do grupo em que está e tente de novo.
            </p>
          }
          @case ('changed') {
            <p class="ui-notice warn" role="alert" i18n="@@shopping.group-changed">
              A situação mudou. Tente de novo.
            </p>
          }
          @case ('forbidden') {
            <p class="ui-notice warn" role="alert" i18n="@@shopping.join.forbidden">
              Sua conta ainda não usa as Compras. Peça a quem convidou para liberar.
            </p>
          }
          @case ('offline') {
            <p class="ui-notice warn" role="alert" i18n="@@shopping.people.offline">
              Sem sinal. Tente de novo quando voltar.
            </p>
          }
          @case ('failed') {
            <p class="ui-notice warn" role="alert" i18n="@@shopping.people.failed">
              Não deu certo. Tente de novo.
            </p>
          }
        }
        @if (state() === 'changed' || state() === 'offline' || state() === 'failed') {
          <button
            type="button"
            class="ui-btn primary block"
            (click)="join()"
            i18n="@@shopping.join.retry"
          >
            Tentar de Novo
          </button>
        }
        @if (state() !== 'joining') {
          <a class="ui-btn block" routerLink="/" i18n="@@shopping.join.home">Ir para o Início</a>
        }
      </div>
    </app-auth-layout>
  `,
})
export class ShoppingJoinPage {
  private readonly api = inject(ShoppingPeopleApi);
  private readonly auth = inject(AuthService);
  private readonly session = inject(SessionState);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly state = signal<JoinState>('joining');
  /** Depois de lido do armazenamento, só em memória (para o "Tentar de novo"): nunca na tela. */
  #secret: string | null = null;
  /** A tentativa atual: a resposta de uma anterior (de outro link, por exemplo) não mexe mais na tela nem no segredo. */
  #attempt = 0;

  constructor() {
    this.open(this.route.snapshot.fragment);
    // Outro link aberto na mesma aba só muda o fragmento: a tela acompanha. (A emissão vazia que vem de tirar o segredo
    // do endereço é ignorada.)
    this.route.fragment
      .pipe(skip(1), takeUntilDestroyed())
      .subscribe((next) => next && this.open(next));
  }

  private open(fragment: string | null): void {
    // Tudo isto antes de qualquer espera ou navegação: o segredo sai do endereço já.
    if (fragment && INVITE_SECRET.test(fragment)) stash(fragment);
    if (fragment !== null || location.pathname !== JOIN_PATH || location.search) {
      history.replaceState(null, '', JOIN_PATH);
    }
    // O roteador ainda guarda o endereço com o fragmento e o devolveria à barra numa navegação que falhasse (sem sinal,
    // por exemplo). Navegar para o mesmo caminho limpo o faz esquecer; a tela continua a mesma.
    const forgotten =
      fragment !== null
        ? this.router.navigateByUrl(JOIN_PATH, { replaceUrl: true }).catch(() => false)
        : Promise.resolve(true);
    void this.start(forgotten);
  }

  private async start(forgotten: Promise<unknown>): Promise<void> {
    const attempt = ++this.#attempt;
    this.state.set('joining');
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
      await this.router.navigateByUrl(this.auth.welcomeUrlTree(JOIN_PATH), { replaceUrl: true });
      return;
    }
    this.#secret = stashed();
    await this.join();
  }

  private goToLogin(): Promise<boolean> {
    return this.router.navigateByUrl(this.auth.loginUrlTree(JOIN_PATH), { replaceUrl: true });
  }

  protected async join(): Promise<void> {
    const secret = this.#secret;
    if (!secret) {
      this.state.set('invalid');
      return;
    }
    const attempt = ++this.#attempt;
    this.state.set('joining');
    try {
      await this.api.acceptInvite(secret);
      if (attempt !== this.#attempt) return;
      forget();
      await this.router.navigateByUrl('/compras', { replaceUrl: true });
    } catch (error) {
      if (attempt !== this.#attempt) return;
      const problem = problemOf(error);
      // A sessão por confirmar não existia: o segredo segue guardado nesta aba e vale na volta do login.
      if (problem?.status === 401 && this.auth.status() === 'anonymous') {
        await this.goToLogin();
        return;
      }
      if (problem?.isNetwork) this.state.set('offline');
      else if (problem?.status === 410) this.refuse('invalid');
      else if (problem?.status === 403) this.refuse('forbidden');
      else if (problem?.kind === 'shopping-member-in-another-group') this.refuse('elsewhere');
      else if (problem?.kind === 'shopping-group-changed') this.state.set('changed');
      else this.state.set('failed');
    }
  }

  private refuse(state: JoinState): void {
    forget();
    this.state.set(state);
  }
}
