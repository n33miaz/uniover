import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { TV_CONFIG } from './tv-config';
import { TvStore } from './tv-store';

/**
 * O "Tentar de Novo" da tela: lê o estado outra vez e tenta acordar o controle. Com o PC desligado qualquer tecla faz o
 * mesmo, e a borda do anel dá uma volta por pedido: o que se toca durante a volta é absorvido, sem fila.
 */
@Injectable({ providedIn: 'root' })
export class TvRetry {
  private readonly store = inject(TvStore);
  private readonly config = inject(TV_CONFIG);
  private readonly _retrying = signal(false);
  private readonly _spinning = signal(false);
  private runs = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** Um pedido em andamento. */
  readonly retrying = this._retrying.asReadonly();
  /** A volta da borda em andamento. */
  readonly spinning = this._spinning.asReadonly();

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  async run(): Promise<void> {
    // A request to turn the TV on does not wait for the reading of the one before: the store takes one at a time.
    if (this._retrying() && !this.store.turnsOn()) return;
    this._retrying.set(true);
    const run = ++this.runs;
    const end = () => {
      if (run === this.runs) this._retrying.set(false);
    };
    // Sem resposta no prazo o botão volta; o que chegar depois ainda vale.
    const limit = setTimeout(end, this.config.retryMaxMs);
    try {
      // A TV to turn on needs no reading first: the agent reads its power before it presses anything.
      if (this.store.turnsOn()) await Promise.all([this.store.wake(), this.store.refresh()]);
      else {
        await this.store.refresh();
        await this.store.wake();
      }
    } finally {
      clearTimeout(limit);
      end();
    }
  }

  /** Um toque com o PC desligado (uma tecla, o OK ou o "Tentar de Novo" da faixa), ou o de ligar a TV. */
  press(): void {
    if (this.store.expectedPower() !== null) return;
    // Turning on is told by the power button alone: the border of the ring stays still.
    if (this.store.turnsOn()) {
      void this.run();
      return;
    }
    if (this._spinning()) return;
    this._spinning.set(true);
    // Sem anel na tela, ou com menos movimento, não há fim de animação: o tempo fecha a volta.
    this.timer = setTimeout(() => this.spinEnded(), this.config.retrySpinMs + SPIN_GRACE_MS);
    void this.run();
  }

  /** A borda terminou a volta: o próximo toque já vale. */
  spinEnded(): void {
    clearTimeout(this.timer);
    this._spinning.set(false);
  }
}

/** Folga do tempo de reserva, para o fim da animação chegar primeiro quando ela existe. */
const SPIN_GRACE_MS = 150;
