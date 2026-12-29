import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { status } from '../pc-test-kit';
import { HOLD_HEARTBEAT_MS, INPUT_TIMEOUT_MS, UP_DRAIN_MS, UP_RETRY_BACKOFF_MS } from './pc-store';
import { setup, signIn } from './pc-store-test-kit';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('PcStore held modifiers', () => {
  const pageHide = () =>
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false }));

  it('holds with a DOWN through the API and lets go through its own release path, never the input queue', async () => {
    const { store, api } = setup();
    expect(await store.holdKey('ALT')).toBeNull();
    expect(store.heldKeys()).toEqual(['ALT']);
    expect(api.key).toHaveBeenCalledExactlyOnceWith('ALT', [], { action: 'DOWN' });

    expect(await store.releaseKey('ALT')).toBeNull();
    expect(store.heldKeys()).toEqual([]);
    expect(api.keyRelease).toHaveBeenCalledExactlyOnceWith('ALT');
    expect(api.key).toHaveBeenCalledTimes(1);
  });

  it('sendKey with DOWN and UP goes to the same paths', async () => {
    const { store, api } = setup();
    await store.sendKey('ALT', [], { action: 'DOWN' });
    expect(store.heldKeys()).toEqual(['ALT']);
    await store.sendKey('ALT', [], { action: 'UP' });
    expect(store.heldKeys()).toEqual([]);
    expect(api.keyRelease).toHaveBeenCalledWith('ALT');
    expect(api.key).toHaveBeenCalledTimes(1);
  });

  it('an explicit release always goes out, even when the key is not marked as held', async () => {
    const { store, api } = setup();
    expect(await store.releaseKey('ALT')).toBeNull();
    expect(api.keyRelease).toHaveBeenCalledExactlyOnceWith('ALT');
  });

  it('a release that overtook its own DOWN is sent again once the DOWN settles', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { store, api } = setup();
      let finishDown: () => void = () => undefined;
      api.key.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishDown = resolve;
          }),
      );
      const holding = store.holdKey('ALT');
      await vi.advanceTimersByTimeAsync(0);
      const releasing = store.releaseKey('ALT');
      await vi.advanceTimersByTimeAsync(UP_DRAIN_MS);
      await releasing;
      // O `UP` saiu enquanto o `DOWN` seguia no ar (ele pode demorar até `INPUT_TIMEOUT_MS`).
      expect(api.keyRelease).toHaveBeenCalledTimes(1);
      expect(store.heldKeys()).toEqual([]);

      finishDown();
      await vi.advanceTimersByTimeAsync(0);
      await holding;
      expect(api.keyRelease).toHaveBeenCalledTimes(2);
      expect(api.keyRelease).toHaveBeenLastCalledWith('ALT');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a DOWN that times out may still arrive: the release is sent again when it finally settles', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { store, api } = setup();
      let finishDown: () => void = () => undefined;
      api.key.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishDown = resolve;
          }),
      );
      const holding = store.holdKey('ALT');
      await vi.advanceTimersByTimeAsync(INPUT_TIMEOUT_MS);
      expect((await holding)?.kind).toBe('timeout');
      await vi.advanceTimersByTimeAsync(0);
      const before = api.keyRelease.mock.calls.length;
      expect(before).toBeGreaterThanOrEqual(1);

      finishDown();
      await vi.advanceTimersByTimeAsync(0);
      expect(api.keyRelease.mock.calls.length).toBe(before + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a DOWN that settles while the key is still held asks for nothing more', async () => {
    const { store, api } = setup();
    await store.holdKey('ALT');
    await flush();
    expect(api.keyRelease).not.toHaveBeenCalled();
  });

  it('a failure of the input queue never cancels the release of a held modifier', async () => {
    const { store, api } = setup();
    await store.holdKey('ALT');
    api.key.mockRejectedValueOnce(new HttpErrorResponse({ status: 502 }));
    expect((await store.sendKey('TAB'))?.kind).toBe('failed');
    // A fila cancelou o que vinha atrás dela, mas o soltar tem caminho próprio.
    expect(await store.releaseKey('ALT')).toBeNull();
    expect(api.keyRelease).toHaveBeenCalledWith('ALT');
    expect(store.heldKeys()).toEqual([]);
  });

  it('waits only briefly for what is already in flight, and then sends the release anyway', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { store, api } = setup();
      await store.holdKey('ALT');
      api.key.mockImplementationOnce(() => new Promise<void>(() => undefined)); // um toque que nunca responde
      void store.sendKey('TAB');
      await vi.advanceTimersByTimeAsync(0);
      const releasing = store.releaseKey('ALT');
      await vi.advanceTimersByTimeAsync(UP_DRAIN_MS - 1);
      expect(api.keyRelease).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(await releasing).toBeNull();
      expect(api.keyRelease).toHaveBeenCalledWith('ALT');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a hold whose request never went out (the queue was cancelled) is not left marked as held', async () => {
    const { store, api } = setup();
    let fail: (error: unknown) => void = () => undefined;
    api.key.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    );
    const first = store.sendKey('A');
    const hold = store.holdKey('ALT');
    expect(store.heldKeys()).toEqual(['ALT']);
    await flush(); // o primeiro toque já saiu e está no ar
    fail(new HttpErrorResponse({ status: 502 }));
    await first;
    expect((await hold)?.kind).toBe('cancelled');
    expect(store.heldKeys()).toEqual([]);
    expect(api.key).toHaveBeenCalledTimes(1);
  });

  it('a DOWN whose answer was lost may have arrived: it is let go at once', async () => {
    const { store, api } = setup();
    api.key.mockRejectedValueOnce(new HttpErrorResponse({ status: 504 }));
    expect((await store.holdKey('ALT'))?.kind).toBe('timeout');
    await flush();
    await flush();
    expect(api.keyRelease).toHaveBeenCalledWith('ALT');
    expect(store.heldKeys()).toEqual([]);
  });

  it('a plain release that fails keeps the modifier marked as held, so it can be tried again', async () => {
    const { store, api } = setup();
    await store.holdKey('ALT');
    api.keyRelease.mockRejectedValueOnce(new HttpErrorResponse({ status: 503 }));
    expect((await store.releaseKey('ALT'))?.kind).toBe('offline');
    expect(store.heldKeys()).toEqual(['ALT']);
  });

  describe('a hold still waiting in the queue when the screen goes away', () => {
    /** Um toque lento na frente: o `DOWN` do Alt espera atrás dele. */
    function queuedBehindSlowKey() {
      const ctx = setup();
      let finish: () => void = () => undefined;
      ctx.api.key.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );
      void ctx.store.sendKey('TAB');
      return { ...ctx, finishSlow: () => finish() };
    }

    it('leaving the module: the queued DOWN never goes out, and the Alt is let go', async () => {
      const { store, api, finishSlow } = queuedBehindSlowKey();
      const stop = store.watch();
      await flush();
      const holding = store.holdKey('ALT');
      expect(store.heldKeys()).toEqual(['ALT']);
      stop();
      finishSlow();
      expect((await holding)?.kind).toBe('cancelled');
      await flush();
      expect((api.key.mock.calls as unknown[][]).map(([key]) => key)).toEqual(['TAB']);
      expect(api.keyRelease).toHaveBeenCalledWith('ALT');
      expect(store.heldKeys()).toEqual([]);
    });

    it('hiding the page: the queued DOWN never goes out either', async () => {
      const { store, api, finishSlow } = queuedBehindSlowKey();
      const stop = store.watch();
      await flush();
      const holding = store.holdKey('ALT');
      window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false }));
      finishSlow();
      expect((await holding)?.kind).toBe('cancelled');
      await flush();
      expect((api.key.mock.calls as unknown[][]).map(([key]) => key)).toEqual(['TAB']);
      expect(api.keyRelease).toHaveBeenCalledWith('ALT', { keepalive: true });
      stop();
    });

    it('a hold asked after the screen is gone is refused and sends nothing', async () => {
      const { store, api } = setup();
      const stop = store.watch();
      stop();
      expect((await store.holdKey('ALT'))?.kind).toBe('cancelled');
      expect(api.key).not.toHaveBeenCalled();
      expect(store.heldKeys()).toEqual([]);
    });

    it('a hold let go while it waited (the release did not wait for a stuck queue) does not go out later', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const { store, api, finishSlow } = queuedBehindSlowKey();
        await vi.advanceTimersByTimeAsync(0); // o toque lento já saiu e está no ar
        const holding = store.holdKey('ALT');
        const releasing = store.releaseKey('ALT');
        await vi.advanceTimersByTimeAsync(UP_DRAIN_MS);
        await releasing;
        expect(api.keyRelease).toHaveBeenCalledTimes(1);
        finishSlow();
        await vi.advanceTimersByTimeAsync(0);
        expect((await holding)?.kind).toBe('cancelled');
        expect((api.key.mock.calls as unknown[][]).map(([key]) => key)).toEqual(['TAB']);
        expect(store.heldKeys()).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('leaving the module lets go of what is held, retrying while it fails', async () => {
    const { store, api } = setup();
    const stop = store.watch();
    await store.holdKey('ALT');
    api.keyRelease.mockRejectedValueOnce(new HttpErrorResponse({ status: 502 }));
    stop();
    await new Promise((resolve) => setTimeout(resolve, (UP_RETRY_BACKOFF_MS[0] ?? 0) + 100));
    expect(api.keyRelease).toHaveBeenCalledTimes(2);
    expect(store.heldKeys()).toEqual([]);
  });

  it('hiding the page lets go at once with keepalive, without waiting for any queue', async () => {
    const { store, api } = setup();
    const stop = store.watch();
    await store.holdKey('ALT');
    api.key.mockImplementationOnce(() => new Promise<void>(() => undefined)); // fila presa
    void store.sendKey('TAB');
    pageHide();
    expect(api.keyRelease).toHaveBeenCalledExactlyOnceWith('ALT', { keepalive: true });
    await flush();
    expect(store.heldKeys()).toEqual([]);
    stop();
  });

  it('a hide whose release failed keeps it marked, so the screen can try again', async () => {
    const { store, api } = setup();
    const stop = store.watch();
    await store.holdKey('SHIFT');
    api.keyRelease.mockRejectedValueOnce(new HttpErrorResponse({ status: 503 }));
    pageHide();
    await flush();
    expect(store.heldKeys()).toEqual(['SHIFT']);
    stop();
  });

  it('switching accounts forgets what was held and sends nothing to the new account', async () => {
    const { store, api } = setup();
    signIn('a');
    await store.holdKey('ALT');
    signIn('b');
    TestBed.tick();
    expect(store.heldKeys()).toEqual([]);
    expect(await store.releaseKey('ALT')).toBeNull();
    expect(api.keyRelease).not.toHaveBeenCalled();
  });

  it('a PC that went away forgets what was held (the agent let go when it lost the connection)', async () => {
    const { store, api, current } = setup();
    await store.holdKey('ALT');
    current.set(status({ online: false }));
    TestBed.tick();
    expect(store.heldKeys()).toEqual([]);
    expect(api.keyRelease).not.toHaveBeenCalled();
  });

  it('several modifiers are held and let go independently', async () => {
    const { store, api } = setup();
    await store.holdKey('CTRL');
    await store.holdKey('SHIFT');
    await store.holdKey('CTRL'); // já segurado: nada vai
    expect(store.heldKeys()).toEqual(['CTRL', 'SHIFT']);
    expect(api.key).toHaveBeenCalledTimes(2);
    await store.releaseHeldKeys();
    expect(store.heldKeys()).toEqual([]);
    expect(api.keyRelease.mock.calls.map(([key]) => key).sort()).toEqual(['CTRL', 'SHIFT']);
  });
});

describe('PcStore sign of life while a modifier is held', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }));
  afterEach(() => vi.useRealTimers());

  const beats = (api: ReturnType<typeof setup>['api']) =>
    (api.pointer.mock.calls as unknown[][]).filter(([dx, dy]) => dx === 0 && dy === 0).length;

  it('reuses the 10 s zero movement while a modifier is held, and stops when it is let go', async () => {
    const { store, api } = setup();
    await store.holdKey('ALT');
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS);
    expect(beats(api)).toBe(1);
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS);
    expect(beats(api)).toBe(2);
    await store.releaseKey('ALT');
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS * 3);
    expect(beats(api)).toBe(2);
  });

  it('keeps beating while either the mouse button or a modifier is held', async () => {
    const { store, api } = setup();
    await store.toggleDrag();
    await store.holdKey('ALT');
    await store.toggleDrag(); // solta o mouse: o Alt ainda precisa do sinal de vida
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS);
    expect(beats(api)).toBe(1);
  });
});
