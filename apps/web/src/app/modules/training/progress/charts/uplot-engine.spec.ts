import { vi } from 'vitest';
import type UPlot from 'uplot';
import { CHART_HEIGHT, type ChartSpec } from './chart-types';
import { uplotEngine } from './uplot-engine';

const library = vi.hoisted(() => ({ plots: [] as unknown[] }));

/** The real library needs a canvas and `matchMedia`, which jsdom lacks. */
vi.mock('uplot', () => ({
  default: class {
    static readonly pxRatio = 2;
    readonly over = document.createElement('div');
    readonly bbox = { left: 40, top: 0, width: 500, height: 300 };
    readonly ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      setLineDash: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      fillText: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
    };
    readonly setData = vi.fn();
    readonly setSize = vi.fn();
    readonly redraw = vi.fn();
    readonly destroy = vi.fn();
    readonly valToPos = vi.fn((value: number) => value * 10);
    readonly posToVal = vi.fn((position: number) => position);

    constructor(
      readonly options: unknown,
      readonly data: unknown,
      readonly host: HTMLElement,
    ) {
      library.plots.push(this);
    }
  },
}));

interface FakePlot {
  readonly options: UPlot.Options;
  readonly data: UPlot.AlignedData;
  readonly host: HTMLElement;
  readonly over: HTMLElement;
  readonly ctx: Record<string, ReturnType<typeof vi.fn>> & Record<string, unknown>;
  readonly setData: ReturnType<typeof vi.fn>;
  readonly setSize: ReturnType<typeof vi.fn>;
  readonly redraw: ReturnType<typeof vi.fn>;
  readonly destroy: ReturnType<typeof vi.fn>;
}

function spec(overrides: Partial<ChartSpec> = {}): ChartSpec {
  return {
    xs: [10, 20, 30],
    ys: [40, 45, 50],
    xRange: [5, 35],
    yRange: [35, 55],
    xTicks: [5, 35],
    yTicks: [35, 45, 55],
    goal: null,
    selected: null,
    formatX: (seconds) => `d${seconds}`,
    formatY: (value) => `${value} kg`,
    ...overrides,
  };
}

async function setup(initial: ChartSpec = spec()) {
  const host = document.createElement('div');
  host.style.fontFamily = 'serif';
  host.style.setProperty('--a-accent', '#111111');
  host.style.setProperty('--a-warn', '#222222');
  document.body.appendChild(host);
  const onPick = vi.fn();
  const handle = await uplotEngine.create(host, initial, 320, { onPick });
  const plot = library.plots.at(-1) as FakePlot;
  const draw = () => plot.options.hooks!.draw![0]!(plot as unknown as UPlot);
  const tap = (clientX: number) =>
    plot.over.dispatchEvent(new MouseEvent('click', { clientX, bubbles: true }));
  return { host, handle, plot, onPick, draw, tap };
}

/** Lets the mutation observer deliver its records. */
const settle = () => new Promise((resolve) => setTimeout(resolve));

/** The parts of an axis or scale option that the library calls back. */
function read(option: unknown, ...args: unknown[]): unknown {
  return (option as (...values: unknown[]) => unknown)(...args);
}

