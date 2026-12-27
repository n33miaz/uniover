import type { QueueRuntime } from './queue-ports';

/** Intervalo do temporizador de reserva: só existe com pendência e página visível. */
export const POLL_INTERVAL_MS = 30_000;

/** O que os temporizadores leem do motor e o que chamam nele. */
export interface SyncEngineTimersSources {
  /** O motor não parou e a página está visível. */
  readonly active: () => boolean;
  /** Há pendência e sessão. */
  readonly waiting: () => boolean;
  readonly drain: () => void;
}

/**
 * Os dois temporizadores do motor de envio: o de reserva, que se repete, e o que acorda no prazo de um item. Cada motor cria
 * e limpa os seus.
 */
export class SyncEngineTimers {
  private pollTimer: unknown;
  private wakeTimer: unknown;

  constructor(
    private readonly runtime: QueueRuntime,
    private readonly sources: SyncEngineTimersSources,
  ) {}

  /** Temporizadores só existem com pendência, página visível e sessão; senão nada acorda o app nem o servidor. */
  update(): void {
    if (!this.sources.active() || !this.sources.waiting()) {
      this.clear();
      return;
    }
    this.pollTimer ??= this.runtime.setInterval(() => this.sources.drain(), POLL_INTERVAL_MS);
  }

  scheduleWake(at: number): void {
    if (this.wakeTimer !== undefined) this.runtime.clearTimeout(this.wakeTimer);
    this.wakeTimer = undefined;
    if (!this.sources.active()) return;
    this.wakeTimer = this.runtime.setTimeout(
      () => {
        this.wakeTimer = undefined;
        this.sources.drain();
      },
      Math.max(at - this.runtime.now(), 0),
    );
  }

  clear(): void {
    if (this.pollTimer !== undefined) this.runtime.clearInterval(this.pollTimer);
    if (this.wakeTimer !== undefined) this.runtime.clearTimeout(this.wakeTimer);
    this.pollTimer = undefined;
    this.wakeTimer = undefined;
  }
}
