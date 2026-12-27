import type { ScrollVelocity } from './scroll-inertia';

/** Se o último passo da rolagem foi há mais que isto (ms) quando os dedos saem, eles pararam antes: nada de inércia. */
const FLING_FRESH_MS = 60;

interface ScrollSample {
  readonly at: number;
  readonly dx: number;
  readonly dy: number;
}

/** A rolagem de dois dedos de um gesto: o eixo em que ela travou e os passos com que se mede a velocidade no fim. */
export class ScrollTrack {
  /** O eixo em que a rolagem de dois dedos travou; `null` até o primeiro passo. */
  private axis: 'x' | 'y' | null = null;
  private samples: ScrollSample[] = [];

  /** Um gesto começou ou foi cancelado: nada do anterior vale. */
  reset(): void {
    this.axis = null;
    this.samples = [];
  }

  /** Guarda um passo da rolagem e o devolve já com a trava de direção. */
  step(dx: number, dy: number, timeMs: number, lockAxis: boolean): { dx: number; dy: number } {
    // O eixo que dominou o começo da rolagem vale até os dedos saírem: o outro eixo não se mexe (sem deriva na diagonal).
    if (lockAxis) {
      this.axis ??= Math.abs(dy) >= Math.abs(dx) ? 'y' : 'x';
      if (this.axis === 'y') dx = 0;
      else dy = 0;
    }
    this.samples.push({ at: timeMs, dx, dy });
    return { dx, dy };
  }

  /** Os dedos saíram depois de rolar: a velocidade em que ainda iam, ou `null` se pararam antes de sair. */
  end(timeMs: number, windowMs: number): ScrollVelocity | null {
    const recent = this.samples.filter((sample) => sample.at >= timeMs - windowMs);
    this.samples = [];
    const newest = recent.at(-1);
    if (!newest || timeMs - newest.at > FLING_FRESH_MS) return null;
    const vx = recent.reduce((sum, sample) => sum + sample.dx, 0) / windowMs;
    const vy = recent.reduce((sum, sample) => sum + sample.dy, 0) / windowMs;
    return { vx, vy };
  }
}
