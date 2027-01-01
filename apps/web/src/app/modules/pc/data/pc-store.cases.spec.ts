import { HttpErrorResponse } from '@angular/common/http';
import { status } from '../pc-test-kit';
import { DOWN_TIMEOUT_MS, UP_DRAIN_MS } from './pc-store';
import { setup } from './pc-store-test-kit';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('PcStore holding the button', () => {
  const failing = (status: number) => new HttpErrorResponse({ status });

  /** Um pedido que só termina quando o teste manda. */
  function hanging(mock: { mockImplementationOnce: (fn: () => Promise<void>) => unknown }) {
    let finish: () => void = () => undefined;
    mock.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    return () => finish();
  }

  afterEach(() => vi.restoreAllMocks());

  it('a failed DOWN is followed by an UP right away, and the button is not shown as held', async () => {
    const { store, api } = setup();
    api.click.mockRejectedValueOnce(failing(504));
    expect((await store.toggleDrag())?.kind).toBe('timeout');
    expect(api.click.mock.calls).toEqual([
      ['LEFT', 'DOWN'],
      ['LEFT', 'UP'],
    ]);
    expect(store.dragging()).toBe(false);
  });

  it('a DOWN that never answers is given up after the timeout and released', async () => {
    vi.useFakeTimers();
    try {
      const { store, api } = setup();
      hanging(api.click);
      const asking = store.toggleDrag();
      await vi.advanceTimersByTimeAsync(DOWN_TIMEOUT_MS);
      expect((await asking)?.kind).toBe('timeout');
      expect(api.click.mock.calls).toEqual([
        ['LEFT', 'DOWN'],
        ['LEFT', 'UP'],
      ]);
      expect(store.dragging()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a second tap on Drag while the DOWN is on its way does not send another DOWN', async () => {
    const { store, api } = setup();
    const finish = hanging(api.click);
    const first = store.toggleDrag();
    const second = store.toggleDrag();
    const third = store.toggleDrag();
    await flush();
    expect(api.click.mock.calls).toEqual([['LEFT', 'DOWN']]);
    finish();
    await Promise.all([first, second, third]);
    expect(store.dragging()).toBe(true);
    expect(api.click).toHaveBeenCalledTimes(1);
  });

  it('a tap while the UP is on its way is ignored too, and the next one starts again', async () => {
    const { store, api } = setup();
    await store.toggleDrag();
    api.click.mockClear();
    const finish = hanging(api.click);
    const releasing = store.toggleDrag();
    await flush();
    await store.toggleDrag();
    expect(api.click.mock.calls).toEqual([['LEFT', 'UP']]);
    finish();
    await releasing;
    expect(store.dragging()).toBe(false);
    await store.toggleDrag();
    expect(api.click.mock.calls.at(-1)).toEqual(['LEFT', 'DOWN']);
  });

  it('a release asked while the DOWN is still leaving goes out as soon as the DOWN answers', async () => {
    const { store, api } = setup();
    const finish = hanging(api.click);
    const starting = store.startDrag();
    await flush();
    expect(await store.release()).toBeNull();
    expect(api.click.mock.calls).toEqual([['LEFT', 'DOWN']]);
    finish();
    await starting;
    expect(api.click.mock.calls).toEqual([
      ['LEFT', 'DOWN'],
      ['LEFT', 'UP'],
    ]);
    expect(store.dragging()).toBe(false);
  });

  it('a release asked while the movement was still going out means the DOWN is not sent at all', async () => {
    const { store, api } = setup();
    const finishMove = hanging(api.pointer);
    store.movePointer(10, 0, 16);
    const starting = store.startDrag();
    await flush();
    await store.release();
    finishMove();
    expect(await starting).toBeNull();
    expect(store.dragging()).toBe(false);
    expect(api.click).not.toHaveBeenCalled();
  });

  it('the normal release waits for the movement in flight, so the drop happens where the finger ended', async () => {
    const { store, api } = setup();
    await store.toggleDrag();
    api.click.mockClear();
    const order: string[] = [];
    let finishMove: () => void = () => undefined;
    api.pointer.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishMove = () => {
            order.push('move done');
            resolve();
          };
        }),
    );
    api.click.mockImplementationOnce(() => {
      order.push('UP');
      return Promise.resolve();
    });
    store.movePointer(30, 0, 16);
    const releasing = store.release();
    await flush();
    expect(order).toEqual([]);
    finishMove();
    await releasing;
    expect(order).toEqual(['move done', 'UP']);
  });

  it('a movement request that never answers cannot keep the button pressed: the UP leaves after a limit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      const { store, api } = setup();
      await store.toggleDrag();
      api.click.mockClear();
      api.pointer.mockImplementation((() => new Promise<void>(() => undefined)) as never);
      store.movePointer(30, 0, 16);
      const releasing = store.release();
      await vi.advanceTimersByTimeAsync(UP_DRAIN_MS - 1);
      expect(api.click).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2);
      await releasing;
      expect(api.click.mock.calls).toEqual([['LEFT', 'UP']]);
      expect(store.dragging()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('release does nothing when no button is held', async () => {
    const { store, api } = setup();
    expect(await store.release()).toBeNull();
    expect(api.click).not.toHaveBeenCalled();
  });

  it('release works even when the PC is shown as disconnected (an extra UP is harmless)', async () => {
    const { store, api, current } = setup();
    await store.toggleDrag();
    current.set(status({ online: false }));
    api.click.mockClear();
    await store.release();
    expect(api.click.mock.calls).toEqual([['LEFT', 'UP']]);
    expect(store.dragging()).toBe(false);
  });

  it('a release that fails keeps the button shown as held, so the person can try again', async () => {
    const { store, api } = setup();
    await store.toggleDrag();
    api.click.mockRejectedValueOnce(failing(503));
    expect((await store.release())?.kind).toBe('offline');
    expect(store.dragging()).toBe(true);
    await store.release();
    expect(store.dragging()).toBe(false);
  });

  it('pagehide releases the button with a keepalive request', async () => {
    const { store, api } = setup();
    const stop = store.watch();
    await store.toggleDrag();
    api.click.mockClear();
    window.dispatchEvent(new Event('pagehide'));
    await flush();
    expect(api.click.mock.calls).toEqual([['LEFT', 'UP', { keepalive: true }]]);
    expect(store.dragging()).toBe(false);
    stop();
  });

  it('going to the background (the page turns hidden) releases it too', async () => {
    const { store, api } = setup();
    const stop = store.watch();
    await store.toggleDrag();
    api.click.mockClear();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(api.click.mock.calls).toEqual([['LEFT', 'UP', { keepalive: true }]]);
    expect(store.dragging()).toBe(false);
    stop();
  });

  it('hiding the page with nothing held sends nothing', async () => {
    const { store, api } = setup();
    const stop = store.watch();
    window.dispatchEvent(new Event('pagehide'));
    await flush();
    expect(api.click).not.toHaveBeenCalled();
    stop();
  });

  it('hiding the page while the DOWN is on its way sends no UP out of the queue: the keepalive UP follows right after the DOWN settled', async () => {
    const { store, api } = setup();
    const stop = store.watch();
    const log: string[] = [];
    let finish: () => void = () => undefined;
    api.click.mockImplementation(((_button?: string, action?: string, options?: unknown) => {
      if (action === 'DOWN') {
        log.push('DOWN sent');
        return new Promise<void>((resolve) => {
          finish = () => {
            log.push('DOWN settled');
            resolve();
          };
        });
      }
      log.push(options ? 'UP sent (keepalive)' : 'UP sent');
      return Promise.resolve();
    }) as never);
    const starting = store.startDrag();
    await flush();
    window.dispatchEvent(new Event('pagehide'));
    await flush();
    expect(log).toEqual(['DOWN sent']);
    finish();
    await starting;
    await flush();
    expect(log).toEqual(['DOWN sent', 'DOWN settled', 'UP sent (keepalive)']);
    expect(store.dragging()).toBe(false);
    stop();
  });

  it('if the release on hide does not get through, the button stays shown as held', async () => {
    const { store, api } = setup();
    const stop = store.watch();
    await store.toggleDrag();
    api.click.mockRejectedValueOnce(failing(503));
    window.dispatchEvent(new Event('pagehide'));
    await flush();
    expect(store.dragging()).toBe(true);
    stop();
  });

  it('closing the watch (leaving the module) releases the button', async () => {
    const { store, api } = setup();
    const stop = store.watch();
    await store.toggleDrag();
    api.click.mockClear();
    stop();
    await flush();
    expect(api.click.mock.calls).toEqual([['LEFT', 'UP']]);
    expect(store.dragging()).toBe(false);
  });

  it('stops listening once the watch is closed', async () => {
    const { store, api } = setup();
    store.watch()();
    await store.toggleDrag();
    api.click.mockClear();
    window.dispatchEvent(new Event('pagehide'));
    await flush();
    expect(api.click).not.toHaveBeenCalled();
  });
});
