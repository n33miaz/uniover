import { HttpErrorResponse } from '@angular/common/http';
import type { DeviceAgent } from './devices-api';
import { newPcs, watchNewPc } from './pc-watch';

const OPENED = Date.parse('2026-12-15T16:00:00Z');

function agent(id: string, over: Partial<DeviceAgent> = {}): DeviceAgent {
  return {
    id,
    name: `PC ${id}`,
    slug: id,
    platform: 'windows',
    connected: true,
    revoked: false,
    createdAt: '2026-12-01T10:00:00Z',
    lastSeenAt: null,
    canMaintain: false,
    canReadLogs: false,
    canRollback: false,
    ...over,
  };
}

describe('newPcs', () => {
  const ids = (agents: readonly DeviceAgent[], known: string[]) =>
    newPcs(agents, new Set(known), OPENED).map((a) => a.id);

  it('finds the computers that appeared after the page opened, connected or not yet', () => {
    const all = [agent('a'), agent('b'), agent('c', { connected: false })];
    expect(ids(all, ['a'])).toEqual(['b', 'c']);
  });

  it('counts a computer paired after the page opened even if the first answer already had it', () => {
    const fresh = agent('b', { createdAt: '2026-12-15T16:02:00Z' });
    expect(ids([agent('a'), fresh], ['a', 'b'])).toEqual(['b']);
  });

  it('ignores computers that were already there or lost their access', () => {
    expect(ids([agent('a'), agent('b', { revoked: true })], ['a'])).toEqual([]);
  });
});

describe('watchNewPc', () => {
  beforeEach(() => vi.useFakeTimers({ now: OPENED }));
  afterEach(() => vi.useRealTimers());

  function setup(
    answers: (readonly DeviceAgent[] | Error | HttpErrorResponse)[],
    expected: string | null = null,
  ) {
    const doc = Object.assign(new EventTarget(), {
      visibilityState: 'visible' as DocumentVisibilityState,
    });
    const list = vi.fn(async () => {
      const next = answers.length > 1 ? answers.shift()! : answers[0];
      if (!Array.isArray(next)) throw next;
      return next as readonly DeviceAgent[];
    });
    const found = vi.fn();
    const others = vi.fn();
    const refused = vi.fn();
    const expired = vi.fn();
    const stop = watchNewPc({
      list,
      doc,
      openedAt: OPENED,
      intervalMs: 4_000,
      maxMs: 60_000,
      expected: () => expected,
      found,
      others,
      refused,
      expired,
    });
    const offered = () => others.mock.lastCall?.[0].map((a: DeviceAgent) => a.id);
    return { doc, list, found, offered, refused, expired, stop };
  }

  it('asks again on its own until the expected computer connects, then stops', async () => {
    const waiting = agent('b', { connected: false });
    const { list, found, offered } = setup([[agent('a')], [waiting], [agent('b')]], 'b');
    await vi.advanceTimersByTimeAsync(4_000);
    expect(list).toHaveBeenCalledTimes(2);
    expect(found).not.toHaveBeenCalled();
    expect(offered()).toEqual([]);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(found).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(list).toHaveBeenCalledTimes(3);
  });

  it('only offers a computer nobody approved here, connected or not, and keeps waiting', async () => {
    const { list, found, offered } = setup(
      [[agent('a')], [agent('a'), agent('b'), agent('c')]],
      'c',
    );
    const nobody = setup([[agent('a')], [agent('a'), agent('b')]]);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(found).toHaveBeenCalledOnce();
    expect(list).toHaveBeenCalledTimes(2);
    expect(offered()).toEqual([]);
    expect(nobody.offered()).toEqual(['b']);
    expect(nobody.found).not.toHaveBeenCalled();
    expect(nobody.list).toHaveBeenCalledTimes(3);
    nobody.stop();
  });

  it('never ends on an expected computer that lost its access', async () => {
    const { found, stop } = setup([[agent('b', { revoked: true })]], 'b');
    await vi.advanceTimersByTimeAsync(8_000);
    expect(found).not.toHaveBeenCalled();
    stop();
  });

  it('checks at once when the tab comes back to the front', async () => {
    const { doc, list, found } = setup([[agent('a')], [agent('a'), agent('b')]], 'b');
    await vi.advanceTimersByTimeAsync(0);
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(list).toHaveBeenCalledTimes(1);
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(list).toHaveBeenCalledTimes(2);
    expect(found).toHaveBeenCalledOnce();
  });

  it('keeps trying through a network failure but gives up when the account may not list computers', async () => {
    const offline = setup([new Error('offline'), [agent('a')]]);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(offline.list).toHaveBeenCalledTimes(2);
    offline.stop();

    const refused = setup([new HttpErrorResponse({ status: 403 })]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(refused.list).toHaveBeenCalledOnce();
    expect(refused.refused).toHaveBeenCalledOnce();
  });

  it('stops after its time limit, says so once, and stays quiet when stopped by the page', async () => {
    const quiet = setup([[agent('a')]]);
    quiet.stop();
    const { list, expired, stop } = setup([[agent('a')]]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(expired).toHaveBeenCalledOnce();
    expect(quiet.expired).not.toHaveBeenCalled();
    const calls = list.mock.calls.length;
    expect(calls).toBeLessThanOrEqual(16);
    stop();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(list).toHaveBeenCalledTimes(calls);
  });
});
