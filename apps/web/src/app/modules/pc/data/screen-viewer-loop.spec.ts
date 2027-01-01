import {
  SCREEN_HIGH_RTT_MS,
  SCREEN_NORMAL_RTT_MS,
  ScreenFrameLoop,
  type ScreenViewRequest,
} from './screen-viewer';
import { VIEW } from './screen-viewer-test-kit';

describe('ScreenFrameLoop', () => {
  let sent: Record<string, unknown>[];
  let timeouts: number;
  let view: ScreenViewRequest | null;

  const make = (fps = 5) =>
    new ScreenFrameLoop({
      send: (text) => sent.push(JSON.parse(text)),
      view: () => view,
      onTimeout: () => timeouts++,
      fps,
      timeoutMs: 10_000,
      slowMs: 1_000,
    });

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    timeouts = 0;
    view = VIEW;
  });
  afterEach(() => vi.useRealTimers());

  it('asks with the fields the PC reads, and resets its counters on the first request only', () => {
    const loop = make(5);
    loop.start();
    expect(sent).toEqual([{ k: 's.get', monitor: 1, width: 1280, fps: 5, marker: 0, reset: true }]);
    loop.answered();
    vi.advanceTimersByTime(250);
    expect(sent[1]).toEqual({
      k: 's.get',
      monitor: 1,
      width: 1280,
      fps: 5,
      marker: 0,
      reset: false,
    });
    loop.stop();
  });

  it('names the image on show as the base, but not while it starts over', () => {
    const asked: boolean[] = [];
    const loop = new ScreenFrameLoop({
      send: (text) => sent.push(JSON.parse(text)),
      view: (reset) => {
        asked.push(reset);
        return { ...VIEW, base: reset ? undefined : 9 };
      },
      onTimeout: () => timeouts++,
    });
    loop.start();
    loop.answered();
    vi.advanceTimersByTime(1_000);
    expect(asked).toEqual([true, false]);
    expect(sent[0]).not.toHaveProperty('base');
    expect(sent[1]).toMatchObject({ reset: false, base: 9 });
  });

  it('asks for one frame at a time and the next only after the answer', () => {
    const loop = make();
    loop.start();
    vi.advanceTimersByTime(5_000);
    expect(sent).toHaveLength(1);
    loop.answered();
    vi.advanceTimersByTime(250);
    expect(sent).toHaveLength(2);
    loop.stop();
  });

  it('spaces requests by the frame rate', () => {
    const loop = make(5);
    loop.start();
    vi.advanceTimersByTime(50);
    loop.answered();
    vi.advanceTimersByTime(100);
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(60);
    expect(sent).toHaveLength(2);
    loop.stop();
  });

  it('ignores an answer when nothing is pending', () => {
    const loop = make();
    loop.start();
    expect(loop.answered()).toBe(true);
    expect(loop.answered()).toBe(false);
    vi.advanceTimersByTime(1_000);
    expect(sent).toHaveLength(2);
    loop.stop();
  });

  it('waits for the monitor size before asking', () => {
    view = null;
    const loop = make();
    loop.start();
    expect(sent).toHaveLength(0);
    view = VIEW;
    loop.start();
    expect(sent).toHaveLength(1);
    expect(sent[0]['reset']).toBe(true);
    loop.stop();
  });

  it('restart with a request pending keeps it and sends the new view only after the answer', () => {
    const loop = make();
    loop.start();
    view = { monitor: 2, width: 640 };
    loop.restart();
    vi.advanceTimersByTime(5_000);
    expect(sent.map((m) => m['width'])).toEqual([1280]);

    expect(loop.answered()).toBe(true);
    vi.advanceTimersByTime(0);
    expect(sent.map((m) => m['width'])).toEqual([1280, 640]);
    expect(sent.map((m) => m['monitor'])).toEqual([1, 2]);
    expect(sent.map((m) => m['reset'])).toEqual([true, true]);
    loop.stop();
  });

  it('restart(lost) drops the pending request, stops its watchdog and asks at once with the new view', () => {
    const loop = make();
    loop.start();
    view = { monitor: 2, width: 640 };
    loop.restart(true);
    expect(sent.map((m) => m['monitor'])).toEqual([1, 2]);
    expect(sent[1]['reset']).toBe(true);
    // O pedido perdido não pode mais gerar timeout; o novo, sim, e só no seu prazo.
    vi.advanceTimersByTime(9_999);
    expect(timeouts).toBe(0);
    vi.advanceTimersByTime(2);
    expect(timeouts).toBe(1);
    loop.stop();
  });

  it('restart(lost) with nothing pending behaves like restart', () => {
    const loop = make();
    loop.start();
    loop.answered();
    loop.restart(true);
    expect(sent).toHaveLength(2);
    loop.stop();
  });

  it('restart with nothing pending asks at once', () => {
    const loop = make();
    loop.start();
    loop.answered();
    view = { monitor: 2, width: 640 };
    loop.restart();
    expect(sent.map((m) => m['width'])).toEqual([1280, 640]);
    expect(sent[1]['monitor']).toBe(2);
    expect(sent[1]['reset']).toBe(true);
    loop.stop();
  });

  it('slows down while the answer is a locked state', () => {
    const loop = make();
    loop.start();
    loop.answered(true);
    vi.advanceTimersByTime(900);
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(150);
    expect(sent).toHaveLength(2);
    loop.stop();
  });

  it('reports a timeout when the PC does not answer', () => {
    const loop = make();
    loop.start();
    vi.advanceTimersByTime(9_999);
    expect(timeouts).toBe(0);
    vi.advanceTimersByTime(2);
    expect(timeouts).toBe(1);
    loop.stop();
  });

  it('stops asking and does not report a timeout after stop', () => {
    const loop = make();
    loop.start();
    loop.stop();
    vi.advanceTimersByTime(30_000);
    expect(sent).toHaveLength(1);
    expect(timeouts).toBe(0);
    expect(loop.active).toBe(false);
  });
});

describe('ScreenFrameLoop on a slow path', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A running loop; `soon` answers the request in flight and returns whether the next one left at the normal pace. */
  const setup = (rttMs: () => number | null) => {
    const send = vi.fn();
    const loop = new ScreenFrameLoop({
      send,
      view: () => ({ monitor: 1, width: 1280 }),
      onTimeout: vi.fn(),
      fps: 5,
      slowMs: 1_000,
      rttMs,
    });
    const soon = () => {
      const before = send.mock.calls.length;
      loop.answered();
      vi.advanceTimersByTime(200);
      const left = send.mock.calls.length > before;
      vi.advanceTimersByTime(800);
      return left;
    };
    loop.start();
    return { loop, soon };
  };

  it('slows down while the round trip is high and comes back only when it is low', () => {
    let rtt: number | null = SCREEN_HIGH_RTT_MS;
    const { loop, soon } = setup(() => rtt);
    expect(soon()).toBe(false);
    rtt = SCREEN_NORMAL_RTT_MS + 1;
    expect(soon()).toBe(false);
    rtt = SCREEN_NORMAL_RTT_MS;
    expect(soon()).toBe(true);
    rtt = SCREEN_HIGH_RTT_MS - 1;
    expect(soon()).toBe(true);
    loop.stop();
  });

  it('returns to the normal pace after one peak on a path of about 200 ms', () => {
    let rtt = 320;
    const { loop, soon } = setup(() => rtt);
    expect(soon()).toBe(false);
    rtt = 200;
    expect(soon()).toBe(true);
    loop.stop();
  });
});
