import { Component, InjectionToken, computed, inject, input } from '@angular/core';
import { TvPhase } from '../data/tv-status';
import { PcOffIcon } from './pc-off-icon';

/** As cores do ponto liso: verde funciona, amarelo ainda não respondeu, vermelho precisa de você, cinza desligado. */
export type StatusDotColor = 'green' | 'yellow' | 'red' | 'gray';

/**
 * Proposta de três cores (a que junta mais estados): verde = o controle funciona agora (conectada, só o controle
 * dormindo, buscando o estado ou a TV ligando); amarelo = a TV não respondeu e o controle tenta de novo; vermelho = não
 * funciona até alguém agir (sem rede, PC ou programa do PC desligado, reparo que falhou).
 */
export const STATUS_DOT_THREE_COLORS: Readonly<Record<TvPhase, StatusDotColor>> = {
  connected: 'green',
  sleeping: 'green',
  connecting: 'green',
  'no-reply': 'yellow',
  'agent-off': 'red',
  'pc-off': 'red',
  offline: 'red',
  attention: 'red',
};

/** Variante de quatro cores: igual à de três, mas PC e programa do PC desligados ficam cinza (nada quebrou). */
export const STATUS_DOT_FOUR_COLORS: Readonly<Record<TvPhase, StatusDotColor>> = {
  ...STATUS_DOT_THREE_COLORS,
  'agent-off': 'gray',
  'pc-off': 'gray',
};

export interface StatusDotLook {
  /**
   * `false` (hoje): cada fase com forma própria (anel do dormindo, arco que gira, exclamação, monitor). `true`: um
   * disco liso do mesmo tamanho em todas as fases, só a cor muda (pedido do dono, à espera da tabela aprovada).
   */
  readonly solid: boolean;
  /** Cor de cada fase quando o ponto é liso. */
  readonly colors: Readonly<Record<TvPhase, StatusDotColor>>;
}

export const TV_STATUS_DOT_LOOK = new InjectionToken<StatusDotLook>('TV_STATUS_DOT_LOOK', {
  providedIn: 'root',
  factory: () => ({ solid: false, colors: STATUS_DOT_THREE_COLORS }),
});

/**
 * Ponto de estado do controle. No desenho de hoje cada fase tem cor **e** forma próprias: conectada (cheio, verde),
 * dormindo (anel, azul-acinzentado), conectando (alvo com um arco que gira, verde), sem resposta (cheio com exclamação,
 * âmbar), agente desligado (círculo com traço, cinza), PC desligado (monitor dormindo, cinza), sem rede (círculo
 * cortado, vermelho) e atenção (exclamação, vermelho). Com `TV_STATUS_DOT_LOOK.solid` todas viram o mesmo disco liso,
 * do mesmo tamanho e parado, na cor da tabela. É decorativo: o nome do estado vem do botão ou do painel que o usa.
 */
@Component({
  selector: 'app-status-dot',
  imports: [PcOffIcon],
  template: `
    @if (look.solid) {
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        focusable="false"
        class="dot"
        [attr.data-phase]="phase()"
        [attr.data-color]="color()"
      >
        <circle cx="12" cy="12" r="8" class="fill" />
      </svg>
    } @else if (phase() === 'pc-off') {
      <app-pc-off-icon class="dot monitor" [attr.data-phase]="phase()" />
    } @else {
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        focusable="false"
        class="dot"
        [attr.data-phase]="phase()"
      >
        @switch (phase()) {
          @case ('connected') {
            <circle cx="12" cy="12" r="8" class="fill" />
          }
          @case ('sleeping') {
            <circle cx="12" cy="12" r="7" class="ring" />
          }
          @case ('connecting') {
            <circle cx="12" cy="12" r="9" class="ring track" />
            <path [attr.d]="'M12 3a9 9 0 0 1 9 9'" class="ring spin" />
            <circle cx="12" cy="12" r="4.5" class="fill" />
          }
          @case ('no-reply') {
            <circle cx="12" cy="12" r="8.5" class="fill" />
            <path [attr.d]="'M12 7v6'" class="glyph" />
            <path [attr.d]="'M12 16.5h.01'" class="glyph" />
          }
          @case ('agent-off') {
            <circle cx="12" cy="12" r="8" class="ring" />
            <path [attr.d]="'M8 12h8'" class="glyph-own" />
          }
          @case ('offline') {
            <circle cx="12" cy="12" r="8.5" class="fill" />
            <path [attr.d]="'M7.5 7.5l9 9'" class="glyph" />
          }
          @default {
            <circle cx="12" cy="12" r="8.5" class="fill" />
            <path [attr.d]="'M12 7v6'" class="glyph" />
            <path [attr.d]="'M12 16.5h.01'" class="glyph" />
          }
        }
      </svg>
    }
  `,
  styleUrl: './status-dot.css',
})
export class StatusDot {
  readonly phase = input.required<TvPhase>();
  protected readonly look = inject(TV_STATUS_DOT_LOOK);
  protected readonly color = computed(() => this.look.colors[this.phase()]);
}
