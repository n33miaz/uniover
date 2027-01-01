import { TestBed } from '@angular/core/testing';
import {
  PWA_ENABLED,
  PwaUpdateService,
  TAB_LOCK_NAME,
  UPDATE_ACTIVATE_TIMEOUT_MS,
  UPDATE_CACHE_CLEAR_TIMEOUT_MS,
  UPDATE_INSTALL_TIMEOUT_MS,
  UPDATE_REFRESHING_KEY,
} from './pwa-update.service';
import {
  FakeRegistration,
  FakeWorker,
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

/** O jsdom não tem Web Locks: este substituto diz quantas abas seguram o bloqueio (`null`: o navegador não tem Web Locks). */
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

/** O toque decide em passos assíncronos (escritas, abas): espera a decisão terminar. */
async function tap(service: PwaUpdateService): Promise<void> {
  await service.applyUpdate();
}

describe('PwaUpdateService', () => {
  const realFetch = window.fetch;

  /** O último recurso sonda a rede antes de desfazer o registro; aqui a rede é um substituto (de pé por padrão). */
  function stubFetch(ok = true) {
    const fetchSpy = vi.fn().mockResolvedValue({ ok });
    Object.defineProperty(window, 'fetch', { value: fetchSpy, configurable: true });
    return fetchSpy;
  }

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
    // Por padrão o teste é de uma aba só (o toque não precisa perguntar às outras); quem quer outra coisa chama `stubLocks`.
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

  function stubAssign() {
    const assign = vi.fn();
    const reload = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({
      ...window.location,
      assign,
      reload,
    } as unknown as Location);
    return { assign, reload };
  }

  describe('applying an update', () => {
    it('waits for the new worker to take control, clears only runtime caches, then reloads once', async () => {
      const { registration, container, service } = setup({});
      await flush();
      const reload = stubReload();
      const caches = stubCaches([
        'workbox-precache-v2-http://localhost/',
        'exercise-art',
        'workbox-runtime-http://localhost/',
        'dados-velhos',
      ]);
      const waiting = new FakeWorker();
      registration.waiting = waiting;

      await tap(service);
      expect(service.showSkeleton()).toBe(true);
      expect(service.applyingUpdate()).toBe(true);
      expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
      await tap(service);
      expect(waiting.postMessage).toHaveBeenCalledTimes(1);

      // Enquanto o worker novo não assume, nada de recarregar (era aqui que a casca antiga voltava).
      await flush();
      expect(reload).not.toHaveBeenCalled();
      expect(caches.delete).not.toHaveBeenCalled();

      container.dispatchEvent(new Event('controllerchange'));
      await flush();
      expect(caches.delete.mock.calls.map(([name]) => name).sort()).toEqual([
        'dados-velhos',
        'workbox-runtime-http://localhost/',
      ]);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(sessionStorage.getItem(UPDATE_REFRESHING_KEY)).not.toBeNull();
      container.dispatchEvent(new Event('controllerchange'));
      await flush();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('also accepts the worker reaching the activated state as the signal', async () => {
      const { registration, service } = setup({});
      await flush();
      const reload = stubReload();
      const waiting = new FakeWorker();
      registration.waiting = waiting;
      await tap(service);
      await flush();
      waiting.state = 'activated';
      waiting.dispatchEvent(new Event('statechange'));
      await flush();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('drops the stale registration and reloads when the new worker never takes control in time', async () => {
      const { registration, container, service } = setup({});
      await flush();
      const reload = stubReload();
      const fetchSpy = stubFetch();
      const caches = stubCaches(['workbox-precache-v2-http://localhost/', 'exercise-art', 'velho']);
      registration.waiting = new FakeWorker();

      vi.useFakeTimers();
      await tap(service);
      await vi.advanceTimersByTimeAsync(UPDATE_ACTIVATE_TIMEOUT_MS - 1);
      expect(reload).not.toHaveBeenCalled();
      expect(registration.unregister).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      // Recarregar sob o worker antigo devolveria a casca antiga: o registro cai e a recarga vem da rede.
      expect(fetchSpy).toHaveBeenCalledWith('/health/version', {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      expect(registration.unregister).toHaveBeenCalledTimes(1);
      // O precache antigo sai (o registro desfeito ainda serviria a casca velha por ele); a arte dos exercícios fica.
      expect(caches.delete.mock.calls.map(([name]) => name).sort()).toEqual([
        'velho',
        'workbox-precache-v2-http://localhost/',
      ]);
      expect(reload).toHaveBeenCalledTimes(1);
      container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(1);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('keeps the worker and does not reload into the old version when the network does not answer: it says so once', async () => {
      const { registration, service } = setup({});
      await flush();
      const reload = stubReload();
      const fetchSpy = stubFetch(false);
      const caches = stubCaches(['workbox-precache-v2-http://localhost/']);
      registration.waiting = new FakeWorker();

      vi.useFakeTimers();
      await tap(service);
      await vi.advanceTimersByTimeAsync(UPDATE_ACTIVATE_TIMEOUT_MS);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      // Sem rede o app depende do worker para abrir: nada de desfazer o registro.
      expect(registration.unregister).not.toHaveBeenCalled();
      expect(caches.delete).not.toHaveBeenCalled();
      // Recarregar sob o worker antigo só devolveria a casca antiga com o mesmo aviso: a tela volta com o aviso de falha.
      expect(reload).not.toHaveBeenCalled();
      expect(service.updateError()).toBe(true);
      expect(service.updateHeldByTabs()).toBe(false);
      expect(service.showSkeleton()).toBe(false);
      expect(service.updateReady()).toBe(true);
      // Nada tenta de novo sozinho.
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(registration.waiting?.postMessage).toHaveBeenCalledTimes(1);
      expect(reload).not.toHaveBeenCalled();
    });

    it('does not count a replaced worker as taking over: it retries with the one that replaced it', async () => {
      const { registration, container, service } = setup({});
      await flush();
      const reload = stubReload();
      const fetchSpy = stubFetch();
      const first = new FakeWorker();
      registration.waiting = first;

      await tap(service);
      await flush();
      expect(first.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });

      // Outro deploy chegou: o worker que esperava virou `redundant` e há um mais novo esperando.
      const second = new FakeWorker();
      second.state = 'installed';
      registration.waiting = second;
      first.state = 'redundant';
      first.dispatchEvent(new Event('statechange'));
      await flush();
      // Antes do conserto isto recarregava aqui, sob o worker antigo, e o aviso voltava.
      expect(reload).not.toHaveBeenCalled();
      expect(second.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });

      container.dispatchEvent(new Event('controllerchange'));
      await flush();
      expect(reload).toHaveBeenCalledTimes(1);
      expect(registration.unregister).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('falls back to dropping the registration when the replacement never takes control either', async () => {
      const { registration, service } = setup({});
      await flush();
      const reload = stubReload();
      stubFetch();
      const first = new FakeWorker();
      registration.waiting = first;

      vi.useFakeTimers();
      await tap(service);
      await vi.advanceTimersByTimeAsync(0);
      registration.waiting = new FakeWorker();
      first.state = 'redundant';
      first.dispatchEvent(new Event('statechange'));
      await vi.advanceTimersByTimeAsync(UPDATE_ACTIVATE_TIMEOUT_MS);
      expect(registration.unregister).toHaveBeenCalledTimes(1);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('asks for a check and waits for the install when no worker was waiting', async () => {
      const { registration, container, service } = setup({});
      await flush();
      const reload = stubReload();
      registration.update.mockClear();
      const incoming = new FakeWorker();
      registration.update.mockImplementation(() => {
        registration.installing = incoming;
        return Promise.resolve();
      });

      await tap(service);
      await flush();
      expect(registration.update).toHaveBeenCalledTimes(1);
      expect(incoming.postMessage).not.toHaveBeenCalled();

      incoming.state = 'installed';
      registration.waiting = incoming;
      incoming.dispatchEvent(new Event('statechange'));
      await flush();
      expect(incoming.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
      expect(reload).not.toHaveBeenCalled();

      container.dispatchEvent(new Event('controllerchange'));
      await flush();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('reloads right away when the check finds nothing newer', async () => {
      const { registration, service } = setup({});
      await flush();
      const reload = stubReload();
      const fetchSpy = stubFetch();
      registration.update.mockClear();

      await tap(service);
      await flush();
      expect(registration.update).toHaveBeenCalledTimes(1);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(service.updateError()).toBe(false);
      // Nada mais novo a ativar não é falha: sem o último recurso.
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it.each([
      ['/tv', '/tv/'],
      ['/treino?a=1#x', '/treino/?a=1#x'],
      ['/pc', '/pc/'],
    ])('reloads %s into the scoped %s when no resume url was kept', async (from, to) => {
      const { registration, service } = setup({});
      await flush();
      const { assign, reload } = stubAssign();
      const url = new URL(from, 'http://localhost');
      vi.spyOn(window, 'location', 'get').mockReturnValue({
        assign,
        reload,
        pathname: url.pathname,
        search: url.search,
        hash: url.hash,
      } as unknown as Location);
      stubFetch();
      registration.update.mockClear();

      await tap(service);
      await flush();
      expect(assign).toHaveBeenCalledTimes(1);
      expect(assign).toHaveBeenCalledWith(to);
      expect(reload).not.toHaveBeenCalled();
    });

    it('gives up on an install that never finishes and reloads at the deadline', async () => {
      const { registration, service } = setup({});
      await flush();
      const reload = stubReload();
      const fetchSpy = stubFetch();
      registration.update.mockImplementation(() => {
        registration.installing = new FakeWorker();
        return Promise.resolve();
      });

      vi.useFakeTimers();
      await tap(service);
      await vi.advanceTimersByTimeAsync(UPDATE_INSTALL_TIMEOUT_MS - 1);
      expect(reload).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(registration.unregister).toHaveBeenCalledTimes(1);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('keeps going when the check for a new version fails', async () => {
      const { registration, service } = setup({});
      await flush();
      const reload = stubReload();
      registration.update.mockRejectedValue(new Error('offline'));
      await tap(service);
      await flush();
      expect(reload).toHaveBeenCalledTimes(1);
    });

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

    it('shows an error only when reloading itself is impossible', async () => {
      const { registration, container, service } = setup({});
      await flush();
      registration.waiting = new FakeWorker();
      vi.spyOn(window, 'location', 'get').mockReturnValue({
        ...window.location,
        reload: () => {
          throw new Error('bloqueado');
        },
      } as Location);

      await tap(service);
      container.dispatchEvent(new Event('controllerchange'));
      await flush();
      expect(service.updateError()).toBe(true);
      expect(service.applyingUpdate()).toBe(false);
      expect(service.showSkeleton()).toBe(false);
      expect(sessionStorage.getItem(UPDATE_REFRESHING_KEY)).toBeNull();
    });
  });


});
