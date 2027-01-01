import { Glide } from './climate-glide';

describe('Glide', () => {
  let drawn: number[];
  let glide: Glide;
  const last = () => drawn.at(-1)!;

  beforeEach(() => {
    vi.useFakeTimers();
    drawn = [];
    glide = new Glide(window, (value) => drawn.push(value));
    glide.to(0, { still: true });
  });
  afterEach(() => {
    glide.stop();
    vi.useRealTimers();
  });

  it('draws the first place at once, and every place when it may not move', () => {
    glide.to(0.5, { still: true });
    expect(drawn).toEqual([0, 0.5]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('arrives inside the slow duration, without passing the end, and stops', () => {
    glide.to(1);
    expect(last()).toBe(0);
    vi.advanceTimersByTime(360);
    expect(last()).toBe(1);
    expect(drawn.length).toBeGreaterThan(8);
    expect([...drawn].sort((a, b) => a - b)).toEqual(drawn);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('follows a held key in one glide that never stands still between two steps', () => {
    const places: number[] = [];
    for (let step = 1; step <= 6; step++) {
      glide.to(step / 14);
      for (let part = 0; part < 5; part++) {
        vi.advanceTimersByTime(50);
        places.push(last());
      }
    }
    // From the second step on, every moment goes on: at least a fifth of the mean speed.
    const moved = places.slice(5).map((place, at) => place - places[at + 4]);
    expect(Math.min(...moved)).toBeGreaterThan(1 / 14 / 5 / 5);
    vi.advanceTimersByTime(700);
    expect(last()).toBe(6 / 14);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('turns back from where it is, without a jump', () => {
    glide.to(1);
    vi.advanceTimersByTime(64);
    const before = last();
    glide.to(0);
    vi.advanceTimersByTime(17);
    expect(Math.abs(last() - before)).toBeLessThan(0.3);
    vi.advanceTimersByTime(1000);
    expect(last()).toBe(0);
  });
});
