import { Component, input, output } from '@angular/core';
import { StatusDot } from '../../../shared/ui/status-dot';
import { TvPhase } from '../../../shared/ui/status-phase';

/**
 * A faixa fina colada ao cabeçalho: o ponto de estado, uma frase curta e, quando há o que fazer, o "Tentar de Novo". A
 * linha que corre por baixo só existe enquanto o app tenta de novo.
 */
@Component({
  selector: 'app-tv-status-strip',
  imports: [StatusDot],
  template: `
    <app-status-dot class="dot" [phase]="phase()" />
    <p class="text" role="status">{{ text() }}</p>
    @if (canRetry()) {
      <button type="button" class="retry" (click)="retry.emit()">
        <span i18n="@@tv.reason.retry">Tentar de Novo</span>
      </button>
    }
    @if (busy()) {
      <i class="line" aria-hidden="true"></i>
    }
  `,
  styles: `
    :host {
      position: relative;
      display: flex;
      align-items: center;
      gap: 8px;
      min-height: var(--tv-strip-height, 44px);
      padding-inline: 12px;
      border-radius: var(--radius-sm, 8px);
      background: var(--a-warn-soft);
      color: var(--a-ink);
      font-size: 0.85rem;
      overflow: hidden;
    }
    .dot {
      flex: none;
      width: 16px;
      height: 16px;
      translate: -3px 0;
    }
    .text {
      flex: 1 1 auto;
      min-width: 0;
      margin: 0;
    }
    .retry {
      flex: none;
      min-height: var(--tap);
      padding: 0 6px;
      border: 0;
      background: none;
      color: var(--a-accent-ink);
      font: inherit;
      font-weight: 700;
      cursor: pointer;
    }
    .retry:focus-visible {
      outline-offset: -3px;
    }
    .line {
      position: absolute;
      inset: auto 0 0;
      height: var(--tv-strip-line, 2px);
      background: var(--a-warn);
    }
    @media (prefers-reduced-motion: no-preference) {
      .line {
        right: auto;
        width: 35%;
        animation: strip-line var(--tv-strip-line-ms, 1600ms) ease-in-out infinite;
      }
    }
    @keyframes strip-line {
      from {
        transform: translateX(-100%);
      }
      to {
        transform: translateX(300%);
      }
    }
  `,
})
export class StatusStrip {
  readonly phase = input.required<TvPhase>();
  readonly text = input.required<string>();
  readonly canRetry = input(false);
  /** O app está tentando de novo (sozinho ou a pedido). */
  readonly busy = input(false);
  readonly retry = output<void>();
}
