import { problemOf } from '../auth/api-problem';
import { isServerErrorOfItsOwn } from '../offline-queue/classify-result';
import { DropWatch, GrowingRetry } from '../status/quiet-drop';

/** O servidor não foi alcançado (sem resposta, 502, 503, 504 ou a borda da rede): só isto muda ao tentar de novo. */
function isUnavailable(status: number | undefined): boolean {
  return status === 0 || (status !== undefined && status >= 500 && !isServerErrorOfItsOwn(status));
}

/** O que a repetição precisa da carência da volta ao app (`ResumeGrace`). */
export interface RetryGrace {
  active(): boolean;
  afterEnd(action: () => void): () => void;
}

/**
 * A regra única de "falhou: tenta de novo sozinho". Sem resposta logo ao voltar ao app, a tentativa sai quando a carência
 * acabar; servidor fora do ar, sai com pausas que crescem, até `stop()` (deu certo); recusa ou erro do próprio pedido não se
 * repete. Com a página oculta nada sai, e a volta ao app já pede a sua tentativa. Quem usa olha a rede dentro de `run`: sem
 * ela não envia nada, e o evento que a traz de volta recomeça.
 */
export class AutoRetry {
  private readonly growing = new GrowingRetry(() => this.fire());
  private readonly drop = new DropWatch();
  private cancelGrace: (() => void) | null = null;
  private closed = false;

  constructor(
    private readonly grace: RetryGrace,
    private readonly run: () => void,
  ) {}

  /** A queda é recente e há tentativa marcada: ainda não é hora de incomodar a pessoa (`QUIET_DROP_MS`). */
  get silent(): boolean {
    return this.drop.silent;
  }

  /** Marca a próxima tentativa, se ela adianta. Devolve se a falha é só da volta ao app, que não conta como erro. */
  failed(error: unknown): boolean {
    const status = problemOf(error)?.status;
    if (this.closed || !isUnavailable(status)) {
      this.stop();
      return false;
    }
    const resuming = this.grace.active();
    // O tempo em segundo plano não conta como queda: a espera em silêncio recomeça na volta.
    if (resuming) this.drop.settled();
    if (resuming && status === 0) {
      this.stop();
      this.cancelGrace = this.grace.afterEnd(() => {
        this.cancelGrace = null;
        this.fire();
      });
      return true;
    }
    this.drop.trouble();
    this.growing.plan();
    return false;
  }

  /** Deu certo, ou não há mais o que tentar: a próxima falha começa do zero. */
  stop(): void {
    this.growing.stop();
    this.drop.settled();
    this.cancelGrace?.();
    this.cancelGrace = null;
  }

  /** Quem usa saiu de cena: nem uma falha que ainda chegue marca outra tentativa. */
  close(): void {
    this.closed = true;
    this.stop();
  }

  private fire(): void {
    if (document.visibilityState === 'hidden') this.stop();
    else this.run();
  }
}
