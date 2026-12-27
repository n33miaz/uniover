import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ShoppingActions } from './shopping-actions';
import { ShoppingBuyAgain } from './shopping-buy-again';
import { formatDay, formatMoney, formatQuantity } from './shopping-format';
import { ShoppingItemIcon } from './shopping-item-icon';
import { ShoppingOpening } from './shopping-opening';
import {
  closedPurchases,
  lineTotal,
  purchaseLines,
  type MarketRow,
  type Purchase,
} from './shopping-model';

/** O histórico: uma linha por compra fechada (dia, loja, total). Um toque abre o que foi comprado nela. */
@Component({
  selector: 'app-shopping-history-page',
  imports: [RouterLink, ShoppingBuyAgain, ShoppingItemIcon, ShoppingOpening],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./shopping-screen.css', './shopping-history.page.css'],
  template: `
    <section class="screen" [attr.data-screen-ready]="'shopping'">
      @if (actions.store()) {
        @if (history().length > 0) {
          <ul class="ui-group ui-rise">
            @for (past of history(); track past.id) {
              <li>
                <button
                  type="button"
                  class="ui-row trip"
                  [attr.aria-expanded]="selected() === past.id"
                  (click)="toggle(past)"
                >
                  <span class="ui-row-text">
                    <span class="ui-row-title">
                      @if (past.store) {
                        {{ past.store }}
                      } @else {
                        <ng-container i18n="@@shopping.history.no-store">Compra</ng-container>
                      }
                    </span>
                    <span class="ui-row-sub">{{ day(past) }}</span>
                  </span>
                  <strong class="money">{{ money(past.totalPaid) }}</strong>
                  <svg class="arrow" viewBox="0 0 24 24" aria-hidden="true">
                    <path [attr.d]="'M6 9l6 6 6-6'" />
                  </svg>
                </button>
                @if (selected() === past.id) {
                  <div class="ui-collapse" [animate.leave]="'leaving'">
                    <div class="ui-collapse-inner">
                      <ul class="lines">
                        @for (row of lines(); track row.product.id) {
                          <li class="detail">
                            <app-shopping-item-icon [product]="row.product" />
                            <span class="ui-row-text">
                              <span class="name">{{ row.product.name }}</span>
                              @if (sub(row); as text) {
                                <span class="ui-row-sub">{{ text }}</span>
                              }
                            </span>
                            @if (row.unitPrice !== null) {
                              <span class="money">{{
                                money(lineTotal(row.quantity, row.unitPrice))
                              }}</span>
                            }
                          </li>
                        } @empty {
                          <li class="hint none" i18n="@@shopping.history.no-items">
                            Sem itens guardados.
                          </li>
                        }
                      </ul>
                      @if (lines().length > 0) {
                        <app-shopping-buy-again [rows]="lines()" />
                      }
                    </div>
                  </div>
                }
              </li>
            }
          </ul>
        } @else {
          <div class="empty ui-rise">
            <span class="ui-tile lg" aria-hidden="true"
              ><svg viewBox="0 0 24 24">
                <path [attr.d]="'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 7v5l3 2'" /></svg
            ></span>
            <p i18n="@@shopping.history.empty">Nenhuma Compra Ainda</p>
            <a class="ui-btn" routerLink="/compras/mercado" i18n="@@shopping.market.title"
              >Mercado Agora</a
            >
          </div>
        }
      } @else {
        <app-shopping-opening [shape]="'history'" />
      }
    </section>
  `,
})
export class ShoppingHistoryPage {
  protected readonly lineTotal = lineTotal;
  protected readonly actions = inject(ShoppingActions);
  protected readonly selected = signal<string | null>(null);
  protected readonly history = computed(() => closedPurchases(this.actions.snapshot()));
  protected readonly lines = computed(() => {
    const id = this.selected();
    return id ? purchaseLines(this.actions.snapshot(), id).filter((row) => row.picked) : [];
  });

  protected toggle(purchase: Purchase): void {
    this.selected.update((current) => (current === purchase.id ? null : purchase.id));
  }

  protected money(value: number | null | undefined): string {
    return formatMoney(value ?? 0);
  }

  protected day(purchase: Purchase): string {
    return formatDay(purchase.closedAt);
  }

  protected sub(row: MarketRow): string {
    const parts: string[] = [];
    if (row.quantity !== 1 || row.product.unit) {
      const each = row.unitPrice !== null ? ` × ${formatMoney(row.unitPrice)}` : '';
      parts.push(formatQuantity(row.quantity, row.product.unit) + each);
    }
    if (row.promoNote) parts.push(row.promoNote);
    return parts.join(' · ');
  }
}
