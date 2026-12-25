import { DirectClock } from './direct-channel-clock';
import type { Link } from './direct-link';
import { GATHER_SETTLE_MS, GATHER_TIMEOUT_MS, gatherDirectIce } from './direct-signaling';

/** What the opening of the direct channel waits for, counted in messages and in order, never in elapsed time. */

function pointerLink() {
  const pings: number[] = [];
  let drop: () => void = () => undefined;
  const dropped = new Promise<never>((_, reject) => (drop = () => reject(new Error('dropped'))));
  dropped.catch(() => undefined);
  const pointer = {
    readyState: 'open',
    send: (text: string) => pings.push((JSON.parse(text) as { n: number }).n),
  };
  return { link: { pointer, dropped } as unknown as Link, pings, drop };
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('DirectClock opening', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('sends the second ping as soon as the agent answers the opening, with no timer', async () => {
    const { link, pings } = pointerLink();
    const clock = new DirectClock();
    clock.begin(link); // right behind the token
    expect(pings).toEqual([1]);

    let done = false;
    const sync = clock.sync(link).then(() => (done = true)); // the `ready` arrived
    expect(pings).toEqual([1, 2]);

    clock.unsynced(link, 1); // the pong of the first one, behind the `ready`: the second is already on its way
    expect(pings).toEqual([1, 2]);
    clock.synced();
    await sync;
    expect(done).toBe(true);
    await vi.runAllTimersAsync();
    expect(pings).toEqual([1, 2]);
  });

  it('a first ping that reached the agent before the token costs one more round trip, not a timer', async () => {
    const { link, pings } = pointerLink();
    const clock = new DirectClock();
    clock.begin(link);
    const sync = clock.sync(link);
    clock.unsynced(link, 2); // only the second one counted
    expect(pings).toEqual([1, 2, 3]);
    clock.synced();
    await sync;
  });

  it('answers without the scale never become a flood of pings', async () => {
    const { link, pings, drop } = pointerLink();
    const clock = new DirectClock();
    clock.begin(link);
    const sync = clock.sync(link).catch(() => undefined);
    for (let i = 0; i < 50; i++) clock.unsynced(link, pings.at(-1)!);
    expect(pings).toEqual([1, 2, 3]);
    drop();
    await sync;
  });

  it('a scale that is ready before the wait starts needs nothing else', async () => {
    const { link, pings } = pointerLink();
    const clock = new DirectClock();
    clock.begin(link);
    clock.synced();
    await clock.sync(link);
    expect(pings).toEqual([1]);
  });
});

describe('gatherDirectIce', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function gathering() {
    const connection = Object.assign(new EventTarget(), {
      iceGatheringState: 'gathering',
      localDescription: { type: 'offer', sdp: 'v=0' },
    });
    const candidate = (value: object | null) =>
      connection.dispatchEvent(Object.assign(new Event('icecandidate'), { candidate: value }));
    let done = false;
    void gatherDirectIce(connection as unknown as RTCPeerConnection).then(() => (done = true));
    return { connection, candidate, done: () => done };
  }

  it('does not wait for the deadline when the browser has its candidates and never says it ended', async () => {
    const { candidate, done } = gathering();
    candidate({ candidate: 'candidate:1' });
    await vi.advanceTimersByTimeAsync(GATHER_SETTLE_MS - 1);
    candidate({ candidate: 'candidate:2' }); // another address: the wait starts over
    await vi.advanceTimersByTimeAsync(GATHER_SETTLE_MS - 1);
    expect(done()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('counts the candidates that came before the wait', async () => {
    const connection = Object.assign(new EventTarget(), {
      iceGatheringState: 'gathering',
      localDescription: { type: 'offer', sdp: 'v=0\r\na=candidate:1 1 udp 1 x.local 1 typ host' },
    });
    let done = false;
    void gatherDirectIce(connection as unknown as RTCPeerConnection).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(GATHER_SETTLE_MS);
    expect(done).toBe(true);
  });

  it('without any candidate it still waits up to the deadline', async () => {
    const { done } = gathering();
    await vi.advanceTimersByTimeAsync(GATHER_TIMEOUT_MS - 1);
    expect(done()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done()).toBe(true);
  });

  it('ends at once when the browser says it ended', async () => {
    const { connection, candidate, done } = gathering();
    candidate({ candidate: 'candidate:1' });
    connection.iceGatheringState = 'complete';
    connection.dispatchEvent(new Event('icegatheringstatechange'));
    await settle();
    expect(done()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
