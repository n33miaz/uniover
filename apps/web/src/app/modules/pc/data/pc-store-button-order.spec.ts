import { HttpErrorResponse } from '@angular/common/http';
import { DOWN_TIMEOUT_MS, UP_RETRY_BACKOFF_MS } from './pc-store';
import { setup } from './pc-store-test-kit';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('PcStore button commands in order and without leftovers', () => {
  /** Um pedido que só termina quando o teste manda, com o que aconteceu anotado numa lista. */
  function logged(api: ReturnType<typeof setup>['api'], log: string[]) {
    const finishers: (() => void)[] = [];
    api.click.mockImplementation(((_button?: string, action?: string, options?: unknown) => {
      if (action === 'DOWN') {
        log.push('DOWN sent');
        return new Promise<void>((resolve) => {
          finishers.push(() => {
            log.push('DOWN settled');
            resolve();
          });
        });
      }
      log.push(options ? 'UP sent (keepalive)' : 'UP sent');
      return Promise.resolve();
    }) as never);
    return { settleDown: () => finishers.shift()!() };
  }

  afterEach(() => vi.useRealTimers());

  it('an UP asked while the DOWN is still on its way waits for the DOWN to settle', async () => {
    const { store, api } = setup();
    const log: string[] = [];
    const { settleDown } = logged(api, log);
    const starting = store.startDrag();
    await flush();
    await store.release();
    await flush();
    expect(log).toEqual(['DOWN sent']);
    settleDown();
    await starting;
    expect(log).toEqual(['DOWN sent', 'DOWN settled', 'UP sent']);
    expect(store.dragging()).toBe(false);
  });

  it('when the DOWN fails, the UP goes only after it settled', async () => {
    const { store, api } = setup();
    const log: string[] = [];
    api.click.mockImplementation(((_button?: string, action?: string) => {
      if (action === 'DOWN') {
        log.push('DOWN sent');
        return new Promise<void>((_resolve, reject) =>
          setTimeout(() => {
            log.push('DOWN settled');
            reject(new HttpErrorResponse({ status: 503 }));
          }, 10),
        );
      }
      log.push('UP sent');
      return Promise.resolve();
    }) as never);
    await store.toggleDrag();
    expect(log).toEqual(['DOWN sent', 'DOWN settled', 'UP sent']);
  });

  it('on the timeout the UP goes out, and if the DOWN answers OK later there is one more UP', async () => {
    vi.useFakeTimers();
    const { store, api } = setup();
    const log: string[] = [];
    const { settleDown } = logged(api, log);
    const starting = store.toggleDrag();
    await vi.advanceTimersByTimeAsync(DOWN_TIMEOUT_MS);
    expect((await starting)?.kind).toBe('timeout');
    expect(log).toEqual(['DOWN sent', 'UP sent']);
    settleDown();
    await vi.advanceTimersByTimeAsync(0);
    expect(log).toEqual(['DOWN sent', 'UP sent', 'DOWN settled', 'UP sent']);
    expect(store.dragging()).toBe(false);
  });

  it('a late DOWN does not release a new drag that started after the timeout', async () => {
    vi.useFakeTimers();
    const { store, api } = setup();
    const log: string[] = [];
    const { settleDown } = logged(api, log);
    const first = store.toggleDrag();
    await vi.advanceTimersByTimeAsync(DOWN_TIMEOUT_MS);
    await first;
    const second = store.toggleDrag();
    await vi.advanceTimersByTimeAsync(0);
    settleDown(); // o primeiro DOWN, atrasado
    await vi.advanceTimersByTimeAsync(0);
    settleDown(); // o segundo
    await second;
    expect(store.dragging()).toBe(true);
    expect(log.filter((entry) => entry === 'UP sent')).toHaveLength(1);
  });

  it('movement during a held-down press waits for the DOWN and then goes out', async () => {
    const { store, api } = setup();
    const log: string[] = [];
    const { settleDown } = logged(api, log);
    api.pointer.mockImplementation((() => {
      log.push('pointer');
      return Promise.resolve();
    }) as never);
    const starting = store.startDrag();
    await flush();
    store.beginGesture();
    store.movePointer(10, 0, 16);
    store.movePointer(5, 0, 16);
    await flush();
    expect(log).toEqual(['DOWN sent']);
    settleDown();
    await starting;
    await flush();
    expect(log).toEqual(['DOWN sent', 'DOWN settled', 'pointer']);
    expect(api.pointer).toHaveBeenCalledTimes(1);
    expect(store.dragging()).toBe(true);
  });
});

