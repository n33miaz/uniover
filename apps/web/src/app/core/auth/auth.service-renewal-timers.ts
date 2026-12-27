import type { SessionState } from '../session/session-state';
import { QUIET_DROP_MS } from '../status/quiet-drop';
import type { AuthConfig } from './auth-config';

/**
 * Os prazos da renovação da sessão: quando renovar, quando tentar de novo e por quanto tempo uma queda fica em silêncio.
 * Pertence ao `AuthService`, que cria um só e o para ao encerrar a sessão; `renew` dispara a renovação dele.
 */
export class RenewalTimers {
  private renewTimer: ReturnType<typeof setTimeout> | undefined;
  /** A próxima tentativa depois de uma renovação sem resposta útil, e quantas já falharam seguidas. */
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private failedRenewals = 0;
  /** O fim do silêncio de uma queda: só depois dele a sessão que valia passa a "a confirmar". */
  private quietTimer: ReturnType<typeof setTimeout> | undefined;
  private quietUntil: number | null = null;

  constructor(
    private readonly session: SessionState,
    private readonly config: AuthConfig,
    private readonly renew: () => void,
  ) {}

  scheduleRenewal(expiresInSeconds: number): void {
    clearTimeout(this.renewTimer);
    const delay = Math.max(1_000, Math.round(expiresInSeconds * 1_000 * this.config.renewAtRatio));
    this.renewTimer = setTimeout(() => this.renew(), delay);
  }

  /**
   * A renovação não teve resposta útil. Uma sessão que valia segue valendo por `QUIET_DROP_MS` (uma troca do servidor cabe
   * aí, e nenhuma tela muda); passado o prazo, ou sem sessão confirmada antes, fica "a confirmar".
   */
  holdSession(): void {
    if (this.session.status() !== 'authenticated') {
      this.session.setPending();
      return;
    }
    if (this.quietUntil !== null) return;
    this.quietUntil = Date.now() + QUIET_DROP_MS;
    this.quietTimer = setTimeout(() => this.session.setPending(), QUIET_DROP_MS);
  }

  /** Agenda a próxima tentativa, com o token ainda valendo ou não: nenhuma falha passageira deixa a sessão sem renovação. */
  scheduleRetry(delay?: number, replace = false): void {
    if (this.retryTimer !== undefined && !replace) return;
    clearTimeout(this.retryTimer);
    const wait = delay ?? Math.min(1_000 * 2 ** ++this.failedRenewals, this.config.pendingRetryMs);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      // O silêncio acabou com o token ainda valendo, e ele venceu depois: agora sim a sessão fica "a confirmar".
      if (this.quietUntil !== null && Date.now() >= this.quietUntil) this.session.setPending();
      if (this.session.status() !== 'anonymous') this.renew();
    }, wait);
  }

  /** Uma renovação espera a próxima tentativa (ou a sessão está por confirmar): tenta já. */
  renewIfWaiting(): void {
    if (this.retryTimer !== undefined || this.session.status() === 'pending') this.renew();
  }

  stopPendingRetry(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.failedRenewals = 0;
    clearTimeout(this.quietTimer);
    this.quietTimer = undefined;
    this.quietUntil = null;
  }

  stopTimers(): void {
    clearTimeout(this.renewTimer);
    this.renewTimer = undefined;
    this.stopPendingRetry();
  }
}
