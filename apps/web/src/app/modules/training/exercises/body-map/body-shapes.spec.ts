import { mirrorRect, rectPath, rectsOverlap } from './body-shapes';

describe('body shapes', () => {
  it('turns a rectangle into a path and mirrors it around the vertical axis', () => {
    expect(rectPath([1, 2, 4, 8])).toBe('M1 2H4V8H1Z');
    expect(mirrorRect([1, 2, 4, 8], 10)).toEqual([6, 2, 9, 8]);
  });

  it('tells overlapping rectangles from rectangles that only touch', () => {
    expect(rectsOverlap([0, 0, 10, 10], [5, 5, 15, 15])).toBe(true);
    expect(rectsOverlap([0, 0, 10, 10], [10, 0, 20, 10])).toBe(false);
    expect(rectsOverlap([0, 0, 10, 10], [0, 10, 10, 20])).toBe(false);
    expect(rectsOverlap([0, 0, 10, 10], [20, 20, 30, 30])).toBe(false);
  });
});
