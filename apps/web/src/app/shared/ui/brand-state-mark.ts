import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import {
  BRAND_CUTOUT,
  BRAND_HEADER_ICON_SIZE,
  BRAND_MARK_PATHS,
  BRAND_STATE_COLORS,
  BRAND_STATE_MOTION,
  BrandState,
  updateArrowPaths,
} from '../../core/brand/brand-state';
import { BRAND_MARK } from '../../core/brand/brand-mark';

/**
 * O ícone oficial do UniOver com o estado do agente: o selo no estilo da bandeja do PC, com geometria própria (verde, vermelho e, atualizando, o
 * recorte no canto inferior direito, aberto até a borda, com as duas setas girando; o recorte abre e fecha suave). Tem o tamanho de `--brand-icon-size` (24 px) e a
 * altura da linha do título quando posto numa grade com `align-items: center`.
 */
@Component({
  selector: 'app-brand-state-mark',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    // Com nome, é uma região de estado: o leitor de tela anuncia quando o agente muda. Sem nome, é só enfeite.
    '[attr.role]': 'label() ? "status" : null',
    '[attr.aria-hidden]': 'label() ? null : "true"',
    '[attr.aria-label]': 'label() || null',
    '[attr.title]': 'label() || null',
    '[attr.data-state]': 'state()',
    '[style.--brand-fade-ms]': 'motion.fadeMs + "ms"',
    '[style.--brand-spin-ms]': 'motion.spinMs + "ms"',
    '[class.open]': 'state() === "updating"',
  },
  template: `
    <svg class="badge" viewBox="0 0 512 512" aria-hidden="true" focusable="false">
      <rect width="512" height="512" [attr.rx]="mark.corner" [attr.fill]="color()" />
      <circle cx="256" cy="256" [attr.r]="mark.dot" fill="#fff" />
      @for (wave of waves; track wave) {
        <path
          [attr.d]="wave"
          fill="none"
          stroke="#fff"
          [attr.stroke-width]="mark.stroke"
          stroke-linecap="round"
        />
      }
    </svg>
    <svg class="arrows" viewBox="0 0 512 512" aria-hidden="true" focusable="false">
      <g class="spin">
        @for (arrow of arrows; track arrow.arc) {
          <path
            class="arc"
            [attr.d]="arrow.arc"
            fill="none"
            [attr.stroke]="color()"
            [attr.stroke-width]="cutout.arrowStroke"
            stroke-linecap="round"
          />
          <path
            class="head"
            [attr.d]="arrow.head"
            [attr.fill]="color()"
            [attr.stroke]="color()"
            [attr.stroke-width]="cutout.arrowHeadStroke"
            stroke-linejoin="round"
          />
        }
      </g>
    </svg>
    @if (label()) {
      <span class="ui-visually-hidden">{{ label() }}</span>
    }
  `,
  styles: `
    /* O quanto o recorte já abriu (0 a 1). Registrada, a transição interpola o número e o recorte abre e fecha suave. */
    @property --brand-open {
      syntax: '<number>';
      inherits: true;
      initial-value: 0;
    }
    :host {
      --brand-open: 0;
      position: relative;
      display: inline-block;
      width: var(--brand-icon-size, ${BRAND_HEADER_ICON_SIZE});
      height: var(--brand-icon-size, ${BRAND_HEADER_ICON_SIZE});
      flex: none;
      line-height: 0;
    }
    :host(.open) {
      --brand-open: 1;
    }
    svg {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      display: block;
    }
    /* Sem máscara não há recorte, e as setas (da cor do selo) sumiriam nele: fica o selo inteiro, parado. */
    .arrows {
      display: none;
    }
    @supports (mask-image: radial-gradient(#000, #000)) {
      /* O recorte de verdade: o selo some dentro do círculo e deixa ver o fundo da barra. Sem \`@property\`, o recorte
         abre e fecha de uma vez, sem a transição. */
      .badge {
        --hole: calc(
          var(--brand-icon-size, ${BRAND_HEADER_ICON_SIZE}) * ${BRAND_CUTOUT.radius / 512} *
            var(--brand-open)
        );
        --hole-x: ${(BRAND_CUTOUT.x / 512) * 100}%;
        --hole-y: ${(BRAND_CUTOUT.y / 512) * 100}%;
        mask-image: radial-gradient(
          circle at var(--hole-x) var(--hole-y),
          transparent var(--hole),
          #000 calc(var(--hole) + 0.5px)
        );
      }
      .arrows {
        display: block;
        opacity: var(--brand-open);
        transform-origin: ${(BRAND_CUTOUT.x / 512) * 100}% ${(BRAND_CUTOUT.y / 512) * 100}%;
        transform: scale(var(--brand-open));
      }
    }
    .spin {
      transform-box: view-box;
      transform-origin: ${BRAND_CUTOUT.x}px ${BRAND_CUTOUT.y}px;
    }
    @media (prefers-reduced-motion: no-preference) {
      :host {
        transition: --brand-open var(--brand-fade-ms, 320ms) var(--ease-out, ease-out);
      }
      /* As duas setas são iguais: meia volta basta, devagar no começo, rápida no meio e devagar no fim. */
      :host(.open) .spin {
        animation: brand-spin var(--brand-spin-ms, 1400ms) ease-in-out infinite;
      }
      @keyframes brand-spin {
        to {
          transform: rotate(180deg);
        }
      }
    }
  `,
})
export class BrandStateMark {
  protected readonly motion = inject(BRAND_STATE_MOTION);
  protected readonly cutout = BRAND_CUTOUT;
  protected readonly mark = BRAND_MARK;
  protected readonly waves = BRAND_MARK_PATHS;
  protected readonly arrows = updateArrowPaths();

  readonly state = input<BrandState>('unknown');
  /** O nome do estado para quem usa leitor de tela (e a dica ao parar o ponteiro). */
  readonly label = input<string>('');

  protected readonly color = computed(() => BRAND_STATE_COLORS[this.state()]);
}
