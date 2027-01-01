import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { PcPrefs } from './pc-prefs';
import { CANCELLED } from './pc-failure';
import {
  HOLD_HEARTBEAT_MS,
  INPUT_TIMEOUT_MS,
  MOVE_SETTLE_MS,
  UP_RETRY_BACKOFF_MS,
} from './pc-store';
import { setup, signIn } from './pc-store-test-kit';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('PcStore pointer preferences', () => {
  it('moves the pointer one for one by default, at any speed', async () => {
    const { store, api } = setup();
    store.beginGesture();
    store.movePointer(40, 0, 4);
    await flush();
    expect(api.pointer).toHaveBeenCalledWith(40, 0, 0, 0, expect.any(Number));
  });

  it('uses the gain the person chose', async () => {
    const { store, api } = setup();
    TestBed.inject(PcPrefs).set({ sensitivity: 6 });
    store.beginGesture();
    store.movePointer(10, 0, 16);
    await flush();
    expect(api.pointer).toHaveBeenCalledWith(16, 0, 0, 0, expect.any(Number));
  });

  it('scrolls the Windows way by default and the other way when inverted', async () => {
    const { store, api } = setup();
    store.beginGesture();
    store.scrollPointer(0, 20, 400);
    await flush();
    const natural = (api.pointer.mock.calls[0] as unknown as number[])[3];
    expect(natural).toBeLessThan(0);

    TestBed.inject(PcPrefs).set({ invertScroll: true });
    await new Promise((resolve) => setTimeout(resolve, 40));
    store.beginGesture();
    store.scrollPointer(0, 20, 400);
    await flush();
    const inverted = (api.pointer.mock.calls[1] as unknown as number[])[3];
    expect(inverted).toBe(-natural);
  });

  it('the scroll sensitivity scales how far the same swipe scrolls', async () => {
    const { store, api } = setup();
    const prefs = TestBed.inject(PcPrefs);
    const scrolled = async (index: number) => {
      store.beginGesture();
      store.scrollPointer(0, 40, 400);
      await flush();
      await new Promise((resolve) => setTimeout(resolve, 40));
      return Math.abs((api.pointer.mock.calls[index] as unknown as number[])[3]);
    };
    prefs.set({ scrollSensitivity: 2 });
    const low = await scrolled(0);
    prefs.set({ scrollSensitivity: 4 });
    const normal = await scrolled(1);
    prefs.set({ scrollSensitivity: 6 });
    const high = await scrolled(2);
    expect(low).toBeLessThan(normal);
    expect(normal).toBeLessThan(high);
  });

  it('a faster swipe scrolls farther than the same swipe done slowly', async () => {
    const { store, api } = setup();
    store.beginGesture();
    store.scrollPointer(0, 40, 400);
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 40));
    store.beginGesture();
    store.scrollPointer(0, 40, 20);
    await flush();
    const slow = (api.pointer.mock.calls[0] as unknown as number[])[3];
    const fast = (api.pointer.mock.calls[1] as unknown as number[])[3];
    expect(Math.abs(fast)).toBeGreaterThan(Math.abs(slow));
  });
});

