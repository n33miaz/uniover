import { TestBed } from '@angular/core/testing';
import { SlowCommandWatch } from '../../../core/connectivity/slow-command';
import { TvApi } from './tv-api';
import { TvStoreShortcutsOrder, type TvStoreShortcutsOrderHost } from './tv-store-shortcuts-order';
import type { TvShortcut } from './tv-types';

function listOf(...order: string[]): TvShortcut[] {
  return order.map(
    (id, index) =>
      ({
        id,
        position: index + 1,
        package: `app.${id}`,
        customLabel: null,
        tvLabel: id.toUpperCase(),
        enabled: true,
        installed: true,
        iconDataUri: null,
      }) as TvShortcut,
  );
}

function setup() {
  const answers: { resolve: (list: TvShortcut[]) => void; reject: (error: unknown) => void }[] = [];
  const api = {
    reorderShortcuts: vi.fn(
      (ids: readonly string[]) =>
        new Promise<TvShortcut[]>((resolve, reject) => {
          void ids;
          answers.push({ resolve, reject });
        }),
    ),
  };
  const slowDone = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      { provide: TvApi, useValue: api },
      { provide: SlowCommandWatch, useValue: { begin: () => slowDone } },
    ],
  });
  const flags = { epoch: 0 };
  const host = {
    begin: () => flags.epoch,
    live: (epoch: number) => epoch === flags.epoch,
    apply: vi.fn(),
    resync: vi.fn(),
    reorderFailed: vi.fn(),
  } satisfies TvStoreShortcutsOrderHost;
  const order = TestBed.runInInjectionContext(() => new TvStoreShortcutsOrder(host));
  const send = (from: TvShortcut[], ...ids: string[]) => order.send(from, listOf(...ids), ids);
  return { order, send, host, flags, api, answers, slowDone };
}

describe('TvStoreShortcutsOrder', () => {
  const start = listOf('a', 'b', 'c');

  it('holds a list from the server only while an order is being sent', async () => {
    const { order, send, host, answers } = setup();
    expect(order.hold(start)).toBe(false);

    const run = send(start, 'b', 'a', 'c');
    expect(order.hold(listOf('b', 'a', 'c'))).toBe(true);
    answers[0].resolve(listOf('b', 'a', 'c'));

    await expect(run).resolves.toBe(true);
    expect(order.hold(start)).toBe(false);
    expect(host.resync).not.toHaveBeenCalled();
  });

  it('applies the wanted order at once, then the confirmed one, and reads again if a held list differs', async () => {
    const { order, send, host, answers, slowDone } = setup();
    const confirmed = listOf('b', 'a', 'c');

    const run = send(start, 'b', 'a', 'c');
    expect(host.apply.mock.calls).toEqual([[listOf('b', 'a', 'c')]]);
    order.hold(start);
    answers[0].resolve(confirmed);
    await run;

    expect(host.apply).toHaveBeenCalledTimes(2);
    expect(host.apply.mock.lastCall?.[0]).toBe(confirmed);
    expect(host.resync).toHaveBeenCalledOnce();
    expect(slowDone).toHaveBeenCalledOnce();
  });

  it('goes back to the list before the first order when the send is refused', async () => {
    const { send, host, api, answers } = setup();
    const error = new Error('refused');

    const run = send(start, 'b', 'a', 'c');
    const joined = send(listOf('b', 'a', 'c'), 'c', 'b', 'a');
    answers[0].reject(error);

    await expect(Promise.all([run, joined])).resolves.toEqual([false, false]);
    expect(api.reorderShortcuts).toHaveBeenCalledOnce();
    expect(host.apply.mock.lastCall?.[0]).toBe(start);
    expect(host.reorderFailed).toHaveBeenCalledExactlyOnceWith(error, ['b', 'a', 'c']);
    expect(host.resync).toHaveBeenCalledOnce();
  });

  it('keeps the order of the new TV when the answer of the previous one arrives', async () => {
    const { order, send, host, flags, answers } = setup();
    const old = send(start, 'b', 'a', 'c');
    flags.epoch++;
    order.forget();
    expect(order.hold(start)).toBe(false);

    const current = send(start, 'c', 'b', 'a');
    host.apply.mockClear();
    answers[0].resolve(listOf('b', 'a', 'c'));
    await expect(old).resolves.toBe(false);
    expect(host.apply).not.toHaveBeenCalled();
    expect(order.hold(listOf('c', 'b', 'a'))).toBe(true);

    answers[1].resolve(listOf('c', 'b', 'a'));
    await expect(current).resolves.toBe(true);
    expect(host.apply).toHaveBeenCalledOnce();
  });
});
