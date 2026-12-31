import { TestBed } from '@angular/core/testing';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcApi } from './pc-api';
import { CANCELLED, type PcFailure, pcFailureOf } from './pc-failure';
import { DOWN_TIMEOUT_MS } from './pc-store-button';
import { PcStoreDrag, type PcStoreDragHost, UP_DRAIN_MS } from './pc-store-drag';
import { AccountChanged, UP_RETRY_BACKOFF_MS } from './pc-store-held-keys';

describe('PcStoreDrag', () => {
  const BLOCKED: PcFailure = { kind: 'offline', message: 'blocked' };
  const ABANDONED: PcFailure = { kind: 'timeout', message: 'abandoned' };
  const BACKOFF_TOTAL = UP_RETRY_BACKOFF_MS.reduce((sum, ms) => sum + ms, 0);

  let scope: string;
  let canSend: boolean;
  /** Each request of the button, as `action` plus its options, if any. */
  let sent: unknown[][];
  let answers: (() => Promise<void>)[];
  let changes: boolean[];
  let resumed: number;
  let settle: (limit?: number) => Promise<boolean>;
  let clicksSettled: boolean;

  const fail = () => Promise.reject(new Error('down'));

  const pending = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => (resolve = done));
    answers.push(() => promise);
    return resolve;
  };

  const create = (): PcStoreDrag => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: PcApi,
          useValue: {
            click: (_button: string, action: string, options?: object) => {
              sent.push(options ? [action, options] : [action]);
              return answers.shift()?.() ?? Promise.resolve();
            },
          },
        },
        { provide: PcChoice, useValue: { scope: () => scope } },
      ],
    });
    const host: PcStoreDragHost = {
      canSend: () => canSend,
      account: () => scope,
      syncAccount: () => undefined,
      assertAccount: (owner) => {
        if (owner !== scope) throw new AccountChanged();
      },
      lateRelease: (up) => {
        const pc = scope;
        return () => {
          if (scope !== pc) void up(pc);
        };
      },
      changed: () => changes.push(drag.dragging()),
      pointer: {
        hold: () => undefined,
        settle: (limit?: number) => settle(limit),
        resume: () => resumed++,
      } as unknown as PcStoreDragHost['pointer'],
      input: {
        settleClicks: () => Promise.resolve(clicksSettled),
      } as unknown as PcStoreDragHost['input'],
      notices: {
        blocked: () => BLOCKED,
        abandoned: () => ABANDONED,
        run: async (call: () => Promise<void>) => {
          const asked = scope;
          try {
            await call();
            return null;
          } catch (error) {
            return scope === asked ? pcFailureOf(error) : CANCELLED;
          }
        },
      } as unknown as PcStoreDragHost['notices'],
    };
    const drag: PcStoreDrag = TestBed.runInInjectionContext(() => new PcStoreDrag(host));
    return drag;
  };

  /** A drag already held, with the record of its press cleared. */
  const held = async (): Promise<PcStoreDrag> => {
    const drag = create();
    await drag.start();
    sent = [];
    changes = [];
    return drag;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    scope = 'ana';
    canSend = true;
    sent = [];
    answers = [];
    changes = [];
    resumed = 0;
    settle = () => Promise.resolve(true);
    clicksSettled = true;
  });

  afterEach(() => vi.useRealTimers());

  it('presses on the first toggle and releases on the second', async () => {
    const drag = create();

    expect(await drag.toggle()).toBeNull();
    expect(sent).toEqual([['DOWN']]);
    expect(drag.dragging()).toBe(true);
    expect(changes).toEqual([true]);

    expect(await drag.toggle()).toBeNull();
    expect(sent).toEqual([['DOWN'], ['UP']]);
    expect(drag.dragging()).toBe(false);
    expect(drag.mayBeHeld).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it('sends nothing when the host cannot send', async () => {
    canSend = false;
    const drag = create();

    expect(await drag.start()).toBe(BLOCKED);
    expect(sent).toEqual([]);
    expect(drag.busy).toBe(false);
    expect(drag.mayBeHeld).toBe(false);
  });

  it('ignores a second press while the first is on the way', async () => {
    const answer = pending();
    const drag = create();

    const first = drag.start();
    expect(drag.busy).toBe(true);
    expect(await drag.toggle()).toBeNull();
    answer();
    await first;

    expect(sent).toEqual([['DOWN']]);
    expect(drag.pressEpoch).toBe(1);
  });

  it.each([
    ['the pointer movement', () => (settle = () => Promise.resolve(false))],
    ['a click', () => (clicksSettled = false)],
  ])('gives the press up when %s does not end', async (_what, stall) => {
    stall();
    const drag = create();

    expect(await drag.start()).toBe(ABANDONED);
    expect(sent).toEqual([]);
    expect(drag.mayBeHeld).toBe(false);
    expect(drag.busy).toBe(false);
    expect(resumed).toBe(1);
  });

  it('does not press when asked to release while the movement drains', async () => {
    let drained!: (ok: boolean) => void;
    settle = () => new Promise<boolean>((resolve) => (drained = resolve));
    const drag = create();

    const started = drag.start();
    await drag.release();
    drained(true);

    expect(await started).toBeNull();
    expect(sent).toEqual([]);
    expect(drag.dragging()).toBe(false);
  });

  it('holds the UP until the pointer drains, for at most UP_DRAIN_MS', async () => {
    const drag = await held();
    // A movement that never ends: only the limit given by the drag stops the wait.
    settle = (limit) => new Promise<boolean>((resolve) => setTimeout(() => resolve(false), limit));

    const released = drag.release();
    await vi.advanceTimersByTimeAsync(UP_DRAIN_MS - 1);
    expect(sent).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(await released).toBeNull();
    expect(sent).toEqual([['UP']]);
    expect(drag.dragging()).toBe(false);
  });

  /** A movement in flight that lands after `ms`, unless the limit given to `settle` ends first. */
  const landsAfter = (ms: number) => (limit?: number) =>
    new Promise<boolean>((resolve) => {
      const giveUp = setTimeout(() => resolve(false), limit);
      setTimeout(() => {
        clearTimeout(giveUp);
        resolve(true);
      }, ms);
    });

  it('sends the UP as soon as the pending movement lands, without waiting out the limit', async () => {
    const drag = await held();
    settle = landsAfter(200);

    const released = drag.release();
    await vi.advanceTimersByTimeAsync(199);
    expect(sent).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(await released).toBeNull();
    expect(sent).toEqual([['UP']]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores other requests while a release drains, then accepts a new press', async () => {
    const drag = await held();
    settle = landsAfter(UP_DRAIN_MS * 2);

    const released = drag.release();
    expect(await drag.release({ persistent: true })).toBeNull();
    expect(await drag.toggle()).toBeNull();
    expect(await drag.start()).toBeNull();
    expect(sent).toEqual([]);

    await vi.advanceTimersByTimeAsync(UP_DRAIN_MS);
    await released;
    expect(sent).toEqual([['UP']]);
    expect(drag.busy).toBe(false);

    settle = () => Promise.resolve(true);
    await drag.toggle();
    expect(sent).toEqual([['UP'], ['DOWN']]);
    expect(drag.dragging()).toBe(true);
  });

  it('does not wait for the drain when the page is hidden during a release', async () => {
    const drag = await held();
    settle = landsAfter(200);

    const released = drag.release();
    drag.releaseOnHide(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([['UP', { keepalive: true }]]);
    expect(drag.dragging()).toBe(false);

    // The release that was draining still sends its own UP: one more is harmless.
    await vi.advanceTimersByTimeAsync(200);
    expect(await released).toBeNull();
    expect(sent).toEqual([['UP', { keepalive: true }], ['UP']]);
    expect(drag.busy).toBe(false);
    expect(drag.mayBeHeld).toBe(false);
  });

  it('drops the UP when the PC changes while the pointer drains', async () => {
    const drag = await held();
    settle = () => {
      scope = 'bia';
      return Promise.resolve(true);
    };

    expect(await drag.release()).toBe(CANCELLED);
    expect(sent).toEqual([]);
  });

  it('releases on the old PC when a late DOWN answers after the PC changed', async () => {
    const answer = pending();
    const drag = create();

    const started = drag.start();
    await vi.advanceTimersByTimeAsync(0);
    scope = 'bia';
    await vi.advanceTimersByTimeAsync(DOWN_TIMEOUT_MS);
    expect(await started).toBe(CANCELLED);
    expect(sent).toEqual([['DOWN']]);

    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([['DOWN'], ['UP', { pc: 'ana' }]]);
    expect(drag.dragging()).toBe(false);
  });

  it('does not show as held a press that answers after the PC changed', async () => {
    const answer = pending();
    const drag = create();

    const started = drag.start();
    await vi.advanceTimersByTimeAsync(0);
    scope = 'bia';
    answer();

    expect(await started).toBeNull();
    expect(drag.dragging()).toBe(false);
    expect(changes).toEqual([]);
  });

  it('sends an UP right after a DOWN that failed', async () => {
    answers.push(fail);
    const drag = create();

    expect(await drag.start()).not.toBeNull();
    expect(sent).toEqual([['DOWN'], ['UP']]);
    expect(drag.mayBeHeld).toBe(false);
    expect(drag.dragging()).toBe(false);
  });

  it('retries with backoff the UP asked for while the DOWN was in flight', async () => {
    const answer = pending();
    answers.push(fail);
    const drag = create();

    const started = drag.start();
    await vi.advanceTimersByTimeAsync(0);
    await drag.release();
    expect(sent).toEqual([['DOWN']]);

    answer();
    await vi.advanceTimersByTimeAsync((UP_RETRY_BACKOFF_MS[0] ?? 0) - 1);
    expect(sent).toEqual([['DOWN'], ['UP']]);
    await vi.advanceTimersByTimeAsync(1);

    expect(await started).toBeNull();
    expect(sent).toEqual([['DOWN'], ['UP'], ['UP']]);
    expect(drag.mayBeHeld).toBe(false);
    expect(drag.dragging()).toBe(false);
  });

  it('retries a persistent release until it passes', async () => {
    const drag = await held();
    answers.push(fail);

    const released = drag.release({ persistent: true });
    await vi.advanceTimersByTimeAsync(UP_RETRY_BACKOFF_MS[0] ?? 0);

    expect(await released).toBeNull();
    expect(sent).toEqual([['UP'], ['UP']]);
    expect(changes).toEqual([false]);
  });

  it('keeps the button held when every retry fails', async () => {
    const drag = await held();
    answers = Array.from({ length: UP_RETRY_BACKOFF_MS.length + 1 }, () => fail);

    const released = drag.release({ persistent: true });
    await vi.advanceTimersByTimeAsync(BACKOFF_TOTAL);

    expect(await released).not.toBeNull();
    expect(sent).toHaveLength(UP_RETRY_BACKOFF_MS.length + 1);
    expect(drag.dragging()).toBe(true);
    expect(drag.busy).toBe(false);
  });

  it('tries a plain release once and lets a later one succeed', async () => {
    const drag = await held();
    answers.push(fail);

    expect(await drag.release()).not.toBeNull();
    expect(drag.dragging()).toBe(true);

    expect(await drag.release()).toBeNull();
    expect(sent).toEqual([['UP'], ['UP']]);
    expect(drag.dragging()).toBe(false);
  });

  it('stops retrying once the PC changes, then resets on discard', async () => {
    const drag = await held();
    answers.push(fail);

    const released = drag.release({ persistent: true });
    await vi.advanceTimersByTimeAsync(0);
    scope = 'bia';
    await vi.advanceTimersByTimeAsync(BACKOFF_TOTAL);
    await released;
    expect(sent).toEqual([['UP']]);

    drag.discard();
    expect(drag.dragging()).toBe(false);
    expect(drag.mayBeHeld).toBe(false);
    expect(changes).toEqual([false]);
  });

  it('releases at once with keepalive when the page is hidden', async () => {
    const drag = await held();

    drag.releaseOnHide(false);
    await vi.advanceTimersByTimeAsync(0);

    expect(sent).toEqual([['UP', { keepalive: true }]]);
    expect(drag.dragging()).toBe(false);
    expect(drag.mayBeHeld).toBe(false);
  });

  it('queues a keepalive UP behind the DOWN when hidden during the press', async () => {
    const answer = pending();
    const drag = create();

    const started = drag.start();
    await vi.advanceTimersByTimeAsync(0);
    drag.releaseOnHide(false);
    expect(sent).toEqual([['DOWN']]);

    answer();
    await started;
    expect(sent).toEqual([['DOWN'], ['UP', { keepalive: true }]]);
    expect(drag.dragging()).toBe(false);
  });

  it('also sends an immediate UP when the page dies during the press', async () => {
    const answer = pending();
    const drag = create();

    const started = drag.start();
    await vi.advanceTimersByTimeAsync(0);
    drag.releaseOnHide(true);
    expect(sent).toEqual([['DOWN'], ['UP', { keepalive: true }]]);

    answer();
    await started;
    expect(sent).toHaveLength(3);
    expect(drag.mayBeHeld).toBe(false);
  });
});