describe('PcStore press after a click', () => {
  afterEach(() => vi.restoreAllMocks());

  it('the press of the button waits for the click that was already on its way (a double-tap drag never lets the click land after the DOWN)', async () => {
    const { store, api } = setup();
    let answerClick: () => void = () => undefined;
    api.click.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          answerClick = resolve;
        }),
    );
    void store.click('LEFT');
    await flush();
    expect(api.click).toHaveBeenCalledTimes(1);
    const started = store.startDrag();
    await flush();
    // O DOWN ainda espera: o clique não respondeu.
    expect(api.click).toHaveBeenCalledTimes(1);
    answerClick();
    await started;
    expect(api.click.mock.calls.map((call) => (call as unknown[])[1])).toEqual([undefined, 'DOWN']);
    await store.release();
  });

  it('a click that never answers gives the press up with a notice, and nothing is pressed behind it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { store, api } = setup();
      api.click.mockImplementationOnce(() => new Promise<void>(() => undefined));
      void store.click('LEFT');
      await vi.advanceTimersByTimeAsync(0);
      const started = store.startDrag();
      await vi.advanceTimersByTimeAsync(MOVE_SETTLE_MS + 10);
      const failure = await started;
      expect(failure?.kind).toBe('timeout');
      expect(failure?.message).toContain('clique');
      expect(store.notice()?.message).toContain('clique');
      // Nenhum DOWN: o botão não é apertado por trás de um clique que ninguém sabe se saiu.
      expect(api.click.mock.calls.map((call) => (call as unknown[])[1])).toEqual([undefined]);
      expect(store.dragging()).toBe(false);
      // E a tela não fica travada: o próximo aperto, sem clique pendente, sai.
      expect(store.buttonBusy).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a click that never answers times out by itself, and then the press is no longer held back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { store, api } = setup();
      api.click.mockImplementationOnce(() => new Promise<void>(() => undefined));
      const clicking = store.click('LEFT');
      await vi.advanceTimersByTimeAsync(INPUT_TIMEOUT_MS + 10);
      const failure = await clicking;
      expect(failure?.kind).toBe('timeout');
      // Um aperto agora sai: o clique preso já não barra nenhum.
      const started = store.startDrag();
      await vi.advanceTimersByTimeAsync(10);
      expect(await started).toBeNull();
      expect(api.click.mock.calls.map((call) => (call as unknown[])[1])).toEqual([
        undefined,
        'DOWN',
      ]);
      await store.release();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a hung click gives up one press (after the settle time) but not every press for ever', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { store, api } = setup();
      api.click.mockImplementationOnce(() => new Promise<void>(() => undefined));
      void store.click('LEFT');
      await vi.advanceTimersByTimeAsync(0);
      const first = store.startDrag();
      await vi.advanceTimersByTimeAsync(MOVE_SETTLE_MS + 10);
      expect((await first)?.kind).toBe('timeout');
      await vi.advanceTimersByTimeAsync(INPUT_TIMEOUT_MS);
      const second = store.startDrag();
      await vi.advanceTimersByTimeAsync(10);
      expect(await second).toBeNull();
      await store.release();
    } finally {
      vi.useRealTimers();
    }
  });

  it('with no click in flight the press goes out at once', async () => {
    const { store, api } = setup();
    await store.startDrag();
    expect(api.click.mock.calls.map((call) => (call as unknown[])[1])).toEqual(['DOWN']);
    await store.release();
  });
});

