import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { TV_CONFIG } from '../data/tv-config';
import { TvRetry } from '../data/tv-retry';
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
 * Ao entrar no controle e a cada troca de TV, um brilho dá **uma** volta pela borda (classe `sweep`): nasce e some no
 * centro do topo, com a entrada e a saída iguais. É o mesmo brilho da moldura do PC: sem valor nas entradas abaixo valem
 * os padrões compartilhados (`styles.css`, "Border sweep"). A chegada da lista de TVs e cada
 * atualização dela (a mesma TV num objeto novo) fazem parte da mesma visita: não recomeçam a volta. Quem pediu menos
 * movimento não vê o brilho (a regra só existe com `prefers-reduced-motion: no-preference`).
 */
@Component({
  selector: 'app-directional-ring',
  imports: [KeyButton, PressFx, TvIcon],
  templateUrl: './directional-ring.html',
  styleUrl: './directional-ring.css',
  host: {
    '[style.--ring-sweep-ms]': 'withUnit(sweepMs(), "ms")',
    '[style.--ring-fade-ms]': 'withUnit(sweepFadeMs(), "ms")',
    '[style.--ring-sweep-start]': 'withUnit(sweepStartDeg(), "deg")',
    '[style.--ring-sweep-end]': 'withUnit(sweepEndDeg(), "deg")',
    '[style.--ring-glow-tail]': 'withUnit(glowTailDeg(), "deg")',
    '[style.--retry-spin-ms]': 'retrySpinMs + "ms"',
    '[style.--arrow-show-ms]': 'arrowShowMs() + "ms"',
    '[style.--arrow-grow-ms]': 'arrowGrowMs() + "ms"',
  },
})
export class DirectionalRing {
  private readonly store = inject(TvStore);
  protected readonly retry = inject(TvRetry);
  protected readonly retrySpinMs = inject(TV_CONFIG).retrySpinMs;
  private readonly quick = inject(TV_QUICK_LIGHT);
  /** Duração da volta do brilho na borda. */
  readonly sweepMs = input<number | null>(null);
  /** Duração do esmaecer do brilho no fim da volta (ele continua deslizando enquanto some). */
  readonly sweepFadeMs = input<number | null>(null);
  /** Giro em que a volta começa; o ponto mais forte da luz fica 14 graus antes do topo com giro zero. */
  readonly sweepStartDeg = input<number | null>(null);
  /** Giro em que a volta termina e a luz some. */
  readonly sweepEndDeg = input<number | null>(null);
  /**
   * Comprimento da cauda da luz, em graus do anel: maior, a luz ocupa mais da borda. Fica entre 45 e 360 graus: abaixo
   * de 45 a cauda passaria das paradas fixas do degradê (320 e 346 graus) e viraria um degrau seco.
   */
  readonly glowTailDeg = input(null, {
    transform: (deg: number | null) =>
      deg === null ? null : Math.min(360, Math.max(GLOW_TAIL_MIN_DEG, deg)),
  });
  /** Tempo para a cor da seta aparecer ao toque. */
  readonly arrowShowMs = input(this.quick.showMs);
  /** Tempo para a cor da seta crescer até o setor inteiro. */
  readonly arrowGrowMs = input(this.quick.growMs);
  /** Quanto a cor da seta fica depois de soltar. */
  readonly arrowHoldMs = input(this.quick.holdMs);
  /** Duração do esmaecer da cor da seta. */
  readonly arrowFadeMs = input(this.quick.fadeMs);
  /**
   * A luz da seta precisa durar pelo menos o tempo de a cor crescer: num toque curto ou no Enter do teclado o `play()`
   * acende e já agenda o esmaecer, e se a espera for menor que o `arrowGrowMs` a cor é cortada antes de preencher o
   * setor. Vale o maior entre a espera pedida e o crescimento.
   */
  protected readonly arrowPressHoldMs = computed(() =>
    Math.max(this.arrowHoldMs(), this.arrowGrowMs()),
  );
  protected readonly sweeping = signal(false);
  /** Sem valor, a variável nem é escrita: vale o padrão compartilhado. */
  protected readonly withUnit = (value: number | null, unit: string) =>
    value === null ? null : value + unit;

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
    if (event.target !== event.currentTarget) return;
    if (event.animationName.endsWith(RING_SWEEP_OUT)) this.sweeping.set(false);
    if (event.animationName.endsWith(RETRY_SPIN)) this.retry.spinEnded();
  }
}

/** O nome do esmaecer do brilho compartilhado (`styles.css`, "Border sweep"): o último a terminar. */
const RING_SWEEP_OUT = 'ring-sweep-out';

/** A volta da borda a cada tentativa com o PC desligado (`directional-ring.css`). */
const RETRY_SPIN = 'retry-spin';

/** A menor cauda que ainda cabe antes da primeira parada fixa do degradê (360 - 320 graus, mais uma folga). */
const GLOW_TAIL_MIN_DEG = 45;
