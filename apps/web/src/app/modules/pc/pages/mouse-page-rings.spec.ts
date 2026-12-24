import { MousePageRings } from './mouse-page-rings';

function setup() {
  const pad = document.createElement('div');
  const box = vi
    .spyOn(pad, 'getBoundingClientRect')
    .mockReturnValue({ left: 10, top: 20 } as DOMRect);
  const surface = vi.fn(() => pad);
  return { box, surface, page: new MousePageRings(surface) };
}

describe('MousePageRings', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('starts empty and does not read the surface before the first tap', () => {
    const { page, surface } = setup();
    expect(page.rings()).toEqual([]);
    expect(surface).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('places the ring relative to the corner of the surface', () => {
    const { page } = setup();
    page.showRing('LEFT', { x: 110, y: 220 });
    expect(page.rings()).toEqual([{ id: 1, x: 100, y: 200, kind: 'left' }]);
  });

  it('counts from the inner edge of the border, where the ring is placed', () => {
    const { page, surface } = setup();
    Object.defineProperties(surface(), { clientLeft: { value: 2 }, clientTop: { value: 2 } });
    page.showRing('LEFT', { x: 110, y: 220 });
    expect(page.rings()[0]).toMatchObject({ x: 98, y: 198 });
  });

  it('measures the surface again on each tap', () => {
    const { page, box } = setup();
    page.showRing('LEFT', { x: 110, y: 220 });
    box.mockReturnValue({ left: 50, top: 60 } as DOMRect);
    page.showRing('LEFT', { x: 110, y: 220 });
    expect(page.rings().map(({ x, y }) => [x, y])).toEqual([
      [100, 200],
      [60, 160],
    ]);
  });

  it.each([
    ['LEFT', 'left'],
    ['RIGHT', 'right'],
    ['MIDDLE', 'middle'],
  ] as const)('draws the %s button as the %s ring', (button, kind) => {
    const { page } = setup();
    page.showRing(button, { x: 0, y: 0 });
    expect(page.rings()[0].kind).toBe(kind);
  });

  it('removes a ring 450 ms after its tap', () => {
    const { page } = setup();
    page.showRing('LEFT', { x: 110, y: 220 });
    vi.advanceTimersByTime(449);
    expect(page.rings()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(page.rings()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives each tap its own ring, which leaves on its own time', () => {
    const { page } = setup();
    page.showRing('LEFT', { x: 110, y: 220 });
    vi.advanceTimersByTime(200);
    page.showRing('RIGHT', { x: 110, y: 220 });
    expect(page.rings().map(({ id }) => id)).toEqual([1, 2]);
    vi.advanceTimersByTime(250);
    expect(page.rings().map(({ id }) => id)).toEqual([2]);
    vi.advanceTimersByTime(200);
    expect(page.rings()).toEqual([]);
  });

  it('leaves no timer behind once destroyed', () => {
    const { page } = setup();
    page.showRing('LEFT', { x: 110, y: 220 });
    page.showRing('RIGHT', { x: 110, y: 220 });
    expect(vi.getTimerCount()).toBe(2);
    page.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });
});
