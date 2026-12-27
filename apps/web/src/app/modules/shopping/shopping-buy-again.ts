import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ShoppingActions, type BoughtAgain } from './shopping-actions';
import type { MarketRow } from './shopping-model';

/**
 * Dentro de uma compra passada: um toque põe na lista o que veio nela, diz quantos entraram e deixa desfazer. Com o
 * resultado à vista o botão fica parado, e o "Desfazer" aparece em outro lugar: um toque duplo não desfaz sem querer.
 */
@Component({
  selector: 'app-shopping-buy-again',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      type="button"
      class="ui-btn block"
      [disabled]="busy() || result() !== null"
      (click)="put()"
      i18n="@@shopping.again.put"
    >
      Pôr na Lista
    </button>
    <div class="result">
      <p role="status">{{ text() }}</p>
      @if (result()?.added?.length) {
        <button
          type="button"
          class="ui-btn"
          [disabled]="busy()"
          (click)="undo()"
          i18n="@@shopping.again.undo"
        >
          Desfazer
        </button>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
      padding: 0 var(--space-4) var(--space-3);
    }
    .result {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--space-3);
      font-size: var(--fs-small);
    }
    .result:has(p:not(:empty)) {
      margin-top: var(--space-2);
    }
    p {
      margin: 0;
    }
    .result .ui-btn {
      flex: none;
    }
  `,
})
export class ShoppingBuyAgain {
  /** O que veio na compra. */
  readonly rows = input.required<readonly MarketRow[]>();
  private readonly actions = inject(ShoppingActions);
  protected readonly busy = signal(false);
  protected readonly result = signal<BoughtAgain | null>(null);

  protected readonly text = computed(() => {
    const result = this.result();
    if (!result) return '';
    const added = result.added.length;
    const { already } = result;
    const parts: string[] = [];
    if (added === 1) parts.push($localize`:@@shopping.again.added-one:1 entrou`);
    if (added > 1) parts.push($localize`:@@shopping.again.added-many:${added}:count: entraram`);
    if (already === 1) parts.push($localize`:@@shopping.again.already-one:1 já estava`);
    if (already > 1) {
      parts.push($localize`:@@shopping.again.already-many:${already}:count: já estavam`);
    }
    return parts.join(' · ');
  });

  protected put(): Promise<void> {
    if (this.result()) return Promise.resolve();
    return this.once(async () => this.result.set(await this.actions.buyAgain(this.rows())));
  }

  protected undo(): Promise<void> {
    return this.once(async () => {
      await this.actions.undoBuyAgain(this.result()?.added ?? []);
      this.result.set(null);
    });
  }

  /** Um toque enquanto o anterior ainda grava não faz nada. */
  private async once(write: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await write();
    } finally {
      this.busy.set(false);
    }
  }
}
