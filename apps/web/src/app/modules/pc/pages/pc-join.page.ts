import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink, UrlTree } from '@angular/router';
import { skip } from 'rxjs';
import { problemOf } from '../../../core/auth/api-problem';
import { AuthLayout } from '../../../core/auth/auth-layout';
import { AuthService } from '../../../core/auth/auth.service';
import { SessionState } from '../../../core/session/session-state';
import { Skeleton } from '../../../shared/ui/skeleton/skeleton';
import { PcShareApi } from '../data/pc-share-api';
import {
  PC_JOIN_PATH,
  PC_LINK_NAME_MAX,
  PcShareLinkInHand,
  type PcLinkAbout,
  readPcLink,
} from '../data/pc-share-link';
import { PcSharing } from '../data/pc-sharing';

type JoinState =
  | 'opening'
  | 'ask'
  | 'joining'
  | 'missing'
  | 'invalid'
  | 'forbidden'
  | 'closed'
  | 'offline'
  | 'failed';

/**
 * The way in by the link that shares a computer (`/pc/convite#secret`), with the rules of the one that shares a TV: outside
 * the shell and with no guard, the secret leaves the address and the history before anything else, signed out it goes through
 * the sign-in and comes back, and nothing is accepted without the tap, because the link works once. Whose computer it is and
 * what it allows come written in the link itself: the API only tells after accepting.
 */
