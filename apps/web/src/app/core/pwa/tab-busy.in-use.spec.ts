import { answerTabBusyQueries, askOtherTabsInUse } from './tab-busy';
import { FakeBroadcastChannel, installFakeBroadcastChannel } from './tab-busy-test-kit';

describe('the in-use question of an automatic swap with other windows open', () => {
  let restore: () => void;
  const stops: (() => void)[] = [];

  beforeEach(() => {
    restore = installFakeBroadcastChannel();
  });

  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    restore();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('holds the swap when any other window has work in progress', async () => {
    stops.push(answerTabBusyQueries(window, () => false, 'tab-b'));
    stops.push(answerTabBusyQueries(window, (strict) => strict, 'tab-c'));
    expect(await askOtherTabsInUse(window, 2, 500, 'tab-a')).toBe(true);
  });

  it('returns as soon as every expected window says it is free', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    stops.push(answerTabBusyQueries(window, () => false, 'tab-b'));
    stops.push(answerTabBusyQueries(window, () => false, 'tab-c'));
    let settled = false;
    const asked = askOtherTabsInUse(window, 2, 500, 'tab-a').finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
    expect(await asked).toBe(false);
  });

  it('counts the same window answering twice only once, then treats the silence of the rest as free', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const twin = new FakeBroadcastChannel('uniover.tab-busy');
    twin.onmessage = (event) => {
      const ask = event.data as { id: string };
      twin.postMessage({ type: 'idle', id: ask.id, from: 'tab-b' });
      twin.postMessage({ type: 'idle', id: ask.id, from: 'tab-b' });
    };
    let settled = false;
    const asked = askOtherTabsInUse(window, 2, 500, 'tab-a').finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(await asked).toBe(false);
    twin.close();
  });

  it('waits for the deadline when no window is expected, and a frozen window never blocks it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    stops.push(answerTabBusyQueries(window, () => false, 'tab-b'));
    const asked = askOtherTabsInUse(window, 0, 500, 'tab-a');
    await vi.advanceTimersByTimeAsync(500);
    expect(await asked).toBe(false);
    expect(FakeBroadcastChannel.openCount()).toBe(1);
  });

  it('ignores its own messages and answers for other questions', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const noise = new FakeBroadcastChannel('uniover.tab-busy');
    noise.onmessage = (event) => {
      const ask = event.data as { id: string };
      noise.postMessage({ type: 'busy', id: ask.id, from: 'tab-a' });
      noise.postMessage({ type: 'busy', id: 'another-question', from: 'tab-b' });
    };
    const asked = askOtherTabsInUse(window, 1, 500, 'tab-a');
    await vi.advanceTimersByTimeAsync(500);
    expect(await asked).toBe(false);
    noise.close();
  });

  it('is free without BroadcastChannel or when asking throws', async () => {
    restore();
    const before = Object.getOwnPropertyDescriptor(window, 'BroadcastChannel');
    Reflect.deleteProperty(window, 'BroadcastChannel');
    expect(await askOtherTabsInUse(window, 1, 500, 'tab-a')).toBe(false);
    if (before) Object.defineProperty(window, 'BroadcastChannel', before);
    restore = installFakeBroadcastChannel();

    vi.spyOn(FakeBroadcastChannel.prototype, 'postMessage').mockImplementation(() => {
      throw new Error('closed');
    });
    expect(await askOtherTabsInUse(window, 1, 500, 'tab-a')).toBe(false);
    expect(FakeBroadcastChannel.openCount()).toBe(0);
  });
});
