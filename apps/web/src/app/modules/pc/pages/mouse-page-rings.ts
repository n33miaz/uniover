import { signal } from '@angular/core';
import type { PadButton, PadPoint } from '../input/pad-gesture';

/** Quanto tempo o anel de um toque fica na tela. */
const RING_MS = 450;

export interface Ring {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly kind: 'left' | 'right' | 'middle';
}

/** The rings that answer the taps on the touchpad surface. */
export class MousePageRings {
  readonly rings = signal<readonly Ring[]>([]);
  private ringId = 0;
  private readonly ringTimers = new Set<ReturnType<typeof setTimeout>>();

  /** `pad` gives the surface the rings are drawn on; it is read on each tap. */
  constructor(private readonly pad: () => HTMLElement) {}

  /** O anel do toque: aparece no ponto do dedo e some sozinho (o iOS não vibra, então é a resposta de todo toque). */
  showRing(button: PadButton, at: PadPoint): void {
    const pad = this.pad();
    const box = pad.getBoundingClientRect();
    const ring: Ring = {
      id: ++this.ringId,
      // The ring is placed from the inner edge of the border.
      x: at.x - box.left - pad.clientLeft,
      y: at.y - box.top - pad.clientTop,
      kind: button === 'RIGHT' ? 'right' : button === 'MIDDLE' ? 'middle' : 'left',
    };
    this.rings.update((current) => [...current, ring]);
    const timer = setTimeout(() => {
      this.ringTimers.delete(timer);
      this.rings.update((current) => current.filter((item) => item.id !== ring.id));
    }, RING_MS);
    this.ringTimers.add(timer);
  }

  destroy(): void {
    this.ringTimers.forEach((timer) => clearTimeout(timer));
  }
}