@Component({
  selector: 'app-pc-join-page',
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
    ul,
    button {
      margin-bottom: var(--space-3);
    }
    .text {
      color: var(--a-ink2);
      text-align: center;
      text-wrap: balance;
      overflow-wrap: anywhere;
    }
    ul {
      margin-top: 0;
      padding: 0;
      list-style: none;
    }
    .bone {
      display: block;
      height: var(--tap);
      margin-bottom: var(--space-3);
      border-radius: var(--radius);
    }
    .bone:last-child {
      margin-bottom: 0;
    }
    /* The lines of the question, and the list with its label: the card is born with the height it will have. */
    .bone.lines {
      height: calc(3 * 1.4em);
    }
    .bone.lines.named {
      height: calc(2 * 1.4em);
    }
    .bone.list {
      height: calc(var(--rows) * 60px + 2px + 1.2 * var(--fs-label));
      border-radius: var(--radius-lg);
    }
  `,
  template: `
    <app-auth-layout [attr.data-screen-ready]="'pc'">
      <h1 i18n="@@pc.join.title">Um PC para Você</h1>
      @switch (state()) {
        @case ('opening') {
          <p class="ui-visually-hidden" role="status" i18n="@@pc.join.opening">Abrindo…</p>
          <span appSkeleton class="ui-wait bone lines" [class.named]="about()"></span>
          @if (about(); as link) {
            <span appSkeleton class="ui-wait bone list" [style.--rows]="link.scopes.length"></span>
          }
          <span appSkeleton class="ui-wait bone"></span>
          <span appSkeleton class="ui-wait bone"></span>
        }
        @case ('missing') {
          <p class="ui-notice warn" role="alert" i18n="@@pc.join.missing">
            O convite se perdeu no caminho. Abra o link de novo.
          </p>
        }
        @case ('invalid') {
          <p class="ui-notice warn" role="alert" i18n="@@pc.join.invalid">
            Este link não vale mais. Peça outro a quem compartilhou.
          </p>
        }
        @case ('forbidden') {
          <p class="ui-notice warn" role="alert" i18n="@@pc.join.forbidden">
            Sua conta ainda não usa o PC. Peça ao administrador para liberar e abra o link de novo.
          </p>
        }
        @case ('closed') {
          <p class="ui-notice warn" role="alert" i18n="@@pc.join.closed">
            Seu tempo de PC acabou por agora. Tente de novo mais tarde.
          </p>
        }
        @case ('offline') {
          <p class="ui-notice warn" role="alert" i18n="@@pc.join.offline">
            Sem sinal. Tente de novo quando voltar.
          </p>
        }
        @case ('failed') {
          <p class="ui-notice bad" role="alert" i18n="@@pc.join.failed">
            Não deu certo. Tente de novo.
          </p>
        }
      }
      <!-- What is offered stays while it accepts and after a failure that can be tried again: the card does not jump. -->
      @if (canAccept()) {
        @if (about(); as link) {
          <p class="text" i18n="@@pc.join.ask-named">
            <b>{{ link.owner }}</b> compartilhou <b>{{ link.pc }}</b> com você.
          </p>
          <h2 id="pc-join-can" class="ui-section-label" i18n="@@pc.join.can">Você vai poder</h2>
          <ul class="ui-group" aria-labelledby="pc-join-can">
            <li class="ui-row" i18n="@@pc.join.control">Usar o mouse, o teclado e a mídia</li>
            @if (link.scopes.includes('screen')) {
              <li class="ui-row" i18n="@@pc.join.screen">Ver a tela</li>
            }
            @if (link.scopes.includes('power')) {
              <li class="ui-row" i18n="@@pc.join.power">Desligar e reiniciar</li>
            }
          </ul>
        } @else {
          <p class="text" i18n="@@pc.join.ask">
            Alguém compartilhou um PC com você. Aceite para usar o controle com a sua conta.
          </p>
        }
        @if (state() === 'joining') {
          <p class="ui-visually-hidden" role="status" i18n="@@pc.join.joining">Aceitando…</p>
        }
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
              <span i18n="@@pc.join.joining">Aceitando…</span>
            }
            @case ('ask') {
              <span i18n="@@pc.join.accept">Aceitar o PC</span>
            }
            @default {
              <span i18n="@@pc.join.retry">Tentar de Novo</span>
            }
          }
        </button>
      }
      @if (state() !== 'opening') {
        <a
          class="ui-btn block"
          routerLink="/"
          [style.visibility]="state() === 'joining' ? 'hidden' : null"
          i18n="@@pc.join.home"
          >Ir para o Início</a
        >
      }
    </app-auth-layout>
  `,
})
export class PcJoinPage {
  private readonly api = inject(PcShareApi);
  private readonly sharing = inject(PcSharing);
  private readonly auth = inject(AuthService);
  private readonly session = inject(SessionState);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly inHand = inject(PcShareLinkInHand);
  private readonly nameMax = inject(PC_LINK_NAME_MAX);
  protected readonly state = signal<JoinState>('opening');
  protected readonly about = signal<PcLinkAbout | null>(null);
  protected readonly canAccept = computed(() =>
    ['ask', 'joining', 'closed', 'offline', 'failed'].includes(this.state()),
  );
  /** The current try: the answer to an earlier one (of another link, for example) no longer touches the page. */
  #attempt = 0;

  constructor() {
    this.open(this.route.snapshot.fragment);
    // Another link opened in the same tab only changes the fragment. The empty one, from cleaning the address, is ignored.
    this.route.fragment
      .pipe(skip(1), takeUntilDestroyed())
      .subscribe((next) => next && this.open(next));
  }

  private open(fragment: string | null): void {
    // All of this before any wait or navigation: the secret leaves the address now.
    const link = fragment ? readPcLink(fragment, this.nameMax) : null;
    const malformed = !!fragment && link === null;
    if (malformed) this.inHand.forget();
    else if (link) this.inHand.keep(link);
    if (fragment !== null || location.pathname !== PC_JOIN_PATH || location.search) {
      history.replaceState(null, '', PC_JOIN_PATH);
    }
    // The router still holds the address with the fragment, and would give it back on a navigation that failed.
    const forgotten =
      fragment !== null
        ? this.router.navigateByUrl(PC_JOIN_PATH, { replaceUrl: true }).catch(() => false)
        : Promise.resolve(true);
    void this.start(forgotten, malformed);
  }

  private async start(forgotten: Promise<unknown>, malformed: boolean): Promise<void> {
    const attempt = ++this.#attempt;
    this.state.set('opening');
    // Known already: the wait takes the shape of what will be asked.
    this.about.set(this.inHand.read()?.about ?? null);
    await forgotten;
    await this.auth.init();
    if (attempt !== this.#attempt) return;
    if (this.auth.status() === 'anonymous') {
      await this.goThrough(this.auth.loginUrlTree(PC_JOIN_PATH), attempt);
      return;
    }
    // A new account answers the question of the name first and comes back here, with the link still in memory.
    await this.auth.ensureUser();
    if (attempt !== this.#attempt) return;
    if (this.session.needsWelcome()) {
      await this.goThrough(this.auth.welcomeUrlTree(PC_JOIN_PATH), attempt);
      return;
    }
    const link = this.inHand.read();
    this.about.set(link?.about ?? null);
    this.state.set(link ? 'ask' : malformed ? 'invalid' : 'missing');
  }

  /**
   * To the sign-in or to the question of the name, which come back here. If that screen cannot open (an old shell), the
   * secret is let go: it would hold the reload that fixes it.
   */
  private async goThrough(screen: UrlTree, attempt: number): Promise<void> {
    try {
      // Cancelled is not a failure: the end of the session also leads to the sign-in, and the link is still good.
      await this.router.navigateByUrl(screen, { replaceUrl: true });
    } catch {
      if (attempt !== this.#attempt) return;
      this.refuse('missing');
    }
  }

  protected async accept(): Promise<void> {
    const link = this.inHand.read();
    if (!link || this.state() === 'joining') return;
    const attempt = ++this.#attempt;
    this.state.set('joining');
    try {
      const pc = await this.api.accept(link.secret);
      if (attempt !== this.#attempt) return;
      this.inHand.forget();
      void this.sharing.accepted(pc, link.about?.owner ?? '');
      await this.router.navigateByUrl('/pc', { replaceUrl: true });
    } catch (error) {
      if (attempt !== this.#attempt) return;
      const problem = problemOf(error);
      // The session ended halfway: the link stays in memory and is good on the way back from the sign-in.
      if (problem?.status === 401 && this.auth.status() === 'anonymous')
        await this.goThrough(this.auth.loginUrlTree(PC_JOIN_PATH), attempt);
      else if (problem?.isNetwork) this.state.set('offline');
      else if (problem?.status === 410 || problem?.status === 404) this.refuse('invalid');
      // Only the time of use is over (ADR 0051): the link is not spent and is good when it opens again.
      else if (problem?.kind === 'usage-time') this.state.set('closed');
      else if (problem?.status === 403) this.refuse('forbidden');
      else this.state.set('failed');
    }
  }

  private refuse(state: JoinState): void {
    this.inHand.forget();
    this.state.set(state);
  }
}
