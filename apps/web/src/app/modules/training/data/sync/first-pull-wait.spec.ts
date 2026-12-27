import { FirstPullWait } from './first-pull-wait';

describe('FirstPullWait', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const create = () => new FirstPullWait(100, 500, 1_000);

  it('expires at the boot ceiling when the pass never gets to start', () => {
    const wait = create();
    wait.awaitNetwork();
    wait.workLocally();
    vi.advanceTimersByTime(999);
    expect(wait.expired()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(wait.expired()).toBe(true);
    expect(wait.settled()).toBe(false);
  });

  it('restarts the network deadline and gives local writes the wider one', () => {
    const wait = create();
    wait.armDeadline();
    vi.advanceTimersByTime(99);
    wait.awaitNetwork();
    vi.advanceTimersByTime(99);
    wait.workLocally();
    vi.advanceTimersByTime(499);
    expect(wait.expired()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(wait.expired()).toBe(true);
  });

  it('arms the pass deadline only once', () => {
    const wait = create();
    wait.armDeadline();
    vi.advanceTimersByTime(60);
    wait.armDeadline();
    vi.advanceTimersByTime(40);
    expect(wait.expired()).toBe(true);
  });

  it('leaves no timer once the first pass settles', () => {
    const wait = create();
    wait.armDeadline();
    wait.settle();
    wait.awaitNetwork();
    wait.workLocally();
    expect(wait.settled()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
