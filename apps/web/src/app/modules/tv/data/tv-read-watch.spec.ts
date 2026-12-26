import { ReadWatch } from './tv-read-watch';

const DELAY = 200;
const TIMEOUT = 5_000;

describe('ReadWatch', () => {
  let delay: number;
  let timeout: number;
  let paused: boolean;
  let watch: ReadWatch;

  const flags = () => ({ skeleton: watch.skeleton(), timedOut: watch.timedOut() });
  const idle = { skeleton: false, timedOut: false };
  const waiting = { skeleton: true, timedOut: false };
  const failed = { skeleton: false, timedOut: true };

  beforeEach(() => {
    vi.useFakeTimers();
    delay = DELAY;
    timeout = TIMEOUT;
    paused = false;
    watch = new ReadWatch(
      () => delay,
      () => timeout,
      () => paused,
    );
  });

  afterEach(() => {
    watch.stop();
    vi.useRealTimers();
  });

  it('does nothing before a read begins', () => {
    watch.extend();
    watch.done();
    watch.stop();
    vi.advanceTimersByTime(TIMEOUT * 2);

    expect(flags()).toEqual(idle);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('shows the skeleton exactly at the delay and fails exactly at the timeout', () => {
    watch.begin();
    vi.advanceTimersByTime(DELAY - 1);
    expect(flags()).toEqual(idle);
    vi.advanceTimersByTime(1);
    expect(flags()).toEqual(waiting);
    vi.advanceTimersByTime(TIMEOUT - DELAY - 1);
    expect(flags()).toEqual(waiting);
    vi.advanceTimersByTime(1);
    expect(flags()).toEqual(failed);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never shows the skeleton when the timeout is shorter than the delay', () => {
    timeout = DELAY - 1;
    watch.begin();
    vi.advanceTimersByTime(DELAY * 2);

    expect(flags()).toEqual(failed);
  });

  it('does not push the deadline when begin is repeated while pending', () => {
    watch.begin();
    vi.advanceTimersByTime(TIMEOUT - 1);
    watch.begin();
    vi.advanceTimersByTime(1);

    expect(flags()).toEqual(failed);
  });

  it('starts a new wait with the current durations after a failure', () => {
    watch.begin();
    vi.advanceTimersByTime(TIMEOUT);
    delay = 10;
    timeout = 50;

    watch.begin();
    expect(flags()).toEqual(idle);
    vi.advanceTimersByTime(10);
    expect(flags()).toEqual(waiting);
    vi.advanceTimersByTime(40);
    expect(flags()).toEqual(failed);
  });

  it('restarts the deadline on extend and keeps the skeleton', () => {
    watch.begin();
    vi.advanceTimersByTime(TIMEOUT - 1);
    watch.extend();
    expect(flags()).toEqual(waiting);
    vi.advanceTimersByTime(TIMEOUT - 1);
    expect(flags()).toEqual(waiting);
    vi.advanceTimersByTime(1);
    expect(flags()).toEqual(failed);
  });

  it('keeps the original skeleton delay when extended before it', () => {
    watch.begin();
    vi.advanceTimersByTime(DELAY - 1);
    watch.extend();
    vi.advanceTimersByTime(1);

    expect(flags()).toEqual(waiting);
  });

  it('ignores extend after the failure', () => {
    watch.begin();
    vi.advanceTimersByTime(TIMEOUT);
    watch.extend();

    expect(flags()).toEqual(failed);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives a full new period for each deadline reached while paused', () => {
    paused = true;
    watch.begin();
    vi.advanceTimersByTime(TIMEOUT * 3);
    expect(flags()).toEqual(waiting);

    vi.advanceTimersByTime(1);
    paused = false;
    vi.advanceTimersByTime(TIMEOUT - 2);
    expect(flags()).toEqual(waiting);
    vi.advanceTimersByTime(1);
    expect(flags()).toEqual(failed);
  });

  it.each(['done', 'stop'] as const)('%s cancels both clocks before they fire', (end) => {
    watch.begin();
    watch[end]();

    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(TIMEOUT * 2);
    expect(flags()).toEqual(idle);
  });

  it.each(['done', 'stop'] as const)(
    '%s removes a visible skeleton and allows a new read',
    (end) => {
      watch.begin();
      vi.advanceTimersByTime(DELAY);
      watch[end]();
      expect(flags()).toEqual(idle);

      watch.begin();
      vi.advanceTimersByTime(DELAY);
      expect(flags()).toEqual(waiting);
    },
  );

  it('keeps a shown failure on stop and clears it on done', () => {
    watch.begin();
    vi.advanceTimersByTime(TIMEOUT);

    watch.stop();
    expect(flags()).toEqual(failed);
    watch.done();
    expect(flags()).toEqual(idle);
  });
});
