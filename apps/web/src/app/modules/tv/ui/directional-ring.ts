import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { TvStore } from '../data/tv-store';
import { KeyButton } from '../input/key-button';
import { PressFx } from './press-fx';
import { TvIcon } from './tv-icon';

/**
 * Anel direcional: quatro setores (cada um com a área de toque do anel inteiro, recortada em triângulo) e o OK
 * redondo no centro. A borda é um degradê da cor de destaque da paleta ativa. Os setores são botões de verdade,
 * então teclado e leitor de tela os alcançam; segurar uma seta repete a tecla.
 *
 * Ao entrar no controle e a cada troca de TV, um brilho dá uma volta rápida pela borda (`sweepMs`, classe `sweep`);
 * quem pediu menos movimento não vê o brilho (a regra só existe com `prefers-reduced-motion: no-preference`).
 */
@Component({
  selector: 'app-directional-ring',
  imports: [KeyButton, PressFx, TvIcon],
  templateUrl: './directional-ring.html',
  styleUrl: './directional-ring.css',
  host: { '[style.--ring-sweep-ms]': 'sweepMs() + "ms"' },
})
export class DirectionalRing {
  private readonly store = inject(TvStore);
  /** Duração da volta do brilho na borda. */
  readonly sweepMs = input(950);
  protected readonly sweeping = signal(false);

  constructor() {
    effect(() => {
      // Cada TV nova (e a primeira, ao entrar) recomeça a volta: tirar a classe e repor no quadro seguinte.
      const tvId = this.store.selectedTv()?.id ?? null;
      untracked(() => this.sweep(tvId));
    });
  }

  /** A TV da última volta (nula antes da lista chegar). */
  protected sweptFor: string | null = null;

  private sweep(tvId: string | null): void {
    this.sweptFor = tvId;
    this.sweeping.set(false);
    requestAnimationFrame(() => this.sweeping.set(true));
  }

  /** Só o fim da volta do próprio anel desliga o brilho; as animações de toque dos ícones também sobem até aqui. */
  protected sweepEnd(event: AnimationEvent): void {
    if (event.target === event.currentTarget) this.sweeping.set(false);
  }
}
