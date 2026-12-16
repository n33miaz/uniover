import {
  NAVIGATION_NETWORK_TIMEOUT_MS,
  NavigationDeps,
  createNavigationHandler,
  isFreshPage,
} from './sw-navigation';

function page(body: string, init: ResponseInit = {}): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    ...init,
  });
}

/** Uma rede que responde quando o teste manda (`answer`/`fail`) e um precache com a página guardada de cada escopo. */
function fakeWorker(
  stored: Record<string, string> = { '/': 'guardada-raiz', '/tv/': 'guardada-tv' },
) {
  let answer!: (response: Response) => void;
  let fail!: (error: Error) => void;
  const deps = {
    fetch: vi.fn(
      () =>
        new Promise<Response>((resolve, reject) => {
          answer = resolve;
          fail = reject;
        }),
    ),
    matchPrecache: vi.fn(async (url: string) => (url in stored ? page(stored[url]!) : undefined)),
  } satisfies NavigationDeps;
  return { deps, answer: (r: Response) => answer(r), fail: (e: Error) => fail(e) };
}

const request = new Request('http://app.test/tv/controle');

describe('sw-navigation: a abertura pela rede primeiro, com o precache de reserva', () => {
  afterEach(() => vi.useRealTimers());

  it('waits about one and a half seconds for the server by default (it may be waking up)', () => {
    expect(NAVIGATION_NETWORK_TIMEOUT_MS).toBe(1_500);
  });

  it('opens the page the server sends when it arrives in time', async () => {
    const worker = fakeWorker();
    const result = createNavigationHandler('/tv/', worker.deps)({ request });
    worker.answer(page('nova'));
    expect(await (await result).text()).toBe('nova');
    expect(worker.deps.fetch).toHaveBeenCalledWith(request);
    expect(worker.deps.matchPrecache).not.toHaveBeenCalled();
  });

  it('opens the stored page of the same scope without network', async () => {
    const worker = fakeWorker();
    const result = createNavigationHandler('/tv/', worker.deps)({ request });
    worker.fail(new TypeError('Failed to fetch'));
    expect(await (await result).text()).toBe('guardada-tv');
    expect(worker.deps.matchPrecache).toHaveBeenCalledWith('/tv/');
  });

  it('opens the stored page once the time limit passes, and ignores the late answer', async () => {
    vi.useFakeTimers();
    const worker = fakeWorker();
    let settled: Response | undefined;
    void createNavigationHandler('/', worker.deps, 1_500)({ request }).then((r) => (settled = r));
    await vi.advanceTimersByTimeAsync(1_499);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(await settled!.text()).toBe('guardada-raiz');
    // A resposta que chega depois não muda nada nem vira erro sem dono.
    worker.answer(page('tarde'));
    await vi.advanceTimersByTimeAsync(0);
  });

  it('opens the late page on the next opening of the same address, once', async () => {
    vi.useFakeTimers();
    const worker = fakeWorker();
    const handler = createNavigationHandler('/', worker.deps, 1_500);
    const open = async () => {
      const result = handler({ request });
      await vi.advanceTimersByTimeAsync(1_500);
      return (await result).text();
    };
    expect(await open()).toBe('guardada-raiz');
    worker.answer(page('tarde'));
    await vi.advanceTimersByTimeAsync(0);
    expect(await open()).toBe('tarde');
    expect(await open()).toBe('guardada-raiz');
  });

  it('honours a different time limit given as a parameter', async () => {
    vi.useFakeTimers();
    const worker = fakeWorker();
    let settled: Response | undefined;
    void createNavigationHandler('/', worker.deps, 300)({ request }).then((r) => (settled = r));
    await vi.advanceTimersByTimeAsync(300);
    expect(await settled!.text()).toBe('guardada-raiz');
  });

  for (const [name, response] of [
    ['a server error', page('erro', { status: 503 })],
    ['a client error', page('nada', { status: 404 })],
    ['something that is not HTML', page('{}', { headers: { 'content-type': 'application/json' } })],
    ['a response without a content type', new Response('x', { status: 200 })],
  ] as const) {
    it(`opens the stored page on ${name}`, async () => {
      const worker = fakeWorker();
      const result = createNavigationHandler('/', worker.deps)({ request });
      worker.answer(response.clone());
      expect(await (await result).text()).toBe('guardada-raiz');
    });
  }

  it('opens the stored page on a redirect (followed or held by the navigation)', () => {
    const followed = page('login');
    Object.defineProperty(followed, 'redirected', { value: true });
    const held = page('');
    Object.defineProperty(held, 'type', { value: 'opaqueredirect' });
    expect(isFreshPage(followed)).toBe(false);
    expect(isFreshPage(held)).toBe(false);
    expect(isFreshPage(page('ok'))).toBe(true);
  });

  it('waits for the whole network answer when the page is not stored yet (precache still incomplete)', async () => {
    vi.useFakeTimers();
    const worker = fakeWorker({});
    let settled: Response | undefined;
    void createNavigationHandler('/', worker.deps, 100)({ request }).then((r) => (settled = r));
    await vi.advanceTimersByTimeAsync(500);
    expect(settled).toBeUndefined();
    worker.answer(page('nova'));
    await vi.advanceTimersByTimeAsync(0);
    expect(await settled!.text()).toBe('nova');
  });

  it('returns the server answer when it is not a page and nothing is stored', async () => {
    const worker = fakeWorker({});
    const result = createNavigationHandler('/', worker.deps)({ request });
    worker.answer(page('erro', { status: 503 }));
    expect((await result).status).toBe(503);
  });

  it('gives a network error when there is neither network nor a stored page', async () => {
    const worker = fakeWorker({});
    const result = createNavigationHandler('/', worker.deps)({ request });
    worker.fail(new TypeError('offline'));
    expect((await result).type).toBe('error');
  });
});
