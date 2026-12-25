import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { LoadingFrame } from '../../shared/ui/skeleton/loading-frame';
import { Skeleton } from '../../shared/ui/skeleton/skeleton';
import { ShoppingSession } from './shopping-session';

/**
 * O que as telas que dependem das Compras do aparelho (Lista, Mercado Agora, Histórico e a entrada) mostram enquanto a
 * lista não abriu: a espera, na forma da tela, ou, se o banco do aparelho não abriu, o aviso com o botão de tentar de
 * novo. Detalhes não usa isto: gere pessoas, convites e importação pela API, sem o banco do aparelho, e segue aberta na
 * falha.
 */
@Component({
  selector: 'app-shopping-opening',
  imports: [LoadingFrame, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './shopping-screen.css',
  template: `
    @if (session.failed()) {
      <p class="ui-notice bad failed" role="alert">
        <span i18n="@@shopping.open-failed">Não foi possível abrir a lista neste aparelho.</span>
        <button type="button" class="ui-btn" (click)="session.retry()" i18n="@@shopping.open-retry">
          Tentar de Novo
        </button>
      </p>
    } @else {
      <app-loading-frame label="Abrindo a lista" i18n-label="@@shopping.loading">
        <div class="screen">
          @switch (shape()) {
            @case ('hub') {
              <div class="pair">
                <div appSkeleton class="tall"></div>
                <div appSkeleton class="tall"></div>
              </div>
            }
            @case ('market') {
              <div appSkeleton class="totals-shape"></div>
            }
            @case ('list') {
              <div appSkeleton class="go-shape"></div>
            }
          }
          <div class="ui-group">
            @for (row of rows; track row) {
              <div class="ui-row">
                @if (shape() !== 'history') {
                  <span appSkeleton class="ui-tile"></span>
                }
                <span appSkeleton class="line"></span>
              </div>
            }
          </div>
        </div>
      </app-loading-frame>
    }
  `,
  styles: `
    .pair {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: var(--space-3);
    }
    .tall {
      min-height: 140px;
      border-radius: var(--radius-lg);
    }
    .totals-shape {
      min-height: 96px;
      border-radius: var(--radius-lg);
    }
    .go-shape {
      min-height: var(--tap);
      border-radius: var(--radius);
    }
    .line {
      width: 60%;
    }
  `,
})
export class ShoppingOpening {
  protected readonly session = inject(ShoppingSession);
  /** A tela que espera: a forma ocupa o lugar do que vai chegar. */
  readonly shape = input<'hub' | 'list' | 'market' | 'history'>('list');
  protected readonly rows = [1, 2, 3];
}
