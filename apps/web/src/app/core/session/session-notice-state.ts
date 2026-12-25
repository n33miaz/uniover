import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { AUTH_CONFIG } from '../auth/auth.service';
import { ResumeGrace } from '../connectivity/resume-grace';
import { QUIET_DROP_MS } from '../status/quiet-drop';
import { SessionState } from './session-state';

/** A frase do aviso "sessão a confirmar" na linha de aviso de quem desenha a sua (a da faixa do app está em `SessionNotice`). */
export function sessionPendingText(): string {
  return $localize`:@@session.pending:Sessão a confirmar. Assim que houver conexão o app confirma sozinho; nada foi apagado.`;
}

/**
 * Quando o aviso "sessão a confirmar" vale (`due`) e quem o desenha: a faixa do app (`SessionNotice`) ou, enquanto ela
 * estiver aberta, a página que tem a sua própria linha de aviso (`host`).
 *
 * Uma sessão que valia nesta página e perdeu o servidor só chega a "a confirmar" depois do silêncio de uma queda
 * (`QUIET_DROP_MS`, no `AuthService`): a troca do servidor não mostra aviso nenhum.
 *
 * Uma página que abre durante essa troca fica logo "a confirmar": se o aparelho já conhece uma conta, o aviso espera o
 * mesmo silêncio antes de aparecer. Só o aviso espera; o estado da sessão, e o que ele libera, não muda.
 *
 * Logo ao voltar ao app a renovação da sessão pode sair numa conexão já derrubada e falhar sem que nada esteja errado: se a
 * sessão ficou pendente na carência da volta (`ResumeGrace`), o aviso espera a carência e a repetição rápida da renovação
 * (`lostResponseRetryMs`) antes de aparecer; se a renovação deu certo nesse meio tempo, ele nunca chega a aparecer.
 */
@Injectable({ providedIn: 'root' })
export class SessionNoticeState {
  private readonly session = inject(SessionState);
  private readonly grace = inject(ResumeGrace);
  private readonly holdMs = inject(AUTH_CONFIG).lostResponseRetryMs + 1_500;
  /** A sessão ficou pendente na volta ao app: o aviso espera a repetição rápida antes de aparecer. */
  private readonly held = signal(false);

  /** A página abriu e a sessão ainda não teve resposta, dentro do silêncio de uma queda. */
  private readonly opening = signal(true);

  /** Há o que avisar, já passadas as esperas. */
  readonly due = computed(
    () =>
      this.session.status() === 'pending' &&
      !this.grace.active() &&
      !this.held() &&
      !(this.opening() && this.session.accountId() !== null),
  );

  private readonly hosts = signal(0);
  /** Uma página aberta desenha a sua própria linha de aviso: a faixa do app não aparece. */
  readonly hosted = computed(() => this.hosts() > 0);

  constructor() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let openingTimer: ReturnType<typeof setTimeout> | undefined;
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(timer);
      clearTimeout(openingTimer);
    });
    effect(() => {
      const status = this.session.status();
      untracked(() => {
        clearTimeout(openingTimer);
        if (status === 'unknown' || !this.opening()) return;
        if (status === 'pending') {
          openingTimer = setTimeout(() => this.opening.set(false), QUIET_DROP_MS);
        } else {
          this.opening.set(false);
        }
      });
    });
    effect(() => {
      const pending = this.session.status() === 'pending';
      untracked(() => {
        clearTimeout(timer);
        if (pending && this.grace.active()) {
          this.held.set(true);
          timer = setTimeout(() => this.held.set(false), this.holdMs);
        } else {
          this.held.set(false);
        }
      });
    });
  }

  /** Quem chama mostra o aviso na sua própria linha enquanto existir (chame onde `inject` funciona). */
  host(): void {
    this.hosts.update((count) => count + 1);
    inject(DestroyRef).onDestroy(() => this.hosts.update((count) => count - 1));
  }
}
