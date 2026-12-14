import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import {
  BRAND_GEAR_TURN,
  BRAND_HEADER_ICON_SIZE,
  BRAND_STATE_MOTION,
} from '../../core/brand/brand-state';

/**
 * Dá à engrenagem do topo da Início o movimento da tecla de configurações do controle: ao passar o ponteiro ela gira 45
 * graus e, ao toque, um quarto de volta que volta suave. Envolve o ícone (`<app-brand-gear><app-home-glyph name="gear"
 * /></app-brand-gear>`) e ocupa todo o alvo de toque; o ícone tem o tamanho de `--brand-icon-size` (24 px), o mesmo
 * do ícone do UniOver do outro lado. Sem movimento para quem pediu menos.
 */
@Component({
  selector: 'app-brand-gear',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.fx]': 'playing()',
    '[style.--brand-turn-ms]': 'motion.turnMs + "ms"',
    '(pointerdown)': 'play()',
  },
  template: `<span class="turn"><ng-content /></span>`,
  styles: `
    :host {
      --brand-icon-size: ${BRAND_HEADER_ICON_SIZE};
      --glyph-size: var(--brand-icon-size);
      display: grid;
      place-items: center;
      width: 100%;
      height: 100%;
    }
    .turn {
      display: grid;
      place-items: center;
      line-height: 0;
    }
    @media (prefers-reduced-motion: no-preference) {
      .turn {
        transition: rotate 220ms var(--ease-out, ease-out);
      }
      @media (hover: hover) {
        :host(:hover) .turn {
          rotate: ${BRAND_GEAR_TURN.hoverDeg}deg;
        }
      }
      :host(.fx) .turn {
        animation: brand-gear-turn var(--brand-turn-ms, 480ms) var(--ease-out, ease-out);
      }
      /* Gira a mesma propriedade da passagem do ponteiro. O giro é de dentes inteiros: ao fim, o desenho é o do repouso
         e a volta não se vê. Sem suporte a \`rotate\`, a engrenagem fica parada. */
      @keyframes brand-gear-turn {
        from {
          rotate: 0deg;
        }
        to {
          rotate: ${BRAND_GEAR_TURN.tapDeg}deg;
        }
      }
    }
  `,
})
export class BrandGear {
  protected readonly motion = inject(BRAND_STATE_MOTION);
  protected readonly playing = signal(false);
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  protected play(): void {
    clearTimeout(this.timer);
    // Tirar e repor a classe recomeça a animação mesmo em toques seguidos.
    this.playing.set(false);
    this.timer = setTimeout(() => {
      this.playing.set(true);
      this.timer = setTimeout(() => this.playing.set(false), this.motion.turnMs);
    }, 0);
  }
}
