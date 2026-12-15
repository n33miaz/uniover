import { Component, input } from '@angular/core';

/** Celular desenhado em camadas (a espessura é real no espaço 3D). `rx` e `ry` inclinam o aparelho, em graus. */
@Component({
  selector: 'app-landing-phone',
  template: `<div class="screen"><ng-content /></div>`,
  host: { '[style.--rx]': `rx() + 'deg'`, '[style.--ry]': `ry() + 'deg'` },
  styles: `
    :host,
    :host::before,
    :host::after {
      display: block;
      border-radius: 40px;
      background: var(--land-shell);
    }
    :host {
      position: relative;
      width: 236px;
      box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.16);
      padding: 8px;
      /* Só a tela recebe o toque: no Safari as camadas do corpo tomariam o lugar dos botões. */
      pointer-events: none;
      transform-style: preserve-3d;
      transform: rotateX(var(--rx)) rotateY(var(--ry));
      transition: transform var(--dur-slow) var(--ease-out);
    }
    :host::before,
    :host::after {
      content: '';
      position: absolute;
      inset: 0;
      transform: translateZ(-7px);
      filter: brightness(1.7);
    }
    :host::after {
      transform: translateZ(-14px);
      box-shadow: 0 30px 50px -16px rgb(8 16 10 / 0.55);
      filter: none;
    }
    .screen {
      position: relative;
      height: 100%;
      padding: 30px 14px 16px;
      border-radius: 32px;
      background: var(--a-bg);
      /* Acima do corpo: no mesmo plano, o aparelho inclinado tomaria o toque dos botões. */
      transform: translateZ(1px);
      pointer-events: auto;
    }
    .screen::before {
      content: '';
      position: absolute;
      top: 10px;
      left: calc(50% - 26px);
      width: 52px;
      height: 7px;
      border-radius: var(--radius-pill);
      background: var(--land-shell);
    }
    @media (prefers-reduced-motion: reduce) {
      :host {
        transition: none;
      }
    }
  `,
})
export class LandingPhone {
  readonly rx = input(0);
  readonly ry = input(0);
}
