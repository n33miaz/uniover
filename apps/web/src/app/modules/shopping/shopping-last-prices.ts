import { signal } from '@angular/core';
import { marketRows, openPurchase, type Snapshot } from './shopping-model';

/**
 * O preço pago da última vez, por produto, na compra aberta: cada preço é consultado ao transport uma vez só por
 * compra (mudou a compra, a consulta recomeça). Falhar num produto não atrapalha os outros nem invalida a compra.
 */
export class LastPrices {
  readonly prices = signal<ReadonlyMap<string, number>>(new Map());
  private purchase: string | null = null;
  private readonly priced = new Set<string>();
  private closed = false;

  /** A tela fechou (troca de conta ou saída da tela): nada mais desta compra é consultado. */
  close(): void {
    this.closed = true;
  }

  /** Troca de grupo ou de compra aberta: os preços dela ainda não foram consultados. */
  reset(): void {
    this.priced.clear();
    this.prices.set(new Map());
  }

  /**
   * Consulta o preço de cada produto da compra aberta que ainda não foi consultado no `snapshot` (o retrato da tela,
   * com o que ainda está pendente). Falhar aqui não atrapalha nada.
   */
  async refresh(
    snapshot: Snapshot,
    lastPrice: (productId: string) => Promise<number | null>,
  ): Promise<void> {
    const purchase = openPurchase(snapshot);
    if (!purchase) return;
    if (this.purchase !== purchase.id) {
      this.purchase = purchase.id;
      this.priced.clear();
      this.prices.set(new Map());
    }
    const wanted = marketRows(snapshot, purchase)
      .map((row) => row.product.id)
      .filter((id) => !this.priced.has(id));
    for (const id of wanted) this.priced.add(id);
    await Promise.all(
      wanted.map(async (id) => {
        try {
          const price = await lastPrice(id);
          if (price !== null && !this.closed) {
            this.prices.update((current) => new Map(current).set(id, price));
          }
        } catch {
          this.priced.delete(id);
        }
      }),
    );
  }
}
