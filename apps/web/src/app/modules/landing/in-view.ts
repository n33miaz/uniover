import { DestroyRef, ElementRef, Injectable, inject, signal } from '@angular/core';

/** Quem pediu menos movimento vê a página parada: nenhuma cena se apresenta sozinha. */
export function prefersCalm(): boolean {
  return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

/**
 * Diz se a cena está à vista (a classe `in-view` solta as animações; fora da tela elas param) e toca a apresentação dela
 * uma única vez. O primeiro gesto da pessoa encerra a apresentação: dali em diante quem manda é ela.
 */
@Injectable()
export class InView {
  readonly visible = signal(false);
  private steps: (() => void)[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const stop = () => this.stopDemo();
    host.addEventListener('pointerdown', stop);
    host.addEventListener('keydown', stop);
    inject(DestroyRef).onDestroy(stop);
    if (typeof IntersectionObserver !== 'function') {
      this.visible.set(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        this.visible.set(entry.isIntersecting);
        host.classList.toggle('in-view', entry.isIntersecting);
        if (entry.isIntersecting) this.play();
        else clearInterval(this.timer);
      },
      { threshold: 0.35 },
    );
    observer.observe(host);
    inject(DestroyRef).onDestroy(() => observer.disconnect());
  }

  demo(...steps: (() => void)[]): void {
    this.steps = steps;
  }

  stopDemo(): void {
    clearInterval(this.timer);
    this.steps = [];
  }

  private play(): void {
    clearInterval(this.timer);
    if (this.steps.length === 0 || prefersCalm()) return;
    this.timer = setInterval(() => {
      this.steps.shift()?.();
      if (this.steps.length === 0) this.stopDemo();
    }, 800);
  }
}
