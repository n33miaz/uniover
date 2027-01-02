import { TestBed } from '@angular/core/testing';
import {
  PWA_ENABLED,
  PwaUpdateService,
  TAB_LOCK_NAME,
  UPDATE_CACHE_CLEAR_TIMEOUT_MS,
} from './pwa-update.service';
import {
  FakeRegistration,
  TAP_RULES,
  flush,
  stubServiceWorker,
} from './pwa-update.service-test-kit';

/** O jsdom não tem `caches`: este substituto guarda só os nomes e conta o que foi apagado. */
function stubCaches(names: string[]) {
  const storage = {
    keys: vi.fn().mockResolvedValue(names),
    delete: vi.fn().mockResolvedValue(true),
  };
  Object.defineProperty(window, 'caches', { value: storage, configurable: true });
  return storage;
}

let locksChosen = false;
function stubLocks(held: number | null) {
  locksChosen = true;
  const locks =
    held === null
      ? undefined
      : {
          request: vi.fn().mockResolvedValue(undefined),
          query: vi.fn().mockResolvedValue({
            held: Array.from({ length: held }, () => ({ name: TAB_LOCK_NAME })),
            pending: [],
          }),
        };
  Object.defineProperty(window.navigator, 'locks', { value: locks, configurable: true });
  return locks as NonNullable<typeof locks>;
}

async function tap(service: PwaUpdateService): Promise<void> {
  await service.applyUpdate();
}

describe('PwaUpdateService: cache cleanup', () => {
  const realFetch = window.fetch;

  afterEach(() => {
    Object.defineProperty(window, 'fetch', { value: realFetch, configurable: true });
    Reflect.deleteProperty(window.navigator, 'serviceWorker');
    Reflect.deleteProperty(window, 'caches');
    Reflect.deleteProperty(window.navigator, 'locks');
    locksChosen = false;
    sessionStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setup(controller: object | null) {
    const registration = new FakeRegistration();
    const container = stubServiceWorker(registration, controller);
    if (!locksChosen) stubLocks(1);
    TestBed.configureTestingModule({
      providers: [{ provide: PWA_ENABLED, useValue: true }, ...TAP_RULES],
    });
    const service = TestBed.inject(PwaUpdateService);
    service.start();
    return { registration, container, service };
  }

  function stubReload() {
    const reload = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload } as Location);
    return reload;
  }

  it('does not let a stuck cache cleanup hold the reload', async () => {
    const { service } = setup({});
    await flush();
    const reload = stubReload();
    const caches = stubCaches(['velho']);
    caches.keys.mockReturnValue(new Promise(() => undefined));

    vi.useFakeTimers();
    await tap(service);
    await vi.advanceTimersByTimeAsync(UPDATE_CACHE_CLEAR_TIMEOUT_MS);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('survives a cache cleanup that fails', async () => {
    const { service } = setup({});
    await flush();
    const reload = stubReload();
    stubCaches(['velho']).keys.mockRejectedValue(new Error('bloqueado'));
    await tap(service);
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