describe('PcStore after a press that failed', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('DOWN fails and the safety UP fails too: the release when the finger lifts retries the UP until it gets through', async () => {
    const { store, api } = setup();
    api.click.mockRejectedValueOnce(new HttpErrorResponse({ status: 504 })); // DOWN
    api.click.mockRejectedValueOnce(new HttpErrorResponse({ status: 503 })); // UP de segurança
    expect((await store.startDrag())?.kind).toBe('timeout');
    expect(store.dragging()).toBe(false);
    expect((api.click.mock.calls as unknown[][]).map(([, action]) => action)).toEqual([
      'DOWN',
      'UP',
    ]);

    // O dedo sobe: o botão pode estar apertado, então o soltar insiste (a primeira tentativa falha, a segunda passa).
    api.click.mockRejectedValueOnce(new HttpErrorResponse({ status: 503 }));
    const releasing = store.release({ persistent: true });
    await vi.advanceTimersByTimeAsync(UP_RETRY_BACKOFF_MS[0]);
    expect(await releasing).toBeNull();
    expect((api.click.mock.calls as unknown[][]).map(([, action]) => action)).toEqual([
      'DOWN',
      'UP',
      'UP',
      'UP',
    ]);
    // Agora nada pode estar apertado: soltar de novo não manda nada.
    await store.release({ persistent: true });
    expect(api.click).toHaveBeenCalledTimes(4);
  });
});

describe('PcStore pagehide with the DOWN still in flight', () => {
  /** O DOWN fica no ar; tudo que sai é anotado na ordem. */
  function setupInFlight() {
    const ctx = setup();
    const log: string[] = [];
    let finish: () => void = () => undefined;
    ctx.api.click.mockImplementation(((_button?: string, action?: string, options?: unknown) => {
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
    return { ...ctx, log, settle: () => finish() };
  }

  const pageHide = (persisted: boolean) =>
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted }));

  it('a page that really dies (persisted false) also sends an immediate keepalive UP, besides the queued one', async () => {
    const { store, log, settle } = setupInFlight();
    const stop = store.watch();
    const starting = store.startDrag();
    await flush();
    pageHide(false);
    await flush();
    expect(log).toEqual(['DOWN sent', 'UP sent (keepalive)']);
    settle();
    await starting;
    await flush();
    expect(log).toEqual([
      'DOWN sent',
      'UP sent (keepalive)',
      'DOWN settled',
      'UP sent (keepalive)',
    ]);
    stop();
  });

  it('a page that goes to the cache (persisted true) only queues the UP after the DOWN', async () => {
    const { store, log, settle } = setupInFlight();
    const stop = store.watch();
    const starting = store.startDrag();
    await flush();
    pageHide(true);
    await flush();
    expect(log).toEqual(['DOWN sent']);
    settle();
    await starting;
    expect(log).toEqual(['DOWN sent', 'DOWN settled', 'UP sent (keepalive)']);
    stop();
  });

  it('going to the background (visibilitychange) keeps only the queued UP', async () => {
    const { store, log, settle } = setupInFlight();
    const stop = store.watch();
    const starting = store.startDrag();
    await flush();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(log).toEqual(['DOWN sent']);
    settle();
    await starting;
    expect(log).toEqual(['DOWN sent', 'DOWN settled', 'UP sent (keepalive)']);
    vi.restoreAllMocks();
    stop();
  });
});
