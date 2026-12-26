import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { PcStore } from '../data/pc-store';

/** Faixa (anterior e próxima), salto de 10 segundos (voltar e avançar) e, no meio, tocar e pausar. */
export type TransportAction = 'previous' | 'back' | 'toggle' | 'forward' | 'next';

export interface TransportKey {
  readonly action: TransportAction;
  readonly label: string;
  /** Desliga o botão além do PC ausente (o Alt do "Trocar janela" segurado). */
  readonly disabled?: boolean;
  readonly press: () => void;
}

const DRAWINGS: Readonly<Record<TransportAction, string>> = {
  previous: 'M7 6v12M18 6.5v11L9.5 12z',
  back: 'M6.7 7.2A7.5 7.5 0 1 0 12 5M14.5 2.5 12 5l2.5 2.5',
  toggle: 'M7 5.5v13L17.5 12z',
  forward: 'M17.3 7.2A7.5 7.5 0 1 1 12 5M9.5 2.5 12 5 9.5 7.5',
  next: 'M17 6v12M6 6.5v11L14.5 12z',
};
const PAUSE = 'M7 5.5h3v13H7zM14 5.5h3v13h-3z';

/**
 * Os botões grandes de reprodução, numa fileira: os cinco do tocador da Mídia ou os três de um controle por programa. Quem usa
 * diz quais são e o que cada toque manda; aqui só estão o desenho e o estado desligado.
 */
@Component({
  selector: 'app-pc-transport',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.five]': 'keys().length > 3' },
  template: `
    @for (key of keys(); track key.action) {
      <button
        type="button"
        class="round"
        [class.big]="key.action === 'toggle'"
        [attr.data-action]="key.action"
        [attr.aria-label]="key.label"
        [disabled]="!store.canSend() || key.disabled"
        (click)="key.press()"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path [attr.d]="key.action === 'toggle' && playing() ? PAUSE : DRAWINGS[key.action]" />
          @if (key.action === 'back' || key.action === 'forward') {
            <text x="12" y="15.2">10</text>
          }
        </svg>
      </button>
    }
  `,
  styleUrl: './transport.css',
})
export class PcTransport {
  protected readonly store = inject(PcStore);
  protected readonly DRAWINGS = DRAWINGS;
  protected readonly PAUSE = PAUSE;
  readonly keys = input.required<readonly TransportKey[]>();
  /** O PC disse que está tocando: o botão do meio vira pausa. Sem essa leitura, fica o desenho de tocar. */
  readonly playing = input(false);
}
