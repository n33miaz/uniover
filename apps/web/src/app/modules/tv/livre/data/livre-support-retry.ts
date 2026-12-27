const DELAY_MS = 15_000;
const MAX_ATTEMPTS = 8;

/** O que a nova verificação precisa saber de quem a usa. */
export interface LivreSupportHost {
  /** A tela está aberta. */
  started(): boolean;
  /** O último estado diz que a TV não é compatível. */
  unsupported(): boolean;
  /** Há um pedido em andamento. */
  busy(): boolean;
  /** Muda quando a conta ou a TV trocam. */
  epoch(): number;
  /** Lê o estado de agora e o adota, se ainda for o de `epoch`. */
  check(epoch: number): Promise<void>;
}

/**
 * Nova verificação de uma TV dada como não compatível (ela pode ainda estar inicializando): uma de cada vez, com intervalo e
 * número de tentativas limitados.
 */
export class LivreSupportRetry {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;

  constructor(private readonly host: LivreSupportHost) {}

  schedule(): void {
    if (!this.host.started() || this.timer !== null || this.attempts >= MAX_ATTEMPTS) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.recheck();
    }, DELAY_MS);
  }

  /** Cancela a verificação marcada; as tentativas já feitas continuam contando. */
  clear(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }

  /** Volta a ter todas as tentativas. */
  rearm(): void {
    this.attempts = 0;
  }

  private async recheck(): Promise<void> {
    if (!this.host.started() || !this.host.unsupported()) return;
    if (this.host.busy()) {
      this.schedule();
      return;
    }
    this.attempts++;
    const epoch = this.host.epoch();
    try {
      await this.host.check(epoch);
    } catch {
      // A TV pode ainda estar inicializando; a próxima tentativa usa o mesmo estado na tela.
    } finally {
      if (this.host.started() && epoch === this.host.epoch() && this.host.unsupported()) {
        this.schedule();
      }
    }
  }
}
