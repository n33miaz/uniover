import { HttpErrorResponse } from '@angular/common/http';
import type { DeviceAgent } from './devices-api';
import { justConnected, watchNewPc } from './pc-watch';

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

describe('justConnected', () => {
  it('finds the computer that appeared after the page opened and is online', () => {
    const known = new Set(['a']);
    expect(justConnected([agent('a'), agent('b')], known, OPENED)?.id).toBe('b');
  });

  it('counts a computer paired after the page opened even if the first answer already had it', () => {
    const fresh = agent('b', { createdAt: '2026-12-15T16:02:00Z' });
    expect(justConnected([agent('a'), fresh], new Set(['a', 'b']), OPENED)?.id).toBe('b');
  });

  it('ignores computers that were already there, offline or revoked', () => {
    const known = new Set(['a']);
    expect(justConnected([agent('a')], known, OPENED)).toBeNull();
    expect(justConnected([agent('b', { connected: false })], known, OPENED)).toBeNull();
    expect(justConnected([agent('b', { revoked: true })], known, OPENED)).toBeNull();
  });
});

describe('watchNewPc', () => {
  beforeEach(() => vi.useFakeTimers({ now: OPENED }));
  afterEach(() => vi.useRealTimers());

  function setup(answers: (readonly DeviceAgent[] | Error | HttpErrorResponse)[]) {
    const doc = Object.assign(new EventTarget(), {
      visibilityState: 'visible' as DocumentVisibilityState,
    });
    const list = vi.fn(async () => {
      const next = answers.length > 1 ? answers.shift()! : answers[0];
      if (!Array.isArray(next)) throw next;
      return next as readonly DeviceAgent[];
    });
    const found = vi.fn();
    const stop = watchNewPc({
      list,
      doc,
      openedAt: OPENED,
      intervalMs: 4_000,
      maxMs: 60_000,
      found,
    });
    return { doc, list, found, stop };
  }

  it('asks again on its own until the new computer shows up, then stops', async () => {
    const { list, found } = setup([[agent('a')], [agent('a')], [agent('a'), agent('b')]]);
    await vi.advanceTimersByTimeAsync(0);
    expect(list).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(found).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(list).toHaveBeenCalledTimes(3);
  });

  it('checks at once when the tab comes back to the front', async () => {
    const { doc, list, found } = setup([[agent('a')], [agent('a'), agent('b')]]);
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
  });

  it('stops after its time limit and when stopped', async () => {
    const { list, stop } = setup([[agent('a')]]);
    await vi.advanceTimersByTimeAsync(120_000);
    const calls = list.mock.calls.length;
    expect(calls).toBeLessThanOrEqual(16);
    stop();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(list).toHaveBeenCalledTimes(calls);
  });
});