describe('uplotEngine', () => {
  afterEach(() => {
    library.plots.length = 0;
    document.body.replaceChildren();
    document.documentElement.removeAttribute('data-theme');
  });

  it('builds the chart inside the host with the requested size and a copy of the data', async () => {
    const initial = spec();
    const { host, plot } = await setup(initial);

    expect(plot.host).toBe(host);
    expect(plot.options.width).toBe(320);
    expect(plot.options.height).toBe(CHART_HEIGHT);
    expect(plot.options.legend).toEqual({ show: false });
    expect(plot.options.cursor).toEqual({ show: false });
    expect(plot.data).toEqual([initial.xs, initial.ys]);
    expect(plot.data[0]).not.toBe(initial.xs);
    expect(plot.data[1]).not.toBe(initial.ys);
  });

  it('takes ranges, ticks, labels and colors from the specification and the theme', async () => {
    const { plot } = await setup();
    const { scales, axes, series } = plot.options;
    const [x, y] = axes!;

    expect(scales!['x'].time).toBe(false);
    expect(read(scales!['x'].range)).toEqual([5, 35]);
    expect(read(scales!['y'].range)).toEqual([35, 55]);
    expect(read(x.splits)).toEqual([5, 35]);
    expect(read(y.splits)).toEqual([35, 45, 55]);
    expect(read(x.values, null, [5, 35])).toEqual(['d5', 'd35']);
    expect(read(y.values, null, [45])).toEqual(['45 kg']);
    expect(x.font).toBe('400 12px serif');
    expect(read(series[1].stroke)).toBe('#111111');
    expect(read(x.stroke)).toBe('#46544a');
  });

  it('draws the dashed goal line with its label and highlights the selected point', async () => {
    const { plot, draw } = await setup(
      spec({ goal: { value: 48, label: 'goal 48 kg' }, selected: 1 }),
    );

    draw();

    expect(plot.ctx['setLineDash']).toHaveBeenNthCalledWith(1, [12, 8]);
    expect(plot.ctx['moveTo']).toHaveBeenCalledWith(40, 480);
    expect(plot.ctx['lineTo']).toHaveBeenCalledWith(540, 480);
    expect(plot.ctx['fillText']).toHaveBeenCalledWith('goal 48 kg', 52, 472);
    expect(plot.ctx['font']).toBe('600 24px serif');
    expect(plot.ctx['arc']).toHaveBeenCalledWith(200, 450, 14, 0, Math.PI * 2);
    expect(plot.ctx['save']).toHaveBeenCalledTimes(2);
    expect(plot.ctx['restore']).toHaveBeenCalledTimes(2);
  });

  it('draws nothing on top without a goal or a selection inside the data', async () => {
    const { plot, draw } = await setup(spec({ selected: 3 }));

    draw();

    expect(plot.ctx['save']).not.toHaveBeenCalled();
  });

  it('reports the point nearest to the tap', async () => {
    const { plot, onPick, tap } = await setup();
    vi.spyOn(plot.over, 'getBoundingClientRect').mockReturnValue({ left: 100 } as DOMRect);

    tap(122);

    expect(onPick).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('accepts empty data: nothing to pick and nothing highlighted', async () => {
    const { plot, onPick, draw, tap } = await setup(spec({ xs: [], ys: [], selected: 0 }));

    draw();
    tap(10);

    expect(plot.data).toEqual([[], []]);
    expect(plot.ctx['arc']).not.toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
  });

  it('replaces data, ranges and picking targets on update', async () => {
    const { handle, plot, onPick, tap } = await setup();

    handle.update(spec({ xs: [100, 200], ys: [60, 65], xRange: [90, 210] }));
    tap(190);

    expect(plot.setData).toHaveBeenCalledExactlyOnceWith([
      [100, 200],
      [60, 65],
    ]);
    expect(read(plot.options.scales!['x'].range)).toEqual([90, 210]);
    expect(onPick).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('resizes the width and keeps the height', async () => {
    const { handle, plot } = await setup();

    handle.setWidth(411);

    expect(plot.setSize).toHaveBeenCalledExactlyOnceWith({ width: 411, height: CHART_HEIGHT });
  });

  it('reads the colors again and redraws when the theme changes', async () => {
    const { host, plot } = await setup();

    host.style.setProperty('--a-accent', '#333333');
    document.documentElement.setAttribute('data-theme', 'dark');
    await settle();

    expect(plot.redraw).toHaveBeenCalledExactlyOnceWith(true, false);
    expect(read(plot.options.series[1].stroke)).toBe('#333333');
  });

  it('releases the chart, the tap listener and the theme watcher on destroy', async () => {
    const { handle, plot, onPick, tap } = await setup();

    handle.destroy();
    tap(10);
    document.documentElement.setAttribute('data-theme', 'dark');
    await settle();

    expect(plot.destroy).toHaveBeenCalledOnce();
    expect(onPick).not.toHaveBeenCalled();
    expect(plot.redraw).not.toHaveBeenCalled();
  });
});
