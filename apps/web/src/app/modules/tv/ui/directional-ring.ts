import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { TvStore } from '../data/tv-store';
import { KeyButton } from '../input/key-button';
import { PressFx } from '../../../shared/ui/press-fx';
import { TvIcon } from '../../../shared/ui/tv-icon';
import { TV_QUICK_LIGHT } from './quick-light';

/**
 * Anel direcional: quatro setores (cada um com a área de toque do anel inteiro, recortada em triângulo) e o OK
 * redondo no centro. A borda é um degradê da cor de destaque da paleta ativa. Os setores são botões de verdade,
 * então teclado e leitor de tela os alcançam; segurar uma seta repete a tecla.
 *
 * Ao entrar no controle e a cada troca de TV, um brilho dá **uma** volta pela borda (`sweepMs`, classe `sweep`) e, sem
 * parar de deslizar, esmaece devagar (`sweepFadeMs`) em vez de apagar de uma vez. A chegada da lista de TVs e cada
 * atualização dela (a mesma TV num objeto novo) fazem parte da mesma visita: não recomeçam a volta. Quem pediu menos
 * movimento não vê o brilho (a regra só existe com `prefers-reduced-motion: no-preference`).
 */
@Component({
  selector: 'app-directional-ring',
  imports: [KeyButton, PressFx, TvIcon],
  templateUrl: './directional-ring.html',
  styleUrl: './directional-ring.css',
  host: {
    '[style.--ring-sweep-ms]': 'sweepMs() + "ms"',
    '[style.--ring-fade-ms]': 'sweepFadeMs() + "ms"',
    '[style.--ring-sweep-end]': 'sweepEndDeg() + "deg"',
    '[style.--ring-glow-tail]': 'glowTailDeg() + "deg"',
    '[style.--arrow-show-ms]': 'arrowShowMs() + "ms"',
    '[style.--arrow-grow-ms]': 'arrowGrowMs() + "ms"',
  },
})
export class DirectionalRing {
  private readonly store = inject(TvStore);
  private readonly quick = inject(TV_QUICK_LIGHT);
  /** Duração da volta do brilho na borda. */
  readonly sweepMs = input(950);
  /** Duração do esmaecer do brilho depois da volta (ele continua deslizando enquanto some). */
  readonly sweepFadeMs = input(1100);
  /** Ângulo em que a volta termina e a luz some: 320 graus deixa a ponta no canto superior esquerdo. */
  readonly sweepEndDeg = input(320);
  /**
   * Comprimento da cauda da luz, em graus do anel: maior, a luz ocupa mais da borda. Fica entre 45 e 360 graus: abaixo
   * de 45 a cauda passaria das paradas fixas do degradê (320 e 346 graus) e viraria um degrau seco.
   */
  readonly glowTailDeg = input(190, {
    transform: (deg: number) => Math.min(360, Math.max(GLOW_TAIL_MIN_DEG, deg)),
  });
  /** Tempo para a cor da seta aparecer ao toque. */
  readonly arrowShowMs = input(this.quick.showMs);
  /** Tempo para a cor da seta crescer até o setor inteiro. */
  readonly arrowGrowMs = input(this.quick.growMs);
  /** Quanto a cor da seta fica depois de soltar. */
  readonly arrowHoldMs = input(this.quick.holdMs);
  /** Duração do esmaecer da cor da seta. */
  readonly arrowFadeMs = input(this.quick.fadeMs);
  protected readonly sweeping = signal(false);

  constructor() {
    // Só a troca de uma TV conhecida por outra recomeça a volta; a primeira volta sai ao entrar, venha a lista quando vier.
    const tvId = computed(() => this.store.selectedTv()?.id ?? null);
    effect(() => {
      const id = tvId();
      untracked(() => {
        if (this.entered && (id === null || id === this.sweptFor)) return;
        if (this.entered && this.sweptFor === null) {
          this.sweptFor = id;
          return;
        }
        this.entered = true;
        this.sweptFor = id;
        this.sweep();
      });
    });
  }

  private entered = false;
  /** A TV da última volta (nula enquanto a lista não chegou). */
  private sweptFor: string | null = null;

  private sweep(): void {
    this.sweeping.set(false);
    requestAnimationFrame(() => this.sweeping.set(true));
  }

  /**
   * Só o fim do esmaecer do próprio anel desliga o brilho: a entrada termina antes, e as animações de toque dos ícones
   * também sobem até aqui.
   */
  protected sweepEnd(event: AnimationEvent): void {
    // O Angular prefixa os nomes das animações do componente (`_ngcontent-..._ring-sweep-out`): vale o fim do nome.
    if (event.target === event.currentTarget && event.animationName.endsWith(RING_SWEEP_OUT)) {
      this.sweeping.set(false);
    }
  }
}

/** O nome do esmaecer do brilho compartilhado (`styles.css`, "Border sweep"): o último a terminar. */
const RING_SWEEP_OUT = 'ring-sweep-out';

/** A menor cauda que ainda cabe antes da primeira parada fixa do degradê (360 - 320 graus, mais uma folga). */
const GLOW_TAIL_MIN_DEG = 45;
