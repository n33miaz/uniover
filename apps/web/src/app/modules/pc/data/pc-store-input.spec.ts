import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { PcChoice } from '../../../core/direct/pc-choice';
import { SessionState } from '../../../core/session/session-state';
import { PcApi } from './pc-api';
import { CANCELLED, type PcFailure, pcFailureOf } from './pc-failure';
import { INPUT_TIMEOUT_MS, PcStoreInput, raceTimeout } from './pc-store-input';
import type { PcStoreNotices } from './pc-store-notices';
import { MOVE_SETTLE_MS, type PcStorePointer } from './pc-store-pointer';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const offline = () => new HttpErrorResponse({ status: 0 });
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('raceTimeout', () => {
  it('reports a request answered in time as not timed out', async () => {
    await expect(raceTimeout(Promise.resolve(), 100)).resolves.toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('passes on the error of a request that fails first', async () => {
    const error = offline();

    await expect(raceTimeout(Promise.reject(error), 100)).rejects.toBe(error);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ends the wait at the deadline, without an answer', async () => {
    const timedOut = vi.fn();
    void raceTimeout(deferred().promise, 100).then(timedOut);

    await vi.advanceTimersByTimeAsync(99);
    expect(timedOut).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(timedOut).toHaveBeenCalledWith(true);
  });
});

describe('PcStoreInput', () => {
  const api = { text: vi.fn(), edit: vi.fn(), click: vi.fn() };
  const pointer = { hold: vi.fn(), resume: vi.fn(), settle: vi.fn() };
  const blocked: PcFailure = { kind: 'offline', message: 'blocked' };
  const abandoned: PcFailure = { kind: 'timeout', message: 'abandoned' };
  const syncAccount = vi.fn();
  let scope: string;
  let person: string;
  let canSend: boolean;
  let clickV2: boolean;
  let input: PcStoreInput;

  beforeEach(() => {
    vi.clearAllMocks();
    for (const call of [api.text, api.edit, api.click])
      call.mockReset().mockResolvedValue(undefined);
    pointer.settle.mockReset().mockResolvedValue(true);
    scope = 'pc-a';
    person = 'person-a';
    canSend = true;
    clickV2 = true;
    TestBed.configureTestingModule({
      providers: [
        { provide: PcApi, useValue: api },
        { provide: PcChoice, useValue: { scope: () => scope } },
        { provide: SessionState, useValue: { accountId: () => person } },
      ],
    });
    const notices = {
      blocked: () => blocked,
      abandoned: () => abandoned,
      run: (call: () => Promise<void>) => call().then(() => null, pcFailureOf),
    };
    input = TestBed.runInInjectionContext(
      () =>
        new PcStoreInput({
          canSend: () => canSend,
          account: () => scope,
          syncAccount,
          supportsClickV2: () => clickV2,
          pointer: pointer as unknown as PcStorePointer,
          notices: notices as unknown as PcStoreNotices,
        }),
    );
  });

  describe('input queue', () => {
    it('sends nothing when the PC cannot receive', async () => {
      canSend = false;

      expect(await input.text('abc')).toBe(blocked);
      expect(api.text).not.toHaveBeenCalled();
    });

    it('passes the target of a text only when there is one', async () => {
      await input.text('abc');
      await input.text('def', 'vlc');

      expect(api.text.mock.calls).toEqual([['abc'], ['def', 'vlc']]);
    });

    it('sends the next request only after the previous one was answered', async () => {
      const first = deferred();
      api.text.mockReturnValueOnce(first.promise);
      const edit = { erase: 1 };

      const typed = input.text('abc');
      const edited = input.textEdit(edit);
      const emptied = vi.fn();
      void input.tail.then(emptied);
      await flush();
      expect(api.edit).not.toHaveBeenCalled();
      expect(emptied).not.toHaveBeenCalled();

      first.resolve();
      expect(await typed).toBeNull();
      expect(await edited).toBeNull();
      expect(api.edit).toHaveBeenCalledWith(edit);
      await flush();
      expect(emptied).toHaveBeenCalled();
    });

    it('cancels what waited behind a failure, not what is asked afterwards', async () => {
      api.text.mockRejectedValueOnce(offline());

      const failed = input.text('abc');
      const waiting = input.text('def');

      expect(await failed).toEqual(pcFailureOf(offline()));
      expect(await waiting).toBe(CANCELLED);
      expect(await input.text('ghi')).toBeNull();
      expect(api.text.mock.calls).toEqual([['abc'], ['ghi']]);
    });

    it('gives up on an unanswered request as a timeout and cancels what waited', async () => {
      api.text.mockReturnValueOnce(deferred().promise);

      const stuck = input.text('abc');
      const waiting = input.text('def');
      await vi.advanceTimersByTimeAsync(INPUT_TIMEOUT_MS);

      expect((await stuck)?.kind).toBe('timeout');
      expect(await waiting).toBe(CANCELLED);
      expect(api.text).toHaveBeenCalledTimes(1);
    });

    it('never sends what was waiting when it is discarded', async () => {
      const waiting = input.text('abc');
      input.discard();

      expect(await waiting).toBe(CANCELLED);
      expect(api.text).not.toHaveBeenCalled();
    });

    it('never sends to another PC what was asked for the previous one', async () => {
      const waiting = input.text('abc');
      scope = 'pc-b';

      expect(await waiting).toBe(CANCELLED);
      expect(api.text).not.toHaveBeenCalled();
    });

    it('keeps the queue of the current PC when the previous one fails late', async () => {
      const late = deferred();
      api.text.mockReturnValueOnce(late.promise);
      const previous = input.text('abc');
      await flush();

      scope = 'pc-b';
      const current = input.text('def');
      late.reject(offline());

      expect(await previous).not.toBeNull();
      expect(await current).toBeNull();
      expect(api.text).toHaveBeenLastCalledWith('def');
    });
  });

  describe('click', () => {
    const options = { modifiers: ['CTRL'] } as never;

    it('sends nothing, and holds no movement, when the PC cannot receive', async () => {
      canSend = false;

      expect(await input.click('LEFT')).toBe(blocked);
      expect(syncAccount).toHaveBeenCalled();
      expect(pointer.hold).not.toHaveBeenCalled();
      expect(api.click).not.toHaveBeenCalled();
    });

    it('holds the movement until the click has left', async () => {
      const settled = deferred<boolean>();
      const answer = deferred();
      pointer.settle.mockReturnValueOnce(settled.promise);
      api.click.mockReturnValueOnce(answer.promise);

      const clicking = input.click('LEFT');
      await flush();
      expect(pointer.hold).toHaveBeenCalled();
      expect(api.click).not.toHaveBeenCalled();
      expect(pointer.resume).not.toHaveBeenCalled();

      settled.resolve(true);
      await flush();
      expect(api.click).toHaveBeenCalled();
      expect(pointer.resume).toHaveBeenCalledTimes(1);

      answer.resolve();
      expect(await clicking).toBeNull();
      expect(pointer.resume).toHaveBeenCalledTimes(1);
    });

    it('gives the click up when the movement before it does not end', async () => {
      pointer.settle.mockResolvedValueOnce(false);

      expect(await input.click('LEFT')).toBe(abandoned);
      expect(api.click).not.toHaveBeenCalled();
      expect(pointer.resume).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['cancels the click when the same person changed PC', 'person-a', CANCELLED],
      ['blocks the click when another person signed in', 'person-b', blocked],
    ])('%s during the movement', async (_, after, expected) => {
      const settled = deferred<boolean>();
      pointer.settle.mockReturnValueOnce(settled.promise);

      const clicking = input.click('LEFT');
      scope = 'pc-b';
      person = after;
      settled.resolve(true);

      expect(await clicking).toBe(expected);
      expect(api.click).not.toHaveBeenCalled();
      expect(pointer.resume).toHaveBeenCalledTimes(1);
    });

    it('sends the options to an agent with pc.click.v2', async () => {
      await input.click('LEFT', 'DOWN', options);

      expect(api.click.mock.calls).toEqual([['LEFT', 'DOWN', options]]);
    });

    it('leaves the options out for an agent without pc.click.v2', async () => {
      clickV2 = false;

      await input.click('LEFT', 'DOWN', options);

      expect(api.click.mock.calls).toEqual([['LEFT', 'DOWN']]);
    });

    it('reports an unanswered click as a timeout', async () => {
      api.click.mockReturnValueOnce(deferred().promise);

      const clicking = input.click('LEFT');
      await vi.advanceTimersByTimeAsync(INPUT_TIMEOUT_MS);

      expect((await clicking)?.kind).toBe('timeout');
    });
  });

  describe('settleClicks', () => {
    const settle = () => {
      const settled = vi.fn();
      void input.settleClicks().then(settled);
      return settled;
    };

    it('does not wait when no click is unanswered', async () => {
      await expect(input.settleClicks()).resolves.toBe(true);
    });

    it('waits for the unanswered clicks, even the ones that fail', async () => {
      const answer = deferred();
      api.click.mockReturnValueOnce(answer.promise);
      void input.click('LEFT');

      const settled = settle();
      await flush();
      expect(settled).not.toHaveBeenCalled();
      answer.reject(offline());
      await flush();

      expect(settled).toHaveBeenCalledWith(true);
    });

    it('gives up on a click that takes longer than the movement limit', async () => {
      api.click.mockReturnValueOnce(deferred().promise);
      void input.click('LEFT');

      const settled = settle();
      await vi.advanceTimersByTimeAsync(MOVE_SETTLE_MS - 1);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(settled).toHaveBeenCalledWith(false);
    });

    it('forgets a stuck click at the input deadline', async () => {
      pointer.settle.mockReturnValueOnce(deferred<boolean>().promise);
      void input.click('LEFT');

      await vi.advanceTimersByTimeAsync(INPUT_TIMEOUT_MS);

      await expect(input.settleClicks()).resolves.toBe(true);
    });
  });
});