describe('PcStore sign of life while the button is held', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }));
  afterEach(() => vi.useRealTimers());

  const beats = (api: ReturnType<typeof setup>['api']) =>
    (api.pointer.mock.calls as unknown[][]).filter(([dx, dy]) => dx === 0 && dy === 0).length;

  it('sends a zero movement every 10 s while the button is held, and nothing before it is', async () => {
    const { store, api } = setup();
    vi.advanceTimersByTime(HOLD_HEARTBEAT_MS * 2);
    expect(api.pointer).not.toHaveBeenCalled();
    await store.toggleDrag();
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS - 1);
    expect(beats(api)).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(api.pointer).toHaveBeenCalledWith(0, 0);
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS * 2);
    expect(beats(api)).toBe(3);
  });

  it('the beat carries no scroll and moves nothing', async () => {
    const { store, api } = setup();
    await store.toggleDrag();
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS);
    expect(api.pointer.mock.calls).toEqual([[0, 0]]);
  });

  it('stops when the button is released', async () => {
    const { store, api } = setup();
    await store.toggleDrag();
    await store.toggleDrag();
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS * 3);
    expect(api.pointer).not.toHaveBeenCalled();
  });

  it('stops when the page is hidden, and comes back if the button is still held when it shows again', async () => {
    const { store, api } = setup();
    const stop = store.watch();
    await store.toggleDrag();
    api.click.mockRejectedValueOnce(new HttpErrorResponse({ status: 503 }));
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS * 2);
    expect(beats(api)).toBe(0);
    expect(store.dragging()).toBe(true);

    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS);
    expect(beats(api)).toBe(1);
    stop();
  });

  it('stops when the module is left', async () => {
    const { store, api } = setup();
    const stop = store.watch();
    await store.toggleDrag();
    api.click.mockRejectedValueOnce(new HttpErrorResponse({ status: 503 }));
    stop();
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS * 3);
    expect(beats(api)).toBe(0);
  });

  it('stops when the account changes', async () => {
    const { store, api } = setup();
    signIn('conta-a');
    TestBed.tick();
    await store.toggleDrag();
    signIn('conta-b');
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS * 3);
    expect(beats(api)).toBe(0);
  });

  it('stays quiet when a beat fails and tries again at the next one', async () => {
    const { store, api } = setup();
    await store.toggleDrag();
    api.pointer.mockRejectedValueOnce(new HttpErrorResponse({ status: 503 }));
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS);
    expect(store.notice()).toBeNull();
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS);
    expect(beats(api)).toBe(2);
  });

  it('does not add a beat while real pointer traffic is on its way', async () => {
    const { store, api } = setup();
    await store.toggleDrag();
    api.pointer.mockImplementationOnce(() => new Promise<void>(() => undefined));
    store.movePointer(10, 0, 16);
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS);
    expect(api.pointer).toHaveBeenCalledTimes(1);
  });
});

describe('PcStore heartbeat when coming back to the screen', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('a button still held when the screen opens again gets its sign of life back', async () => {
    const { store, api } = setup();
    const stop = store.watch();
    await store.toggleDrag();
    api.click.mockRejectedValue(new HttpErrorResponse({ status: 503 }));
    stop();
    await vi.advanceTimersByTimeAsync(UP_RETRY_BACKOFF_MS.reduce((sum, ms) => sum + ms, 0));
    expect(store.dragging()).toBe(true);
    api.pointer.mockClear();

    store.watch();
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS);
    expect(api.pointer).toHaveBeenCalledWith(0, 0);
  });
});

describe('PcStore giving up quietly', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it('an UP that gives up because the account changed leaves the retry loop at once, with a neutral value and no wait', async () => {
    const { store, api } = setup();
    signIn('conta-a');
    TestBed.tick();
    await store.toggleDrag();
    api.click.mockClear();

    // O primeiro UP está na fila atrás de algo em voo; a conta muda antes de a vez dele chegar.
    let finishHead: () => void = () => undefined;
    void (
      store as unknown as { drag: { queueButton(task: () => Promise<void>): Promise<void> } }
    ).drag.queueButton(
      () =>
        new Promise<void>((resolve) => {
          finishHead = resolve;
        }),
    );
    const releasing = store.release({ persistent: true });
    await vi.advanceTimersByTimeAsync(0);
    signIn('conta-b');
    TestBed.tick();
    finishHead();
    // Nenhuma espera de retry: a promessa resolve sem avançar o relógio.
    const result = await releasing;
    expect(result?.kind).toBe('cancelled');
    expect(result?.message).toBe('');
    expect(api.click).not.toHaveBeenCalled();
    expect(store.notice()).toBeNull();
  });

  it('a command that gives up reports the neutral value, never a misleading message', async () => {
    const { store, api } = setup();
    signIn('conta-a');
    TestBed.tick();
    let finishHead: () => void = () => undefined;
    void (
      store as unknown as { drag: { queueButton(task: () => Promise<void>): Promise<void> } }
    ).drag.queueButton(
      () =>
        new Promise<void>((resolve) => {
          finishHead = resolve;
        }),
    );
    const starting = store.startDrag();
    await vi.advanceTimersByTimeAsync(0);
    signIn('conta-b');
    TestBed.tick();
    finishHead();
    expect(await starting).toBe(CANCELLED);
    expect(api.click).not.toHaveBeenCalled();
  });
});
