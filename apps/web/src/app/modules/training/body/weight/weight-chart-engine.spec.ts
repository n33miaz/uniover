import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { CHART_ENGINE } from '../../progress/charts/chart-engine';
import { CHART_HEIGHT, type ChartHandle, type ChartSpec } from '../../progress/charts/chart-types';
import {
  WEIGHT_CHART_ENGINE,
  WEIGHT_CHART_PROVIDER,
  weightChartEngine,
} from './weight-chart-engine';
import type { WeightChartSpec } from './weight-model';

/** The library runs for real; only what jsdom lacks (canvas, Path2D and matchMedia) is replaced. */

type Call = readonly [name: string, ...args: unknown[]];

class RecordingPath {
  readonly calls: Call[] = [];
  moveTo = (...args: number[]) => void this.calls.push(['moveTo', ...args]);
  lineTo = (...args: number[]) => void this.calls.push(['lineTo', ...args]);
  arc = (...args: number[]) => void this.calls.push(['arc', ...args]);
  rect = () => undefined;
  closePath = () => undefined;
}

let calls: Call[];

function recordingContext(): CanvasRenderingContext2D {
  const state: Record<string | symbol, unknown> = {};
  return new Proxy(state, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === 'measureText') return () => ({ width: 10 });
      return (...args: unknown[]) => void calls.push([String(key), ...args]);
    },
    set(target, key, value) {
      target[key] = value;
      calls.push([`set ${String(key)}`, value]);
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

// With a width of 360 the plot area is 294 x 122 px, starting at (50, 14).
const WIDTH = 360;
const LEFT = 50;
const TOP = 14;
const PLOT_WIDTH = 294;
const PLOT_HEIGHT = 122;

function spec(overrides: Partial<WeightChartSpec> = {}): WeightChartSpec {
  return {
    xs: [10, 50, 90],
    ys: [80, 82, 84],
    trendYs: [81, 81.5, 82],
    xRange: [0, 100],
    yRange: [75, 85],
    xTicks: [0, 50, 100],
    yTicks: [75, 80, 85],
    goal: null,
    selected: null,
    formatX: (seconds) => `day ${seconds}`,
    formatY: (value) => `${value} kg`,
    ...overrides,
  };
}

const xOf = (value: number) => LEFT + (value / 100) * PLOT_WIDTH;
const yOf = (value: number) => TOP + (1 - (value - 75) / 10) * PLOT_HEIGHT;

const argsOf = (name: string) => calls.filter(([call]) => call === name).map(([, ...args]) => args);
const labels = () => argsOf('fillText').map(([text]) => text);
/** Arcs drawn straight on the canvas: only the highlighted weigh-in does that. */
const highlights = () => argsOf('arc');
const strokedPaths = () =>
  argsOf('stroke')
    .map(([path]) => path)
    .filter((path): path is RecordingPath => path instanceof RecordingPath);
/** Centers of the weigh-in rings. */
const rings = () =>
  strokedPaths()
    .flatMap((path) => path.calls)
    .filter(([name]) => name === 'arc')
    .map(([, x, y]) => [x, y] as [number, number]);
/** Vertices of the trend line. */
const trendLine = () =>
  strokedPaths()
    .filter((path) => path.calls.every(([name]) => name !== 'arc'))
    .flatMap((path) => path.calls)
    .filter(([name]) => name === 'lineTo')
    .map(([, x, y]) => [x, y] as [number, number]);

function expectPoints(actual: [number, number][], expected: [number, number][]): void {
  expect(actual).toHaveLength(expected.length);
  actual.forEach(([x, y], index) => {
    // The library snaps to whole pixels and strokes may be offset by half of one.
    expect(Math.abs(x - expected[index][0])).toBeLessThanOrEqual(1);
    expect(Math.abs(y - expected[index][1])).toBeLessThanOrEqual(1);
  });
}

/** The library draws in a microtask. */
const drawn = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('weightChartEngine', () => {
  let host: HTMLDivElement;
  let handles: ChartHandle[];
  let onPick: ReturnType<typeof vi.fn<(index: number) => void>>;
  let schemeListeners: Set<() => void>;

  beforeEach(() => {
    calls = [];
    handles = [];
    onPick = vi.fn<(index: number) => void>();
    schemeListeners = new Set();
    vi.stubGlobal('matchMedia', (query: string) => {
      const scheme = query.includes('prefers-color-scheme');
      return {
        matches: false,
        addEventListener: (_type: string, listener: () => void) => {
          if (scheme) schemeListeners.add(listener);
        },
        removeEventListener: (_type: string, listener: () => void) => {
          if (scheme) schemeListeners.delete(listener);
        },
      };
    });
    vi.stubGlobal('Path2D', RecordingPath);
    const context = recordingContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(async () => {
    handles.forEach((handle) => handle.destroy());
    await drawn();
    host.remove();
    document.documentElement.removeAttribute('data-theme');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function create(initial: ChartSpec): Promise<ChartHandle> {
    const handle = await weightChartEngine.create(host, initial, WIDTH, { onPick });
    handles.push(handle);
    await drawn();
    return handle;
  }

  /** Destroys a handle once: the cleanup above must not destroy it again. */
  async function destroy(handle: ChartHandle): Promise<void> {
    handles.splice(handles.indexOf(handle), 1);
    handle.destroy();
    await drawn();
  }

  function tap(clientX: number): void {
    host.querySelector('.u-over')!.dispatchEvent(new MouseEvent('click', { clientX }));
  }

  it('draws only the axes for an empty series, and a tap picks nothing', async () => {
    await create(spec({ xs: [], ys: [], trendYs: [], selected: 0 }));

    expect(labels()).toEqual(['day 0', 'day 50', 'day 100', '75 kg', '80 kg', '85 kg']);
    expect(rings()).toEqual([]);
    expect(trendLine()).toEqual([]);
    expect(highlights()).toEqual([]);

    tap(150);

    expect(onPick).not.toHaveBeenCalled();
  });

  it('draws a single weigh-in as one highlighted ring that any tap picks', async () => {
    await create(spec({ xs: [50], ys: [80], trendYs: [80], selected: 0 }));

    expectPoints(rings(), [[xOf(50), yOf(80)]]);
    expectPoints([highlights()[0].slice(0, 2) as [number, number]], [[xOf(50), yOf(80)]]);

    tap(0);
    tap(PLOT_WIDTH);

    expect(onPick.mock.calls).toEqual([[0], [0]]);
  });

  it('puts the rings on the weigh-ins and the line on the trend', async () => {
    await create(spec());

    expectPoints(rings(), [
      [xOf(10), yOf(80)],
      [xOf(50), yOf(82)],
      [xOf(90), yOf(84)],
    ]);
    expectPoints(trendLine(), [
      [xOf(10), yOf(81)],
      [xOf(50), yOf(81.5)],
      [xOf(90), yOf(82)],
    ]);
  });

  it('draws the line through the values when the spec carries no trend', async () => {
    const plain: ChartSpec & { trendYs?: readonly number[] } = spec();
    delete plain.trendYs;

    await create(plain);

    expectPoints(trendLine(), [
      [xOf(10), yOf(80)],
      [xOf(50), yOf(82)],
      [xOf(90), yOf(84)],
    ]);
  });

  it('picks the weigh-in horizontally closest to the tap', async () => {
    await create(spec());

    tap(0);
    tap(140);
    tap(PLOT_WIDTH);

    expect(onPick.mock.calls).toEqual([[0], [1], [2]]);
  });

  it('keeps the scales at the limits of the spec, not at the limits of the data', async () => {
    await create(spec({ xs: [0, 100], ys: [75, 85], trendYs: [75, 85], selected: 1 }));

    expectPoints(rings(), [
      [LEFT, TOP + PLOT_HEIGHT],
      [LEFT + PLOT_WIDTH, TOP],
    ]);
    expectPoints([highlights()[0].slice(0, 2) as [number, number]], [[LEFT + PLOT_WIDTH, TOP]]);
  });

  it('highlights nothing without a selection or with one past the end', async () => {
    const handle = await create(spec());
    handle.update(spec({ selected: 3 }));
    await drawn();

    expect(highlights()).toEqual([]);
  });

  it('redraws with the new data and limits on update, and picks from them', async () => {
    const handle = await create(spec());
    calls = [];

    handle.update(
      spec({
        xs: [20, 180],
        ys: [78, 79],
        trendYs: [78, 78.5],
        xRange: [0, 200],
        xTicks: [200],
        selected: 1,
      }),
    );
    await drawn();

    expect(labels()).toContain('day 200');
    expectPoints(rings(), [
      [xOf(10), yOf(78)],
      [xOf(90), yOf(79)],
    ]);
    expectPoints([highlights()[0].slice(0, 2) as [number, number]], [[xOf(90), yOf(79)]]);

    tap(PLOT_WIDTH);

    expect(onPick.mock.calls).toEqual([[1]]);
  });

  it('follows the new width and keeps the height', async () => {
    const handle = await create(spec());

    handle.setWidth(WIDTH + 100);
    await drawn();

    const canvas = host.querySelector('canvas')!;
    expect([canvas.width, canvas.height]).toEqual([WIDTH + 100, CHART_HEIGHT]);
    expect(host.querySelector<HTMLElement>('.u-over')!.style.width).toBe(`${PLOT_WIDTH + 100}px`);
  });

  it('reads the colors again when the theme attribute or the system scheme changes', async () => {
    host.style.setProperty('--a-accent', '#111111');
    await create(spec({ selected: 0 }));
    expect(argsOf('set fillStyle')).toContainEqual(['#111111']);

    calls = [];
    host.style.setProperty('--a-accent', '#222222');
    document.documentElement.setAttribute('data-theme', 'dark');
    await drawn();
    expect(argsOf('set fillStyle')).toContainEqual(['#222222']);

    calls = [];
    host.style.setProperty('--a-accent', '#333333');
    schemeListeners.forEach((listener) => listener());
    await drawn();
    expect(argsOf('set fillStyle')).toContainEqual(['#333333']);
  });

  it('leaves nothing drawn or listening after destroy', async () => {
    const handle = await create(spec());
    const over = host.querySelector('.u-over')!;
    expect(schemeListeners.size).toBe(1);

    await destroy(handle);
    calls = [];
    document.documentElement.setAttribute('data-theme', 'dark');
    over.dispatchEvent(new MouseEvent('click', { clientX: 150 }));
    await drawn();

    expect(host.childElementCount).toBe(0);
    expect(schemeListeners.size).toBe(0);
    expect(onPick).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('is the engine of the weight chart, under the token the chart component asks for', () => {
    TestBed.configureTestingModule({ providers: [WEIGHT_CHART_PROVIDER] });

    expect(TestBed.inject(WEIGHT_CHART_ENGINE)).toBe(weightChartEngine);
    expect(TestBed.inject(CHART_ENGINE)).toBe(weightChartEngine);
  });
});
