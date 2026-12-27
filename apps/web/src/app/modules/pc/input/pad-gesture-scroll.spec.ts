import { ScrollTrack } from './pad-gesture-scroll';

describe('ScrollTrack', () => {
  const WINDOW_MS = 90;

  it('keeps the axis that dominated the first step until the next gesture', () => {
    const track = new ScrollTrack();
    expect(track.step(3, 10, 0, true)).toEqual({ dx: 0, dy: 10 });
    expect(track.step(20, 1, 16, true)).toEqual({ dx: 0, dy: 1 });

    track.reset();
    expect(track.step(10, 3, 32, true)).toEqual({ dx: 10, dy: 0 });
  });

  it('prefers the vertical axis on a tie', () => {
    expect(new ScrollTrack().step(5, -5, 0, true)).toEqual({ dx: 0, dy: -5 });
  });

  it('leaves both axes alone without the lock', () => {
    expect(new ScrollTrack().step(3, 10, 0, false)).toEqual({ dx: 3, dy: 10 });
  });

  it('measures the velocity of the locked steps inside the window', () => {
    const track = new ScrollTrack();
    track.step(0, 500, 0, true);
    track.step(7, 45, 100, true);
    track.step(7, 45, 120, true);
    expect(track.end(130, WINDOW_MS)).toEqual({ vx: 0, vy: 1 });
  });

  it('has no velocity when the fingers stopped before leaving', () => {
    const moving = new ScrollTrack();
    moving.step(0, 45, 100, true);
    expect(moving.end(160, WINDOW_MS)).toEqual({ vx: 0, vy: 0.5 });

    const stopped = new ScrollTrack();
    stopped.step(0, 45, 100, true);
    expect(stopped.end(161, WINDOW_MS)).toBeNull();
  });

  it('forgets the steps once the scroll ends or is reset', () => {
    const track = new ScrollTrack();
    expect(track.end(0, WINDOW_MS)).toBeNull();

    track.step(0, 45, 10, true);
    expect(track.end(20, WINDOW_MS)).not.toBeNull();
    expect(track.end(20, WINDOW_MS)).toBeNull();

    track.step(0, 45, 30, true);
    track.reset();
    expect(track.end(40, WINDOW_MS)).toBeNull();
  });
});
