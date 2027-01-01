import { SCREEN_FPS, ScreenFrameLoop } from './screen-viewer';
import { VIEW } from './screen-viewer-test-kit';

describe('ScreenFrameLoop right after a touch or key', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A running loop at the usual pace whose PC takes `answerMs` to answer; `sent` has the time and the body of each request. */
  const setup = ({ answerMs = 0, rtt = 0 } = {}) => {
    const sent: { at: number; fps: number; reset: boolean }[] = [];
    const startedAt = performance.now();
    const onTimeout = vi.fn();
    const loop = new ScreenFrameLoop({
      send: (text) => {
        const { fps, reset } = JSON.parse(text) as { fps: number; reset: boolean };
        sent.push({ at: performance.now() - startedAt, fps, reset });
        if (answerMs !== Infinity) setTimeout(() => loop.answered(), answerMs);
      },
      view: () => VIEW,
      onTimeout,
      rttMs: () => rtt,
    });
    loop.start();
    const times = () => sent.map(({ at }) => Math.round(at));
    return { loop, sent, times, onTimeout };
  };

  it('asks every 100 ms at 10 per second for 1.5 s, then returns to the usual pace', () => {
    const { loop, sent } = setup();
    vi.advanceTimersByTime(10);
    loop.hurry();
    vi.advanceTimersByTime(1_490);
    expect(sent.slice(1).map(({ at }) => Math.round(at))).toEqual(
      Array.from({ length: 15 }, (_, n) => (n + 1) * 100),
    );
    expect(sent.slice(1).every(({ fps, reset }) => fps === 10 && !reset)).toBe(true);

    const during = sent.length;
    vi.advanceTimersByTime(1_000);
    const after = sent.slice(during);
    // The first one was already set for 100 ms; from there on the gaps are the usual ones.
    expect(after.map(({ fps }) => fps)).toEqual(after.map(() => SCREEN_FPS));
    for (let n = 1; n < after.length; n++) {
      expect(after[n].at - after[n - 1].at).toBeGreaterThanOrEqual(Math.floor(1000 / SCREEN_FPS));
    }
    loop.stop();
  });

  it('counts the 1.5 s from the last call', () => {
    const { loop, sent } = setup();
    loop.hurry();
    vi.advanceTimersByTime(1_000);
    loop.hurry();
    vi.advanceTimersByTime(1_450);
    expect(sent.at(-1)).toMatchObject({ at: 2_400, fps: 10 });
    loop.stop();
  });

  it('moves a waiting request forward, at once when 100 ms have already passed', () => {
    const { loop, times } = setup();
    vi.advanceTimersByTime(120);
    expect(times()).toEqual([0]);
    loop.hurry();
    vi.advanceTimersByTime(0);
    expect(times()).toEqual([0, 120]);
    loop.stop();
  });

  it('does not put off the waiting request when called again and again', () => {
    const { loop, times } = setup();
    for (let n = 0; n < 10; n++) {
      loop.hurry();
      vi.advanceTimersByTime(10);
    }
    expect(times()).toEqual([0, 100]);
    loop.stop();
  });

  it('never has two requests in progress', () => {
    const { loop, times, onTimeout } = setup({ answerMs: Infinity });
    loop.hurry();
    vi.advanceTimersByTime(1_000);
    loop.hurry();
    vi.advanceTimersByTime(1_000);
    expect(times()).toEqual([0]);
    // The deadline of the request in progress stays the same.
    vi.advanceTimersByTime(8_000);
    expect(onTimeout).toHaveBeenCalledOnce();
    loop.stop();
  });

  it('asks as soon as the answer comes on a slow link, and slows down again after it', () => {
    const { loop, sent } = setup({ answerMs: 400, rtt: 400 });
    // A timer of 0 ms takes 1 ms, and the steps add up.
    const times = () => sent.map(({ at }) => Math.round(at / 10) * 10);
    vi.advanceTimersByTime(500);
    expect(times()).toEqual([0]);
    loop.hurry();
    vi.advanceTimersByTime(1_500);
    expect(times()).toEqual([0, 500, 900, 1_300, 1_700]);
    vi.advanceTimersByTime(2_000);
    expect(times().slice(5)).toEqual([2_700, 3_700]);
    loop.stop();
  });

  it('keeps the slow pace that the answer asks for', () => {
    const { loop, times } = setup({ answerMs: Infinity });
    loop.hurry();
    loop.answered(true);
    vi.advanceTimersByTime(999);
    expect(times()).toEqual([0]);
    vi.advanceTimersByTime(1);
    expect(times()).toEqual([0, 1_000]);
    loop.stop();
  });

  it('does not hold back the request for a new view', () => {
    const { loop, times } = setup({ answerMs: Infinity });
    loop.restart();
    loop.answered();
    loop.hurry();
    vi.advanceTimersByTime(0);
    expect(times()).toEqual([0, 0]);
    loop.stop();
  });

  it('ignores the call when stopped', () => {
    const { loop, sent } = setup();
    loop.stop();
    loop.hurry();
    vi.advanceTimersByTime(5_000);
    expect(sent).toHaveLength(1);
    loop.start();
    expect(sent.at(-1)?.fps).toBe(SCREEN_FPS);
    loop.stop();
  });
});
