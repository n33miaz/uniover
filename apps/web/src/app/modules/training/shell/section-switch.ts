import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  inject,
  input,
  linkedSignal,
  viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { SlideSwitch } from '../../../shared/ui/slide-switch';

export interface SectionLink {
  readonly link: string;
  readonly label: string;
}

/** O seletor que acabou de sair da tela: o da tela que entra no lugar dele parte do mesmo lado. */
let leaving: { readonly label: string; readonly side: number } | null = null;

/**
 * Seletor entre telas irmãs do Treino (rotas): links de verdade, com `aria-current` na aberta, sobre a pílula que desliza do
 * app (`shared/ui/slide-switch`). Cada tela tem o seu seletor, então o que entra começa do lado em que o anterior estava e
 * desliza até o dele.
 */
@Component({
  selector: 'app-section-switch',
  imports: [RouterLink, SlideSwitch],
  template: `
    <nav
      #track
      class="seg"
      [appSlideSwitch]="side()"
      [slideCount]="links().length"
      (slidePicked)="open($event)"
      [attr.aria-label]="label()"
    >
      @for (item of links(); track item.link; let index = $index) {
        <a [routerLink]="item.link" [attr.aria-current]="index === current() ? 'page' : null">{{
          item.label
        }}</a>
      }
    </nav>
  `,
  styleUrl: '../../../shared/ui/slide-switch.css',
  styles: `
    :host {
      display: block;
    }
    a {
      position: relative;
      z-index: 1;
      display: grid;
      place-items: center;
      min-height: var(--tap);
      border-radius: var(--radius-pill);
      color: var(--a-ink2);
      font-weight: 650;
      text-decoration: none;
      touch-action: manipulation;
    }
    a[aria-current='page'] {
      color: var(--a-accent-ink);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SectionSwitch {
  readonly links = input.required<readonly SectionLink[]>();
  /** A tela aberta (0 = a primeira). */
  readonly current = input.required<number>();
  /** O nome do conjunto, para o leitor de tela. */
  readonly label = input.required<string>();

  /** Onde a pílula está: na tela que acabou de abrir, ainda no lado da anterior até o primeiro desenho. */
  protected readonly side = linkedSignal(() =>
    leaving?.label === this.label() ? leaving.side : this.current(),
  );
  private readonly router = inject(Router);
  private readonly track = viewChild.required<ElementRef<HTMLElement>>('track');

  constructor() {
    afterNextRender(() => {
      const track = this.track().nativeElement;
      // O link que levou à troca saiu com a tela anterior: o foco do teclado passa ao equivalente dele.
      if (this.side() !== this.current() && document.activeElement === document.body) {
        track.querySelector<HTMLElement>('a[aria-current]')?.focus({ preventScroll: true });
      }
      // Ler o estilo fixa o lado de partida: sem isso o navegador só veria o de chegada, e a pílula não deslizaria.
      void getComputedStyle(track, '::before').transform;
      this.side.set(this.current());
    });
    inject(DestroyRef).onDestroy(() => {
      leaving = { label: this.label(), side: this.current() };
      // Só vale para a tela que entra nesta mesma troca.
      setTimeout(() => (leaving = null));
    });
  }

  protected open(side: number): void {
    void this.router.navigateByUrl(this.links()[side].link);
  }
}
