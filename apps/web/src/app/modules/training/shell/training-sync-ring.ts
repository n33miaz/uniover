import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { StatusDot } from '../../../shared/ui/status-dot';
import { TrainingSyncIndicator } from './training-sync-indicator';

/**
 * O estado da sincronização no topo do Treino, no lugar e no tamanho do ponto de estado da TV e do PC. Aqui cada estado tem
 * também a sua forma: em dia, o disco verde; sincronizando, o alvo com o arco que gira (parado com movimento reduzido);
 * pendente, o disco com o número; sem rede, que na academia é o normal, o anel cinza com um traço; erro, o disco vermelho com
 * "!". Tocar abre a folha com o estado; nunca dispara a sincronização.
 */
@Component({
  selector: 'app-training-sync-ring',
  imports: [StatusDot],
  template: `
    <button
      type="button"
      class="ring"
      [attr.data-state]="state()"
      [attr.aria-haspopup]="'dialog'"
      [attr.aria-label]="label()"
      (click)="indicator.sheetOpen.set(true)"
    >
      @if (state() === 'ok') {
        <app-status-dot [phase]="'connected'" />
      } @else {
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          @switch (state()) {
            @case ('busy') {
              <circle class="line faint" [attr.cx]="12" [attr.cy]="12" [attr.r]="9" />
              <circle class="line arc" [attr.cx]="12" [attr.cy]="12" [attr.r]="9" />
              <circle [attr.cx]="12" [attr.cy]="12" [attr.r]="4.5" />
            }
            @case ('offline') {
              <circle class="line" [attr.cx]="12" [attr.cy]="12" [attr.r]="8" />
              <path class="line" [attr.d]="'M8 12h8'" />
            }
            @default {
              <circle [attr.cx]="12" [attr.cy]="12" [attr.r]="9" />
              <text [attr.x]="12" [attr.y]="12.4">{{ mark() }}</text>
            }
          }
        </svg>
      }
    </button>
  `,
  styles: `
    :host {
      display: contents;
    }
    .ring {
      display: grid;
      place-items: center;
      width: var(--tap);
      height: var(--tap);
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: transparent;
      color: var(--a-ink2);
      cursor: pointer;
      touch-action: manipulation;
    }
    .ring:focus-visible {
      outline: 3px solid var(--a-accent);
      outline-offset: -3px;
    }
    svg {
      width: 1.5rem;
      height: 1.5rem;
    }
    circle {
      fill: currentColor;
    }
    .line {
      fill: none;
      stroke: currentColor;
      stroke-width: 3;
      stroke-linecap: round;
    }
    .faint {
      opacity: 0.25;
    }
    .arc {
      stroke-dasharray: 14 43;
      transform-origin: 12px 12px;
    }
    @media (prefers-reduced-motion: no-preference) {
      .arc {
        animation: ring-spin 900ms linear infinite;
      }
    }
    @keyframes ring-spin {
      to {
        transform: rotate(360deg);
      }
    }
    [data-state='busy'] {
      color: var(--a-ok);
    }
    [data-state='offline'] {
      color: var(--a-ink3);
    }
    text {
      fill: var(--a-surface);
      font: 800 11px/1 sans-serif;
      text-anchor: middle;
      dominant-baseline: central;
    }
    [data-state='pending'] {
      color: var(--a-warn);
    }
    [data-state='failed'] {
      color: var(--a-bad);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TrainingSyncRing {
  protected readonly indicator = inject(TrainingSyncIndicator);
  protected readonly state = this.indicator.state;

  /** O que vai escrito no disco: o que espera envio, ou o "!" do erro. */
  protected readonly mark = computed(() => {
    if (this.state() === 'failed') return '!';
    const count = this.indicator.count();
    return count > 9 ? '9+' : String(count);
  });

  protected readonly label = computed(() => {
    const count = this.indicator.count();
    switch (this.state()) {
      case 'busy':
        return $localize`:@@training.sync-ring.busy:Sincronizando. Toque para ver o estado.`;
      case 'pending':
        return count === 1
          ? $localize`:@@training.sync-ring.pending-one:1 alteração aguardando envio. Toque para ver o estado.`
          : $localize`:@@training.sync-ring.pending-many:${count}:count: alterações aguardando envio. Toque para ver o estado.`;
      case 'offline':
        return $localize`:@@training.sync-ring.offline:Sem rede. Toque para ver o estado.`;
      case 'failed':
        return $localize`:@@training.sync-ring.failed:Erro ao sincronizar. Toque para ver o estado.`;
      default:
        return $localize`:@@training.sync-ring.ok:Tudo sincronizado. Toque para ver o estado.`;
    }
  });
}
