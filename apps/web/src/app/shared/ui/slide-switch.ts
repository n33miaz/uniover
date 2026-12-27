import { DestroyRef, Directive, ElementRef, inject, input, output } from '@angular/core';

/** Quanto o dedo anda antes de o toque virar arrasto. */
const DRAG_SLOP = 6;
/** Folga da trilha em cada ponta (o mesmo `padding` do slide-switch.css). */
const INSET = 4;

/**
 * Trilha de um seletor com a pílula que desliza até o lado escolhido e acompanha o dedo no arrasto. O toque simples e o
 * teclado continuam com os controles de dentro; o arrasto escolhe o lado em que foi solto. O desenho está em
 * `slide-switch.css`, que o componente dono inclui.
 */
@Directive({
  selector: '[appSlideSwitch]',
  host: {
    class: 'slide-switch',
    '[style.--slide-count]': 'slideCount()',
    '[style.--slide-index]': 'appSlideSwitch()',
    '(pointerdown)': 'start($event)',
    '(pointermove)': 'move($event)',
    '(pointerup)': 'end($event)',
    '(pointercancel)': 'reset()',
    '(pointerleave)': 'leave($event)',
  },
})
export class SlideSwitch {
  /** O lado escolhido (0 = primeiro). */
  readonly appSlideSwitch = input.required<number>();
  readonly slideCount = input.required<number>();
  readonly slidePicked = output<number>();

  private readonly track = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private pointer: number | null = null;
  private startX = 0;
  private dragging = false;
  private swallowClick = false;

  constructor() {
    // O navegador ainda pode mandar um clique depois do arrasto: ele não pode desfazer a escolha.
    const swallow = (event: Event) => {
      if (!this.swallowClick) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    this.track.addEventListener('click', swallow, true);
    inject(DestroyRef).onDestroy(() => this.track.removeEventListener('click', swallow, true));
  }

  protected start(event: PointerEvent): void {
    if (event.button !== 0 || this.pointer !== null) return;
    this.pointer = event.pointerId;
    this.startX = event.clientX;
  }

  protected move(event: PointerEvent): void {
    if (event.pointerId !== this.pointer) return;
    if (!this.dragging) {
      if (Math.abs(event.clientX - this.startX) < DRAG_SLOP) return;
      this.dragging = true;
      this.track.classList.add('dragging');
      this.track.setPointerCapture?.(event.pointerId);
    }
    this.track.style.setProperty('--slide-drag', String(this.position(event.clientX)));
  }

  protected end(event: PointerEvent): void {
    if (event.pointerId !== this.pointer) return;
    if (this.dragging) {
      const side = Math.round(this.position(event.clientX));
      if (side !== this.appSlideSwitch()) this.slidePicked.emit(side);
      this.swallowClick = true;
      // O clique do arrasto chega nesta mesma tarefa; o próximo já é outro gesto.
      setTimeout(() => (this.swallowClick = false));
    }
    this.reset();
  }

  /** O mouse que sai ainda apertado, sem arrasto, não avisa a trilha quando solta: o toque acaba aqui. */
  protected leave(event: PointerEvent): void {
    if (event.pointerId === this.pointer) this.reset();
  }

  protected reset(): void {
    this.pointer = null;
    this.dragging = false;
    this.track.classList.remove('dragging');
    this.track.style.removeProperty('--slide-drag');
  }

  /** Onde o meio da pílula fica sob o dedo, em lados (0 = primeiro), sem sair da trilha. */
  private position(x: number): number {
    const { left, width } = this.track.getBoundingClientRect();
    const side = (width - 2 * INSET) / this.slideCount();
    return Math.min(this.slideCount() - 1, Math.max(0, (x - left - INSET) / side - 0.5));
  }
}
