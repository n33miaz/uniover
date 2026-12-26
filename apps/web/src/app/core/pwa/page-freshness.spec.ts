import { serverHasNewerPage } from './page-freshness';

describe('serverHasNewerPage', () => {
  const TIMEOUT_MS = 8_000;
  const OPEN = ['/app/main-OLD.js', '/polyfills-OLD.js'];
  const page = (...scripts: string[]) =>
    scripts.map((name) => `<script src="${name}" type="module"></script>`).join('');

  type Fetch = (url: string, init: RequestInit) => Promise<Response>;

  function windowWith(fetch: Fetch | undefined) {
    const spy = fetch && vi.fn(fetch);
    const win = {
      fetch: spy,
      setTimeout: (work: () => void, ms: number) => setTimeout(work, ms),
      clearTimeout: (timer: number) => clearTimeout(timer),
    } as unknown as Window;
    return { win, spy };
  }

  const answering = (body: string, status = 200) =>
    windowWith(async () => new Response(body, { status }));
  const check = (win: Window, scripts: readonly string[] = OPEN) =>
    serverHasNewerPage(win, scripts, TIMEOUT_MS);

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is true when the page of the server no longer names one of the open scripts', async () => {
    expect(await check(answering(page('main-NEW.js', 'polyfills-OLD.js')).win)).toBe(true);
    expect(await check(answering(page('main-OLD.js', 'polyfills-NEW.js')).win)).toBe(true);
  });

  it('is false when it names all of them, whatever the folder', async () => {
    expect(await check(answering(page('main-OLD.js', '/cdn/polyfills-OLD.js')).win)).toBe(false);
  });

  it('asks the server, past the cache, for the page the worker never answers', async () => {
    const { win, spy } = answering(page('main-OLD.js', 'polyfills-OLD.js'));
    await check(win);
    expect(spy!.mock.calls.map(([url, init]) => [url, init.cache])).toEqual([
      ['/index.html', 'no-cache'],
    ]);
  });

  it('asks nothing without a script to compare', async () => {
    const { win, spy } = answering(page('main-NEW.js'));
    expect(await check(win, [])).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it('is false in a browser without fetch', async () => {
    expect(await check(windowWith(undefined).win)).toBe(false);
  });

  it.each([
    ['an error page', page('main-NEW.js'), 503],
    ['a page of another service', '<h1>Entrar na rede</h1><script src="x.js"></script>', 200],
    ['an empty answer', '', 200],
  ])('never guesses by %s', async (_, body, status) => {
    expect(await check(answering(body, status).win)).toBe(false);
  });

  it('is false without network, and leaves no timer behind', async () => {
    const { win } = windowWith(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(await check(win)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves no timer behind after an answer', async () => {
    await check(answering(page('main-NEW.js')).win);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives up exactly at the limit', async () => {
    let signal!: AbortSignal;
    const { win } = windowWith((_, init) => {
      signal = init.signal!;
      return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason)),
      );
    });
    const result = check(win);
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal.aborted).toBe(true);
    expect(await result).toBe(false);
  });
});
