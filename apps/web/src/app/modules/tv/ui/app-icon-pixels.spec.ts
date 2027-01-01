import { differ, drawingBox, inkBox, near, ringOf, shrink } from './app-icon-pixels';

type Color = readonly [number, number, number, number];

const CLEAR: Color = [0, 0, 0, 0];
const BLACK: Color = [0, 0, 0, 255];
const RED: Color = [200, 0, 0, 255];
const PALE: Color = [255, 255, 255, 100];

function paint(size: number, color: (x: number, y: number) => Color): number[] {
  const data: number[] = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) data.push(...color(x, y));
  }
  return data;
}

const inside = (x: number, y: number, from: number, to: number) =>
  x >= from && x < to && y >= from && y < to;

describe('app icon pixels', () => {
  it('compares colors with room for compression noise', () => {
    const rgba = [10, 10, 10, 255, 28, 10, 10, 255, 29, 10, 10, 255];
    expect(near(rgba, 4, { r: 10, g: 10, b: 10 })).toBe(true);
    expect(near(rgba, 8, { r: 10, g: 10, b: 10 })).toBe(false);
    expect(differ(rgba, 0, 4)).toBe(false);
    expect(differ(rgba, 0, 8)).toBe(true);
  });

  it('shrinks a box to what is not background, or to nothing', () => {
    const whole = { x0: 0, y0: 0, x1: 8, y1: 8 };
    expect(shrink(whole, (x, y) => !inside(x, y, 2, 6))).toEqual({ x0: 2, y0: 2, x1: 6, y1: 6 });
    expect(shrink(whole, () => true)).toBeNull();
  });

  it('keeps a pale part of the drawing that goes well past the opaque one', () => {
    const rgba = paint(16, (x, y) =>
      inside(x, y, 6, 10) ? RED : inside(x, y, 2, 14) ? PALE : CLEAR,
    );
    expect(inkBox(rgba, 16, 16)).toEqual({ x0: 2, y0: 2, x1: 14, y1: 14 });
    expect(
      inkBox(
        paint(16, () => CLEAR),
        16,
        16,
      ),
    ).toBeNull();
  });

  it('reads the color of the outline of a box', () => {
    const rgba = paint(8, (x, y) => (inside(x, y, 1, 7) ? RED : BLACK));
    expect(ringOf(rgba, 8, { x0: 0, y0: 0, x1: 8, y1: 8 })).toEqual({
      opaqueShare: 1,
      color: { r: 0, g: 0, b: 0 },
      agreeShare: 1,
    });
  });

  it('boxes the color changes of a drawing on a plate', () => {
    const box = { x0: 0, y0: 0, x1: 16, y1: 16 };
    const rgba = paint(16, (x, y) => (inside(x, y, 5, 11) ? RED : BLACK));
    expect(drawingBox(rgba, 16, box)).toEqual({ x0: 4, y0: 4, x1: 12, y1: 12 });
    expect(
      drawingBox(
        paint(16, () => BLACK),
        16,
        box,
      ),
    ).toBeNull();
  });

  it('does not compare the right edge of a row with the start of the next one', () => {
    const rgba = paint(4, (x) => (x === 0 ? RED : x === 3 ? BLACK : CLEAR));
    expect(drawingBox(rgba, 4, { x0: 0, y0: 0, x1: 4, y1: 4 })).toBeNull();
  });
});
