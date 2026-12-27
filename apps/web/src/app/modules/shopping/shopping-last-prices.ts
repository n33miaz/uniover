import { signal } from '@angular/core';
import type { Snapshot } from './shopping-model';

/**
 * A forma que o `ShoppingStore` ainda usa. Nada aqui consulta o servidor: o último preço sai do retrato do aparelho, em
 * `lastPrices` (`shopping-model.ts`), e é de lá que a tela o lê.
 */
export class LastPrices {
  /** Sempre vazio. */
  readonly prices = signal<ReadonlyMap<string, number>>(new Map()).asReadonly();

  readonly refresh: (
    snapshot: Snapshot,
    lastPrice: (productId: string) => Promise<number | null>,
  ) => Promise<void> = () => Promise.resolve();

  close(): void {
    // Nada em andamento para parar.
  }

  reset(): void {
    // Nada guardado para esquecer.
  }
}
