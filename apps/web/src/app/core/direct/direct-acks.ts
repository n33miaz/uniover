import { HttpErrorResponse } from '@angular/common/http';
import { ACK_TIMEOUT_MS } from './direct-channel-timing';
import { failureFor } from './direct-failure';

/** O agente recusou a tecla da TV antes de entregá-la (fila cheia ou limite). A nuvem pode repetir sem duplicar. */
export class DirectRetryCloud extends Error {}

interface Pending {
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  /**
   * Uma recusa de antes da entrega (`busy`, `rate_limited`) pode ser repetida pela nuvem sem duplicar a ação. Só a TV: as teclas dela
   * não têm o código de operação que a nuvem usa para não repetir. No PC a mesma recusa segue como o 429 de sempre: repetir um
   * comando de entrada pela nuvem fecharia o canal.
   */
  readonly retryByCloud: boolean;
}

/** The commands sent through the channel that the agent has not answered yet. */
export class DirectAcks {
  private readonly pending = new Map<string, Pending>();

  get size(): number {
    return this.pending.size;
  }

  /**
   * Sends the command and waits for its answer; without one in time the result is uncertain (504). When `send` throws, nothing
   * is left waiting and the promise rejects with that error.
   */
  send(id: string, retryByCloud: boolean, send: () => void): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new HttpErrorResponse({ status: 504 }));
      }, ACK_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer, retryByCloud });
      try {
        send();
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  /** The `ack` of the agent; one for a command nobody waits for any more is ignored. */
  answer(id: string, message: Record<string, unknown>): void {
    const waiting = this.pending.get(id);
    if (!waiting) return;
    this.pending.delete(id);
    clearTimeout(waiting.timer);
    if (message['ok'] === true) waiting.resolve();
    else {
      const code = typeof message['c'] === 'string' ? message['c'] : undefined;
      // Na TV, estes dois códigos são recusas ANTES de a ponte entregar a tecla (fila cheia, limite): a nuvem repete sem duplicar.
      // Diferem de uma falha ou do silêncio depois da entrega, que seguem como resultado incerto.
      if (waiting.retryByCloud && (code === 'busy' || code === 'rate_limited')) {
        waiting.reject(new DirectRetryCloud());
      } else waiting.reject(failureFor(code));
    }
  }

  /** What was not answered is uncertain (504, never sent again). */
  failAll(): void {
    for (const [, waiting] of this.pending) {
      clearTimeout(waiting.timer);
      waiting.reject(new HttpErrorResponse({ status: 504 }));
    }
    this.pending.clear();
  }
}
