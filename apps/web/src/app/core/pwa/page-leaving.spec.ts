import type { DestroyRef } from '@angular/core';
import { PageLeaving } from './page-leaving';
import { LEAVING_GRACE_MS } from './pwa-update-options';

type Head = (src: string) => Promise<Response>;

function answer(status: number, type = 'text/javascript'): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers({ 'content-type': type }),
  } as Response;
}

function setup(options: { scripts?: string[]; head?: Head | null } = {}) {
  const target = new EventTarget();
  const fetch =
    options.head === null ? undefined : vi.fn(options.head ?? (async () => answer(404)));
  const win = Object.assign(target, {
    fetch,
    setTimeout: (run: () => void, ms: number) => window.setTimeout(run, ms),
    clearTimeout: (id: number) => window.clearTimeout(id),
  }) as unknown as Window;
  let destroy: () => void = vi.fn();
  const destroyRef = {
    onDestroy: (callback: () => void) => {
      destroy = callback;
      return vi.fn();
    },
  } as unknown as DestroyRef;
  const recover = vi.fn();
  const leaving = new PageLeaving(
    win,
    options.scripts ?? ['/main.js'],
    destroyRef,
    (promise) => promise,
    recover,
  );
  const emit = (type: string, persisted?: boolean) =>
    target.dispatchEvent(Object.assign(new Event(type), { persisted }));
  return { leaving, fetch, recover, emit, destroy: () => destroy() };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

describe('PageLeaving', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }));
  afterEach(() => vi.useRealTimers());

  it('is started by beforeunload and undone only by a persisted pageshow', () => {
    const { leaving, emit } = setup();
    expect(leaving.started).toBe(false);
    emit('beforeunload');
    emit('pageshow', false);
    expect(leaving.started).toBe(true);
    emit('pageshow', true);
    expect(leaving.started).toBe(false);
  });

  it('checks the shell at once when no departure was started', async () => {
    const { leaving, recover } = setup();
    leaving.confirmBeforeRecovering('/treino');
    await settle();
    expect(recover).toHaveBeenCalledExactlyOnceWith('/treino');
  });

  it('asks again for a new failure after the previous check found the shell current', async () => {
    const { leaving, fetch, recover } = setup({ head: async () => answer(200) });
    leaving.confirmBeforeRecovering('/um');
    await settle();
    leaving.confirmBeforeRecovering('/dois');
    await settle();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(recover).not.toHaveBeenCalled();
  });

  it('takes a 410 as a script that is gone', async () => {
    const { leaving, recover } = setup({ head: async () => answer(410) });
    leaving.confirmBeforeRecovering(undefined);
    await settle();
    expect(recover).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('recovers when only one of several boot scripts is gone', async () => {
    const { leaving, fetch, recover } = setup({
      scripts: ['/polyfills.js', '/main.js'],
      head: async (src) => answer(src === '/main.js' ? 404 : 200),
    });
    leaving.confirmBeforeRecovering('/treino');
    await settle();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(recover).toHaveBeenCalledTimes(1);
  });

  it('keeps the page when there is no boot script to check', async () => {
    const { leaving, fetch, recover } = setup({ scripts: [] });
    leaving.confirmBeforeRecovering('/treino');
    await settle();
    expect(fetch).not.toHaveBeenCalled();
    expect(recover).not.toHaveBeenCalled();
  });

  it('keeps the page when the window has no fetch', async () => {
    const { leaving, recover } = setup({ head: null });
    leaving.confirmBeforeRecovering('/treino');
    await settle();
    expect(recover).not.toHaveBeenCalled();
  });

  it('sends the last route when another failure arrives while the server is answering', async () => {
    let release!: (response: Response) => void;
    const { leaving, fetch, recover } = setup({
      head: () => new Promise((resolve) => (release = resolve)),
    });
    leaving.confirmBeforeRecovering('/um');
    leaving.confirmBeforeRecovering('/dois');
    release(answer(404));
    await settle();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(recover).toHaveBeenCalledExactlyOnceWith('/dois');
  });

  it('drops a verdict that arrives after the pagehide', async () => {
    let release!: (response: Response) => void;
    const { leaving, recover, emit } = setup({
      head: () => new Promise((resolve) => (release = resolve)),
    });
    leaving.confirmBeforeRecovering('/treino');
    emit('pagehide');
    release(answer(404));
    await settle();
    expect(leaving.gone).toBe(true);
    expect(recover).not.toHaveBeenCalled();
  });

  it('stops listening and waiting once destroyed', async () => {
    const { leaving, fetch, recover, emit, destroy } = setup();
    emit('beforeunload');
    leaving.confirmBeforeRecovering('/treino');
    destroy();
    await vi.advanceTimersByTimeAsync(LEAVING_GRACE_MS);
    emit('pagehide');
    expect(leaving.gone).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    expect(recover).not.toHaveBeenCalled();
  });
});
