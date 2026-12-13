import { Directive, input, signal, effect, inject, ElementRef } from '@angular/core';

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
 * gira, as setas andam). Marca o botão com `data-fx` e, durante a animação, com a classe `fx`; também propaga a
 * classe `fx` para ícones internos (ex.: relógio animado com ponteiros individuais). Quem pediu menos movimento não
 * vê animação nenhuma (a regra só existe com `prefers-reduced-motion: no-preference`).
 */
@Directive({
  selector: '[appPressFx]',
  host: {
    '[attr.data-fx]': 'appPressFx() || "pop"',
    '[class.fx]': 'playing()',
    '(click)': 'play()',
    '(animationend)': 'onAnimationEnd($event)',
  },
})
export class PressFx {
  readonly appPressFx = input<PressFxKind | ''>('');
  protected readonly playing = signal(false);
  private readonly el = inject(ElementRef<HTMLElement>);

  constructor() {
    // Propaga a classe fx para app-tv-icon filhos quando a animação começa/termina
    effect(() => {
      const icons = this.el.nativeElement.querySelectorAll('app-tv-icon');
      icons.forEach((icon: Element) => {
        icon.classList.toggle('fx', this.playing());
      });
    });
  }

  protected play(): void {
    // Tirar e repor a classe no quadro seguinte recomeça a animação mesmo em toques seguidos.
    this.playing.set(false);
    requestAnimationFrame(() => this.playing.set(true));
  }

  protected onAnimationEnd(event: AnimationEvent): void {
    // Só para a animação do próprio botão; ícones internos têm suas próprias durações
    if (event.target === this.el.nativeElement) {
      this.playing.set(false);
    }
  }
}
