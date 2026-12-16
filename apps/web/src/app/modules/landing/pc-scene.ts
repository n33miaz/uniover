import { Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { InView, prefersCalm } from './in-view';
import { LandingPhone } from './landing-phone';

type PcWindow = 'photos' | 'music';
/** Um alvo na tela do PC desenhado; as medidas são centésimos da largura dela (a tela tem 100 por 60). */
interface Target {
  readonly id: PcWindow | 'close' | 'play';
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

const ICONS: readonly Target[] = [
  { id: 'photos', x: 5, y: 7, w: 15, h: 17 },
  { id: 'music', x: 5, y: 29, w: 15, h: 17 },
];
const CLOSE: Target = { id: 'close', x: 84, y: 9, w: 8, h: 7 };
const PLAY: Target = { id: 'play', x: 54, y: 23, w: 12, h: 12 };
/** Quanto o ponteiro anda por pixel do dedo e por toque nas setas. */
const GAIN = 0.5;
const KEY_STEP = 3.5;
/** Até aqui o gesto ainda é um toque (o dedo nunca fica parado de todo). */
const TAP_SLOP = 6;
const ARROWS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowUp: [0, -KEY_STEP],
  ArrowDown: [0, KEY_STEP],
  ArrowLeft: [-KEY_STEP, 0],
  ArrowRight: [KEY_STEP, 0],
};

/** A área de toque do celular move o ponteiro de um PC desenhado, e o toque clica no que estiver embaixo dele. */
@Component({
  selector: 'app-landing-pc-scene',
  imports: [LandingPhone],
  templateUrl: './pc-scene.html',
  styleUrls: ['./scene.css', './pc-scene.css'],
  providers: [InView],
})
export class PcScene {
  protected readonly view = inject(InView);
  protected readonly icons = ICONS;
  protected readonly close = CLOSE;
  protected readonly play = PLAY;
  protected readonly names = {
    photos: $localize`:@@landing.pc.photos:Fotos`,
    music: $localize`:@@landing.pc.music:Música`,
  };
  protected readonly at = signal({ x: 50, y: 38 });
  protected readonly open = signal<PcWindow | null>(null);
  protected readonly playing = signal(false);
  protected readonly finger = signal<{ x: number; y: number } | null>(null);
  protected readonly under = computed(() => {
    const { x, y } = this.at();
    const open = this.open();
    const targets = [...(open ? [CLOSE] : []), ...(open === 'music' ? [PLAY] : []), ...ICONS];
    return targets.find((t) => x >= t.x && x <= t.x + t.w && y >= t.y && y <= t.y + t.h)?.id;
  });
  protected readonly status = computed(() => {
    if (this.open() === 'photos')
      return $localize`:@@landing.pc.photos-open:Fotos aberta. Leve o ponteiro até o X para fechar.`;
    if (this.open() === 'music')
      return $localize`:@@landing.pc.music-open:Música aberta. Leve o ponteiro até o botão de tocar.`;
    return $localize`:@@landing.pc.start:Leve o ponteiro até a pasta Fotos e toque para abrir.`;
  });
  private readonly ripple = viewChild.required<ElementRef<HTMLElement>>('ripple');
  private last: { x: number; y: number } | null = null;
  private travel = 0;

  constructor() {
    this.view.demo(
      () => this.at.set({ x: 30, y: 24 }),
      () => this.at.set({ x: 13, y: 17 }),
      () => this.click(),
      () => this.at.set({ x: 88, y: 12 }),
      () => this.click(),
      () => this.at.set({ x: 50, y: 38 }),
    );
  }

  protected down(event: PointerEvent): void {
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    this.last = { x: event.clientX, y: event.clientY };
    this.travel = 0;
  }

  protected drag(event: PointerEvent): void {
    if (!this.last) return;
    const dx = event.clientX - this.last.x;
    const dy = event.clientY - this.last.y;
    this.travel += Math.hypot(dx, dy);
    this.last = { x: event.clientX, y: event.clientY };
    const pad = (event.currentTarget as HTMLElement).getBoundingClientRect();
    this.finger.set({ x: event.clientX - pad.left, y: event.clientY - pad.top });
    this.move(dx * GAIN, dy * GAIN);
  }

  protected up(): void {
    this.last = null;
    this.finger.set(null);
  }

  protected onKey(event: KeyboardEvent): void {
    const step = ARROWS[event.key];
    if (!step) return;
    event.preventDefault();
    this.move(...step);
  }

  /** Enter e Espaço chegam como clique sem ponteiro (`detail` 0); o fim de um arrasto não é toque. */
  protected tap(event: MouseEvent): void {
    if (event.detail === 0 || this.travel <= TAP_SLOP) this.click();
  }

  private move(dx: number, dy: number): void {
    this.at.update(({ x, y }) => ({
      x: Math.min(98, Math.max(1, x + dx)),
      y: Math.min(57, Math.max(1, y + dy)),
    }));
  }

  private click(): void {
    if (!prefersCalm()) {
      this.ripple().nativeElement.animate?.(
        [
          { opacity: 0.9, transform: 'scale(0.2)' },
          { opacity: 0, transform: 'scale(1)' },
        ],
        { duration: 360, easing: 'ease-out' },
      );
    }
    const id = this.under();
    if (id === 'play') this.playing.update((on) => !on);
    else if (id) {
      this.open.set(id === 'close' ? null : id);
      this.playing.set(false);
    }
  }
}
