import { Directive, input, signal } from '@angular/core';

/** O tipo de animação do ícone ao toque (as regras ficam em `styles.css`, seção "Animação de toque das teclas"). */
export type PressFxKind =
  | 'pop'
  | 'back'
  | 'next'
  | 'up'
  | 'down'
  | 'home'
  | 'gear'
  | 'power'
  | 'more'
  | 'keyboard'
  | 'plus'
  | 'minus'
  | 'mute'
  | 'moon'
  | 'clock';

/**
 * Animação curta do ícone a cada toque (ou Enter/Espaço) numa tecla: cada desenho tem a sua (a casa pula, a engrenagem
 * gira, as setas andam). Só marca a tecla com `data-fx` e, durante a animação, com a classe `fx`; quem pediu menos
 * movimento não vê animação nenhuma (a regra só existe com `prefers-reduced-motion: no-preference`).
 */
@Directive({
  selector: '[appPressFx]',
  host: {
    '[attr.data-fx]': 'appPressFx() || "pop"',
    '[class.fx]': 'playing()',
    '(click)': 'play()',
    '(animationend)': 'playing.set(false)',
  },
})
export class PressFx {
  readonly appPressFx = input<PressFxKind | ''>('');
  protected readonly playing = signal(false);

  protected play(): void {
    // Tirar e repor a classe no quadro seguinte recomeça a animação mesmo em toques seguidos.
    this.playing.set(false);
    requestAnimationFrame(() => this.playing.set(true));
  }
}
