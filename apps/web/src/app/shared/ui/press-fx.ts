import {
  DestroyRef,
  computed,
  Directive,
  ElementRef,
  InjectionToken,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';

/**
 * O tipo de animação do ícone ao toque (as regras ficam em `styles.css`, seção "Animação de toque das teclas", e as das
 * setas `left`/`right` das teclas do PC em `modules/pc/ui/pc-bottom-keys.css`). Um ícone
 * pode trocar a dele pela própria (`TvIcon`, classe `wiggle`).
 */
export type PressFxKind =
  | 'pop'
  | 'back'
  | 'next'
  | 'up'
  | 'down'
  | 'left'
  | 'right'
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
 * Quanto tempo a tecla tocada fica pintada e quanto dura o esmaecer depois. A cor cresce do centro da tecla ao tocar,
 * fica `holdMs` depois do último toque e some devagar em `fadeMs` (a transição mora no CSS de cada tecla, que lê
 * `--press-fade-ms`).
 */
export interface PressLight {
  readonly holdMs: number;
  readonly fadeMs: number;
}

export const PRESS_LIGHT = new InjectionToken<PressLight>('PRESS_LIGHT', {
  providedIn: 'root',
  factory: () => ({ holdMs: 1600, fadeMs: 900 }),
});

/**
 * As teclas cujo ícone não se mexe ao toque: só afundam com o botão (a resposta comum de pressionar). Os três pontos do
 * menu ficam assim a pedido do dono; o relógio do agendamento (`ScheduleClock`) se move pelo estado dele, não pelo toque.
 */
export const TV_PRESS_STILL = new InjectionToken<ReadonlySet<PressFxKind>>('TV_PRESS_STILL', {
  providedIn: 'root',
  factory: () => new Set<PressFxKind>(['more', 'clock']),
});

/**
 * Animação curta do ícone a cada toque (ou Enter/Espaço) numa tecla: cada desenho tem a sua (a casa pula, a engrenagem
 * gira, as setas andam e voltam). Marca a tecla com `data-fx` e, durante a animação, com a classe `fx`; também propaga a
 * classe `fx` para ícones internos (os que têm animação própria, como `wiggle`). Quem pediu menos movimento não
 * vê animação nenhuma (a regra só existe com `prefers-reduced-motion: no-preference`). As teclas de `TV_PRESS_STILL`
 * nunca ganham a classe `fx`.
 *
 * Também acende a tecla (`lit`) do dedo encostar até `holdMs` depois do último toque: o fundo pintado diz qual tecla
 * foi a última, e o esmaecer longo (`--press-fade-ms`) evita que ele pareça apagar de repente. O `lit` também vai para
 * os ícones internos, que podem se preencher enquanto ele dura (`TvIcon.fillWhenLit`).
 */
@Directive({
  selector: '[appPressFx]',
  host: {
    '[attr.data-fx]': 'appPressFx() || "pop"',
    '[class.fx]': 'playing()',
    '[class.lit]': 'lit()',
    '[style.--press-fade-ms]': 'fadeMs() + "ms"',
    '(pointerdown)': 'onPointerDown($event)',
    '(pointerup)': 'dim()',
    '(pointercancel)': 'dim()',
    '(lostpointercapture)': 'dim()',
    '(pointerleave)': 'onPointerLeave()',
    '(click)': 'play()',
    '(animationend)': 'onAnimationEnd($event)',
  },
})
export class PressFx {
  readonly appPressFx = input<PressFxKind | ''>('');
  /** Troca o `holdMs` padrão só nesta tecla (o anel das setas usa um toque mais curto). */
  readonly pressHoldMs = input<number | null>(null);
  /** Troca o `fadeMs` padrão só nesta tecla. */
  readonly pressFadeMs = input<number | null>(null);
  protected readonly light = inject(PRESS_LIGHT);
  protected readonly holdMs = computed(() => this.pressHoldMs() ?? this.light.holdMs);
  protected readonly fadeMs = computed(() => this.pressFadeMs() ?? this.light.fadeMs);
  private readonly still = inject(TV_PRESS_STILL);
  protected readonly playing = signal(false);
  protected readonly lit = signal(false);
  private readonly el = inject(ElementRef<HTMLElement>);
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Há um toque em curso (do `pointerdown` até soltar, cancelar ou sair da tecla). */
  private pressing = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
    // Propaga as classes fx e lit para os app-tv-icon filhos quando a animação e a luz começam e terminam.
    effect(() => {
      const playing = this.playing();
      const lit = this.lit();
      const icons = this.el.nativeElement.querySelectorAll('app-tv-icon');
      icons.forEach((icon: Element) => {
        icon.classList.toggle('fx', playing);
        icon.classList.toggle('lit', lit);
      });
    });
  }

  protected onPointerDown(event: PointerEvent): void {
    // Botão secundário do mouse não envia comando nem dispara click: não acende.
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    this.pressing = true;
    this.lightUp();
  }

  /** Sair da tecla só encerra o toque se ele ainda está em curso; depois de soltar, não reinicia a espera. */
  protected onPointerLeave(): void {
    if (this.pressing) this.dim();
  }

  protected lightUp(): void {
    clearTimeout(this.timer);
    this.lit.set(true);
  }

  /** Apaga a luz do toque na hora, sem esperar o `holdMs` (o painel que a tecla abriu já fechou). */
  unlight(): void {
    clearTimeout(this.timer);
    this.lit.set(false);
  }

  /** O toque acabou (clique, ou o dedo saiu para virar a página): a cor fica `holdMs` e então esmaece. */
  protected dim(): void {
    this.pressing = false;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.lit.set(false), this.holdMs());
  }

  protected play(): void {
    // Tirar e repor a classe no quadro seguinte recomeça a animação mesmo em toques seguidos.
    this.playing.set(false);
    const kind = this.appPressFx() || 'pop';
    if (!this.still.has(kind)) requestAnimationFrame(() => this.playing.set(true));
    this.lightUp();
    this.dim();
  }

  protected onAnimationEnd(event: AnimationEvent): void {
    // Só para a animação do próprio botão; ícones internos têm suas próprias durações
    if (event.target === this.el.nativeElement) {
      this.playing.set(false);
    }
  }
}
