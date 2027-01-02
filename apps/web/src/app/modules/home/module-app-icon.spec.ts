import { TestBed } from '@angular/core/testing';
import { ModuleIconName } from '../../core/modules/module-registry';
import { ModuleAppIcon } from './module-app-icon';

type Point = [number, number];

const ICONS: readonly ModuleIconName[] = ['tv', 'video', 'activity', 'desktop', 'bag'];
const STEPS = 180;
const ARITY: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, A: 7, Z: 0 };

/** Pontos de um arco SVG (notação de extremidades), com o raio ampliado quando não alcança os dois pontos. */
function arcPoints(from: Point, [rx, ry, tilt, large, sweep, x, y]: number[]): Point[] {
  if (rx !== ry || tilt !== 0) throw new Error('only circular arcs are supported');
  const hx = (from[0] - x) / 2;
  const hy = (from[1] - y) / 2;
  const half = Math.hypot(hx, hy);
  const radius = Math.max(rx, half);
  const side = (large === sweep ? -1 : 1) * Math.sqrt(radius ** 2 - half ** 2);
  const cx = (from[0] + x) / 2 + (side * hy) / half;
  const cy = (from[1] + y) / 2 - (side * hx) / half;
  const start = Math.atan2(from[1] - cy, from[0] - cx);
  let turn = Math.atan2(y - cy, x - cx) - start;
  if (sweep && turn < 0) turn += 2 * Math.PI;
  if (!sweep && turn > 0) turn -= 2 * Math.PI;
  return Array.from({ length: STEPS + 1 }, (_, i): Point => {
    const angle = start + (turn * i) / STEPS;
    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
  });
}

/** Pontos do traçado; comando fora da lista falha, para um desenho novo não passar sem ser medido. */
function pathPoints(d: string): Point[] {
  const points: Point[] = [];
  let at: Point = [0, 0];
  let start: Point = at;
  for (const [, letter, rest] of d.matchAll(/([A-Za-z])([^A-Za-z]*)/g)) {
    const command = letter.toUpperCase();
    const arity = ARITY[command];
    if (arity === undefined) throw new Error(`unsupported path command ${letter}`);
    if (command === 'Z') {
      at = start;
      continue;
    }
    const values = (rest.match(/-?\d*\.?\d+/g) ?? []).map(Number);
    for (let i = 0; i < values.length; i += arity) {
      const args = values.slice(i, i + arity);
      const base: Point = letter === command ? [0, 0] : at;
      if (command === 'H') at = [base[0] + args[0], at[1]];
      else if (command === 'V') at = [at[0], base[1] + args[0]];
      else {
        const end: Point = [base[0] + args[arity - 2], base[1] + args[arity - 1]];
        if (command === 'A') points.push(...arcPoints(at, [...args.slice(0, 5), ...end]));
        at = end;
      }
      if (command === 'M' && i === 0) start = at;
      points.push(at);
    }
  }
  return points;
}

/** Aplica o `transform` do grupo; devolve também a escala, que engrossa ou afina o traço. */
function placement(transform: string): { place: (p: Point) => Point; scale: number } {
  const steps: ((p: Point) => Point)[] = [];
  let scale = 1;
  for (const [, name, list] of transform.matchAll(/(\w+)\(([^)]*)\)/g)) {
    const [a, b = 0, c = 0] = list
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (name === 'translate') steps.push(([x, y]) => [x + a, y + b]);
    else if (name === 'scale' && !list.trim().includes(' ')) {
      scale *= a;
      steps.push(([x, y]) => [x * a, y * a]);
    } else if (name === 'rotate') {
      const cos = Math.cos((a * Math.PI) / 180);
      const sin = Math.sin((a * Math.PI) / 180);
      steps.push(([x, y]) => [
        b + (x - b) * cos - (y - c) * sin,
        c + (x - b) * sin + (y - c) * cos,
      ]);
    } else throw new Error(`unsupported transform ${name}(${list})`);
  }
  return { place: (p) => steps.reduceRight((point, step) => step(point), p), scale };
}

describe('ModuleAppIcon drawings', () => {
  function draw(icon: ModuleIconName): SVGSVGElement {
    const fixture = TestBed.createComponent(ModuleAppIcon);
    fixture.componentRef.setInput('icon', icon);
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).querySelector('svg')!;
  }

  /** Caixa ocupada pelos caminhos dados, já posicionados, com a espessura do traço. */
  function boundsOf(svg: SVGSVGElement, paths: Iterable<SVGPathElement>) {
    const { place, scale } = placement(svg.querySelector('g')!.getAttribute('transform') ?? '');
    const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };

    for (const path of paths) {
      const stroked = path.getAttribute('class') === 'line';
      const reach = stroked ? (Number(path.getAttribute('stroke-width')) * scale) / 2 : 0;
      for (const [x, y] of pathPoints(path.getAttribute('d')!).map(place)) {
        bounds.left = Math.min(bounds.left, x - reach);
        bounds.top = Math.min(bounds.top, y - reach);
        bounds.right = Math.max(bounds.right, x + reach);
        bounds.bottom = Math.max(bounds.bottom, y + reach);
      }
    }
    return bounds;
  }

  it.each(ICONS)('keeps the whole %s drawing, stroke included, inside the viewBox', (icon) => {
    const svg = draw(icon);
    expect(svg.getAttribute('viewBox')).toBe('0 0 512 512');
    const bounds = boundsOf(svg, svg.querySelectorAll('path'));

    expect(bounds.left).toBeGreaterThanOrEqual(0);
    expect(bounds.top).toBeGreaterThanOrEqual(0);
    expect(bounds.right).toBeLessThanOrEqual(512);
    expect(bounds.bottom).toBeLessThanOrEqual(512);
  });

  it('draws videos as a centred screen with one full play mark in the middle', () => {
    const svg = draw('video');
    const marks = [...svg.querySelectorAll<SVGPathElement>('path.solid')];
    expect(marks).toHaveLength(1);
    expect(new Set(pathPoints(marks[0].getAttribute('d')!).map(String)).size).toBe(3);

    const screen = boundsOf(svg, svg.querySelectorAll('path'));
    const mark = boundsOf(svg, marks);
    for (const box of [screen, mark]) {
      // A ponta do triângulo pesa menos que a base: o centro dele pode ficar até uma dezena de unidades à direita.
      expect(Math.abs((box.left + box.right) / 2 - 256)).toBeLessThanOrEqual(12);
      expect((box.top + box.bottom) / 2).toBeCloseTo(256);
    }
  });

  it('updates the drawing when the module identifier changes on the same fixture', () => {
    const fixture = TestBed.createComponent(ModuleAppIcon);
    fixture.componentRef.setInput('icon', 'tv');
    fixture.detectChanges();

    const before = [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll<SVGPathElement>('svg path'),
    ];
    const previousDrawings = before.map((path) => path.getAttribute('d'));

    fixture.componentRef.setInput('icon', 'video');
    fixture.detectChanges();

    const after = [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll<SVGPathElement>('svg path'),
    ];
    const renderedDrawings = after.map((path) => path.getAttribute('d'));
    expect(renderedDrawings).not.toEqual(previousDrawings);
    expect(renderedDrawings.every((drawing) => !previousDrawings.includes(drawing))).toBe(true);
  });
});
