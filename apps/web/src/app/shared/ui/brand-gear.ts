import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  inject,
  signal,
} from '@angular/core';
import {
  BRAND_GEAR_TURN,
  BRAND_HEADER_ICON_SIZE,
  BRAND_STATE_MOTION,
} from '../../core/brand/brand-state';

/**
 * Dá à engrenagem do topo da Início o movimento da tecla de configurações do controle: ao passar o ponteiro ela gira 45
 * graus e, ao toque, um quarto de volta que volta suave. Envolve o ícone (`<app-brand-gear><app-home-glyph name="gear"
 * /></app-brand-gear>`) e ocupa todo o alvo de toque; o ícone tem o tamanho de `--brand-icon-size` (24 px), o mesmo
 * do ícone do UniOver do outro lado. Enter e Espaço no link ou botão que a envolve giram também. O toque acende ainda um
 * fundo redondo e suave, que some devagar. Sem movimento para quem pediu menos.
 */
@Component({
  selector: 'app-brand-gear',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.fx]': 'playing()',
    '[style.--brand-turn-ms]': 'motion.turnMs + "ms"',
    '[style.--brand-glow-in-ms]': 'motion.glowInMs + "ms"',
    '[style.--brand-glow-out-ms]': 'motion.glowOutMs + "ms"',
    '(pointerdown)': 'play()',
  },
  template: `<span class="turn"><ng-content /></span>`,
  styles: `
    :host {
      --brand-icon-size: ${BRAND_HEADER_ICON_SIZE};
      --glyph-size: var(--brand-icon-size);
      position: relative;
      isolation: isolate;
      display: grid;
      place-items: center;
      width: 100%;
      height: 100%;
    }
    :host::before {
      content: '';
      position: absolute;
      inset: 0;
      z-index: -1;
      border-radius: 50%;
      background: var(--a-accent-soft);
      opacity: 0;
    }
    :host(.fx)::before {
      opacity: 1;
    }
    .turn {
      display: grid;
      place-items: center;
      line-height: 0;
      /* O desenho não enche a caixa de 24 px como o ícone do outro lado: recua a diferença, sem tirar o fundo do centro. */
      translate: var(--brand-gear-shift, -1.25px) 0;
    }
    @media (prefers-reduced-motion: no-preference) {
      :host::before {
        transform: scale(0.2);
        transition:
          opacity var(--brand-glow-out-ms, 900ms) cubic-bezier(0.4, 0, 0.2, 1),
          transform 0s linear var(--brand-glow-out-ms, 900ms);
      }
      :host(.fx)::before {
        transform: none;
        transition:
          opacity var(--brand-glow-in-ms, 140ms) ease-out,
          transform calc(2 * var(--brand-glow-in-ms, 140ms)) cubic-bezier(0.2, 0.8, 0.2, 1);
      }
      .turn {
        transition: rotate 220ms var(--ease-out, ease-out);
      }
      @media (hover: hover) {
        :host(:hover) .turn {
          rotate: ${BRAND_GEAR_TURN.hoverDeg}deg;
        }
      }
      :host(.fx) .turn {
        animation: brand-gear-turn var(--brand-turn-ms, 480ms) cubic-bezier(0.22, 0.8, 0.24, 1);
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
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const destroyed = new AbortController();
    inject(DestroyRef).onDestroy(() => {
      destroyed.abort();
      clearTimeout(this.timer);
    });
    // O foco mora no link ou botão em volta, e a tecla não desce até aqui: quem a ouve é ele.
    afterNextRender(() =>
      host.closest<HTMLElement>('a, button')?.addEventListener(
        'keydown',
        (event) => {
          if (!event.repeat && (event.key === 'Enter' || event.key === ' ')) this.play();
        },
        { signal: destroyed.signal },
      ),
    );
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
