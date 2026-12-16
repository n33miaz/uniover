import { DestroyRef, ElementRef, Injectable, inject, signal } from '@angular/core';

/** O intervalo entre dois passos da apresentação de uma cena. */
const STEP_MS = 800;
/** A faixa central da janela: a cena que a toca está à vista, seja qual for a altura da cena ou da janela. */
const CENTER_BAND = '-35% 0px';

/** Quem pediu menos movimento vê a página parada: nenhuma cena se apresenta sozinha. */
export function prefersCalm(): boolean {
  return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

/**
 * Diz se a cena está à vista (a classe `in-view` solta as animações; fora da tela elas param) e repete a apresentação dela
 * enquanto estiver. O primeiro gesto da pessoa na cena encerra a apresentação: dali em diante quem manda é ela. O dedo que
 * só rola a página não conta: o navegador cancela o ponteiro e a apresentação segue.
 */
@Injectable()
export class InView {
  readonly visible = signal(false);
  /** O `aria-live` do estado da cena: enquanto ela se mexe sozinha, o leitor de tela não anuncia cada passo. */
  readonly live = signal<'off' | null>(null);
  private steps: readonly (() => void)[] = [];
  private next = 0;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const stop = () => this.stopDemo();
    host.addEventListener('pointerdown', () => this.pause());
    host.addEventListener('pointercancel', () => this.play());
    host.addEventListener('pointerup', stop);
    host.addEventListener('keydown', stop);
    inject(DestroyRef).onDestroy(stop);
    if (typeof IntersectionObserver !== 'function') {
      this.visible.set(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries[entries.length - 1].isIntersecting;
        this.visible.set(visible);
        host.classList.toggle('in-view', visible);
        if (visible) this.play();
        else this.pause();
      },
      { rootMargin: CENTER_BAND },
    );
    observer.observe(host);
    inject(DestroyRef).onDestroy(() => observer.disconnect());
  }

  /** Os passos da apresentação, em ciclo: o último deixa a cena pronta para o primeiro. */
  demo(...steps: (() => void)[]): void {
    this.steps = steps;
  }

  private stopDemo(): void {
    this.pause();
    this.steps = [];
  }

  private pause(): void {
    clearInterval(this.timer);
    this.live.set(null);
  }

  private play(): void {
    this.pause();
    if (!this.visible() || this.steps.length === 0 || prefersCalm()) return;
    this.live.set('off');
    this.timer = setInterval(() => {
      this.steps[this.next]();
      this.next = (this.next + 1) % this.steps.length;
    }, STEP_MS);
  }
}
