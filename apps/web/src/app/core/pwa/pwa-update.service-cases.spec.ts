import { TestBed } from '@angular/core/testing';
import { NavigationEnd, Router } from '@angular/router';
import { Subject } from 'rxjs';
import {
  AUTO_APPLY_RETRY_MS,
  CHUNK_RECOVERY_KEY,
  FIRST_CONTENT_WATCHDOG_MS,
  PWA_ENABLED,
  PwaUpdateService,
  TAB_LOCK_NAME,
  UPDATE_CACHE_CLEAR_TIMEOUT_MS,
  UPDATE_REFRESHING_KEY,
  UPDATE_WATCHDOG_KEY,
} from './pwa-update.service';
import { FakeBroadcastChannel, installFakeBroadcastChannel } from './tab-busy-test-kit';
import { UnsavedWork } from './unsaved-work';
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

  describe('with unsaved work', () => {
    let busy = false;

    /** Uma navegação concluída (o serviço escuta o roteador sozinho). */
    function navigated() {
      (TestBed.inject(Router).events as unknown as Subject<unknown>).next(
        new NavigationEnd(1, '/a', '/a'),
      );
    }

    function setupBusy(initial = true) {
      busy = initial;
      const made = setup({});
      TestBed.inject(UnsavedWork).register(() => busy);
      const waiting = new FakeWorker();
      made.registration.waiting = waiting;
      return { ...made, waiting };
    }

    it('defers an automatic recovery: no reload, no worker touched, notice visible, no skeleton, guard untouched', async () => {
      const { service, waiting, registration } = setupBusy();
      await flush();
      const reload = stubReload();

      expect(service.recoverFromStaleShell('/treino')).toBe(true);
      await flush();

      expect(reload).not.toHaveBeenCalled();
      expect(waiting.postMessage).not.toHaveBeenCalled();
      expect(registration.unregister).not.toHaveBeenCalled();
      expect(service.updateReady()).toBe(true);
      expect(service.applyingUpdate()).toBe(false);
      expect(service.showSkeleton()).toBe(false);
      expect(sessionStorage.getItem(CHUNK_RECOVERY_KEY)).toBeNull();
    });

    it('opens the screen that did not open by itself once the work ends, with no notice to tap', async () => {
      const { service, waiting } = setupBusy();
      await flush();
      const { assign, reload } = stubAssign();
      vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] });
      service.recoverFromStaleShell('/treino');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(assign).not.toHaveBeenCalled();

      busy = false;
      await vi.advanceTimersByTimeAsync(60_000);
      vi.useRealTimers();
      expect(reload).not.toHaveBeenCalled();
      expect(assign).toHaveBeenCalledTimes(1);
      expect(assign).toHaveBeenCalledWith('/treino/');
      expect(waiting.postMessage).not.toHaveBeenCalled();
      expect(sessionStorage.getItem(CHUNK_RECOVERY_KEY)).not.toBeNull();
    });

    it('takes a new try to navigate as a safe moment, without waiting for the retry', async () => {
      const { service } = setupBusy();
      await flush();
      const { assign } = stubAssign();
      service.recoverFromStaleShell('/treino');
      busy = false;
      expect(service.recoverFromStaleShell('/treino')).toBe(true);
      await flush();
      expect(assign).toHaveBeenCalledTimes(1);
      expect(assign).toHaveBeenCalledWith('/treino/');
    });

    it('shows no skeleton at any point of a deferred retry, not even while it reloads', async () => {
      const { service } = setupBusy();
      await flush();
      const reload = stubReload();
      const seen: boolean[] = [];
      const look = () => seen.push(service.showSkeleton() || service.applyingUpdate());

      service.recoverFromStaleShell();
      look();
      navigated();
      look();
      document.dispatchEvent(new Event('visibilitychange'));
      look();
      busy = false;
      navigated();
      look();
      await flush();
      look();

      expect(reload).toHaveBeenCalledTimes(1);
      expect(seen.every((shown) => !shown)).toBe(true);
    });

    it('reloads when a navigation ends on a clean screen, and drops the target of the old failed one', async () => {
      const { service } = setupBusy();
      await flush();
      const { assign, reload } = stubAssign();
      service.recoverFromStaleShell('/treino');

      navigated();
      await flush();
      expect(reload).not.toHaveBeenCalled();

      busy = false;
      navigated();
      await flush();
      // A pessoa já seguiu para outra tela: recarrega onde ela está, nunca no alvo antigo.
      expect(assign).not.toHaveBeenCalled();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('reloads when the person comes back to the tab on a clean screen', async () => {
      const { service } = setupBusy();
      await flush();
      const reload = stubReload();
      service.recoverFromStaleShell();
      busy = false;
      await flush();
      expect(reload).not.toHaveBeenCalled();

      document.dispatchEvent(new Event('visibilitychange'));
      await flush();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('holds the reload while a write is in flight', async () => {
      const { service } = setup({});
      await flush();
      const reload = stubReload();
      const end = TestBed.inject(UnsavedWork).beginRequest();

      service.recoverFromStaleShell();
      navigated();
      await flush();
      expect(reload).not.toHaveBeenCalled();
      end();
      navigated();
      await flush();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    describe('automatic recovery never touches the workers', () => {
      it('reloads a clean tab without activating the waiting worker, unregistering or deleting caches', async () => {
        const { service, waiting, registration } = setupBusy(false);
        const caches = stubCaches(['runtime-x', 'workbox-precache-v1']);
        await flush();
        const reload = stubReload();

        service.recoverFromStaleShell();
        await flush();

        expect(reload).toHaveBeenCalledTimes(1);
        expect(waiting.postMessage).not.toHaveBeenCalled();
        expect(registration.unregister).not.toHaveBeenCalled();
        expect(caches.delete).not.toHaveBeenCalled();
      });

      it('does not activate a waiting worker on load, update found, online, visibility or navigation either', async () => {
        const { registration, service } = setup({});
        await flush();
        const waiting = new FakeWorker();
        waiting.state = 'installed';
        registration.waiting = waiting;
        registration.dispatchEvent(new Event('updatefound'));
        service.updateReady.set(true);

        window.dispatchEvent(new Event('online'));
        window.dispatchEvent(new Event('load'));
        document.dispatchEvent(new Event('visibilitychange'));
        (TestBed.inject(Router).events as unknown as Subject<unknown>).next(
          new NavigationEnd(1, '/a', '/a'),
        );
        await flush();

        expect(waiting.postMessage).not.toHaveBeenCalled();
      });
    });

    describe('the tap on the notice', () => {
      it('asks for confirmation first when this tab has unsaved work, and does nothing else yet', async () => {
        const { service, waiting } = setupBusy();
        await flush();
        const reload = stubReload();

        await tap(service);
        await flush();

        expect(service.confirmingUpdate()).toBe('mine');
        expect(service.applyingUpdate()).toBe(false);
        expect(service.showSkeleton()).toBe(false);
        expect(waiting.postMessage).not.toHaveBeenCalled();
        expect(reload).not.toHaveBeenCalled();

        service.cancelUpdate();
        expect(service.confirmingUpdate()).toBeNull();
        expect(waiting.postMessage).not.toHaveBeenCalled();
        expect(reload).not.toHaveBeenCalled();
      });

      it('updates once the person confirms, with a plain SKIP_WAITING', async () => {
        const { service, container, waiting } = setupBusy();
        await flush();
        const reload = stubReload();

        await tap(service);
        await service.confirmUpdate();
        expect(service.confirmingUpdate()).toBeNull();
        container.dispatchEvent(new Event('controllerchange'));
        await flush();

        expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
        expect(reload).toHaveBeenCalledTimes(1);
      });

      it('updates at once, with no question, when there is nothing to lose', async () => {
        const { service, container, waiting } = setupBusy(false);
        await flush();
        const reload = stubReload();

        await tap(service);
        expect(service.confirmingUpdate()).toBeNull();
        container.dispatchEvent(new Event('controllerchange'));
        await flush();

        expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
        expect(reload).toHaveBeenCalledTimes(1);
      });

      it('stops the deferred reload once the person confirmed', async () => {
        const { service, container } = setupBusy();
        await flush();
        const reload = stubReload();
        service.recoverFromStaleShell();
        await service.applyUpdate();
        await service.confirmUpdate();
        container.dispatchEvent(new Event('controllerchange'));
        await flush();
        expect(reload).toHaveBeenCalledTimes(1);
        busy = false;
        navigated();
        await flush();
        expect(reload).toHaveBeenCalledTimes(1);
      });
    });

    describe('a worker change asked by ANOTHER tab', () => {
      it('reloads a clean tab at once, without skeleton or worker calls', async () => {
        const { container, service } = setup({});
        await flush();
        const reload = stubReload();

        container.dispatchEvent(new Event('controllerchange'));
        await flush();

        expect(reload).toHaveBeenCalledTimes(1);
        expect(service.applyingUpdate()).toBe(false);
      });

      it('defers a tab with unsaved work to the next safe moment and keeps the notice up', async () => {
        const { container, service } = setupBusy();
        await flush();
        const reload = stubReload();

        container.dispatchEvent(new Event('controllerchange'));
        await flush();
        expect(reload).not.toHaveBeenCalled();
        expect(service.updateReady()).toBe(true);
        expect(service.showSkeleton()).toBe(false);

        busy = false;
        navigated();
        await flush();
        expect(reload).toHaveBeenCalledTimes(1);
      });

      it('does not mistake the first install for a swap, nor its own swap for the other tab', async () => {
        const first = setup(null);
        await flush();
        const reload = stubReload();
        first.container.dispatchEvent(new Event('controllerchange'));
        await flush();
        expect(reload).not.toHaveBeenCalled();

        TestBed.resetTestingModule();
        const own = setup({});
        own.registration.waiting = new FakeWorker();
        await flush();
        await tap(own.service);
        own.container.dispatchEvent(new Event('controllerchange'));
        await flush();
        // Uma só recarga: a do próprio toque.
        expect(reload).toHaveBeenCalledTimes(1);
      });

      it('does not reload again inside the guard window', async () => {
        const { container } = setup({});
        await flush();
        const reload = stubReload();
        container.dispatchEvent(new Event('controllerchange'));
        await flush();
        expect(reload).toHaveBeenCalledTimes(1);
        container.dispatchEvent(new Event('controllerchange'));
        await flush();
        expect(reload).toHaveBeenCalledTimes(1);
      });
    });

    describe('the last resort (unregister and drop the precache)', () => {
      function lateFirstPaint() {
        sessionStorage.setItem(UPDATE_REFRESHING_KEY, String(Date.now()));
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      }

      it('runs only with a single tab that is clean, and then the skeleton shows', async () => {
        stubFetch();
        stubLocks(1);
        lateFirstPaint();
        const { service, registration } = setup({});
        registration.waiting = new FakeWorker();
        await vi.advanceTimersByTimeAsync(0);
        const caches = stubCaches(['runtime-x']);
        const reload = stubReload();

        await vi.advanceTimersByTimeAsync(FIRST_CONTENT_WATCHDOG_MS);
        await vi.advanceTimersByTimeAsync(UPDATE_CACHE_CLEAR_TIMEOUT_MS);

        expect(registration.unregister).toHaveBeenCalledTimes(1);
        expect(caches.delete).toHaveBeenCalled();
        expect(reload).toHaveBeenCalledTimes(1);
        expect(service.showSkeleton()).toBe(true);
      });

      it('does not undo the worker or the precache when there is nothing newer, but still reloads', async () => {
        stubFetch();
        stubLocks(1);
        lateFirstPaint();
        const { registration } = setup({});
        await vi.advanceTimersByTimeAsync(0);
        const caches = stubCaches(['runtime-x', 'workbox-precache-v1']);
        const reload = stubReload();

        await vi.advanceTimersByTimeAsync(FIRST_CONTENT_WATCHDOG_MS);
        await vi.advanceTimersByTimeAsync(UPDATE_CACHE_CLEAR_TIMEOUT_MS);

        // A busca por versão nova não achou nada: o worker atual é o certo e o precache dele abre o app sem rede.
        expect(registration.update).toHaveBeenCalled();
        expect(registration.unregister).not.toHaveBeenCalled();
        expect(caches.delete).not.toHaveBeenCalledWith('workbox-precache-v1');
        expect(reload).toHaveBeenCalledTimes(1);
      });

      it('undoes the worker when the fresh check finds a newer one installing', async () => {
        stubFetch();
        stubLocks(1);
        lateFirstPaint();
        const { registration } = setup({});
        registration.update.mockImplementation(async () => {
          registration.installing = new FakeWorker();
        });
        await vi.advanceTimersByTimeAsync(0);
        stubCaches(['workbox-precache-v1']);
        stubReload();

        await vi.advanceTimersByTimeAsync(FIRST_CONTENT_WATCHDOG_MS);
        await vi.advanceTimersByTimeAsync(UPDATE_CACHE_CLEAR_TIMEOUT_MS);

        expect(registration.unregister).toHaveBeenCalledTimes(1);
      });

      it('drops a deferral from the watchdog once the content shows up, and the notice it alone raised', async () => {
        stubLocks(2);
        lateFirstPaint();
        const { service } = setup({});
        await vi.advanceTimersByTimeAsync(0);
        const reload = stubReload();
        await vi.advanceTimersByTimeAsync(FIRST_CONTENT_WATCHDOG_MS);
        // Outra aba aberta: o vigia adiou e acendeu o aviso.
        expect(service.updateReady()).toBe(true);
        expect(reload).not.toHaveBeenCalled();

        // O conteúdo aparece mesmo assim (a API só demorou a acordar).
        service.markContentReady();
        expect(service.updateReady()).toBe(false);
        expect(service.navigationBlocked()).toBe(false);

        // A outra aba fecha: nada recarrega nem desfaz o worker, porque já não há o que recuperar.
        stubLocks(1);
        (TestBed.inject(Router).events as unknown as Subject<unknown>).next(
          new NavigationEnd(1, '/a', '/a'),
        );
        await vi.advanceTimersByTimeAsync(UPDATE_CACHE_CLEAR_TIMEOUT_MS);
        expect(reload).not.toHaveBeenCalled();
      });

      it('keeps the notice when a real new worker is the reason for it, even after the content shows up', async () => {
        stubLocks(2);
        lateFirstPaint();
        const { service, registration } = setup({});
        await vi.advanceTimersByTimeAsync(0);
        stubReload();
        await vi.advanceTimersByTimeAsync(FIRST_CONTENT_WATCHDOG_MS);
        expect(service.updateReady()).toBe(true);

        // Um worker novo chega depois do adiamento: o aviso passa a ser dele.
        const incoming = new FakeWorker();
        registration.installing = incoming;
        registration.dispatchEvent(new Event('updatefound'));
        incoming.state = 'installed';
        incoming.dispatchEvent(new Event('statechange'));

        service.markContentReady();
        expect(service.updateReady()).toBe(true);
      });

      it('is deferred, with nothing deleted, when another tab may be open', async () => {
        stubFetch();
        stubLocks(2);
        lateFirstPaint();
        const { service, registration } = setup({});
        await vi.advanceTimersByTimeAsync(0);
        const caches = stubCaches(['runtime-x']);
        const reload = stubReload();

        await vi.advanceTimersByTimeAsync(FIRST_CONTENT_WATCHDOG_MS);

        expect(registration.unregister).not.toHaveBeenCalled();
        expect(caches.delete).not.toHaveBeenCalled();
        expect(reload).not.toHaveBeenCalled();
        expect(service.showSkeleton()).toBe(false);
        expect(service.updateReady()).toBe(true);
        expect(service.mandatoryReload()).toBe(true);
        expect(service.reloadHeldByTabs()).toBe(true);

        // O toque sai do adiamento: o aviso deixa de ser o de recarga pendente.
        const tapped = service.applyUpdate();
        await vi.advanceTimersByTimeAsync(UPDATE_CACHE_CLEAR_TIMEOUT_MS);
        await tapped;
        expect(service.mandatoryReload()).toBe(false);
        expect(service.reloadHeldByTabs()).toBe(false);
      });

      it('runs by itself once the other tab closes, with no navigation needed', async () => {
        stubFetch();
        stubLocks(2);
        lateFirstPaint();
        const { service } = setup({});
        await vi.advanceTimersByTimeAsync(0);
        stubCaches(['runtime-x']);
        const reload = stubReload();
        await vi.advanceTimersByTimeAsync(FIRST_CONTENT_WATCHDOG_MS);
        expect(service.reloadHeldByTabs()).toBe(true);
        expect(reload).not.toHaveBeenCalled();

        stubLocks(1);
        await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS * 2 + UPDATE_CACHE_CLEAR_TIMEOUT_MS);
        expect(reload).toHaveBeenCalledTimes(1);
      });

      it('counts a browser without Web Locks as "another tab may be open"', async () => {
        stubFetch();
        stubLocks(null);
        lateFirstPaint();
        const { registration } = setup({});
        await vi.advanceTimersByTimeAsync(0);
        const reload = stubReload();

        await vi.advanceTimersByTimeAsync(FIRST_CONTENT_WATCHDOG_MS);

        expect(registration.unregister).not.toHaveBeenCalled();
        expect(reload).not.toHaveBeenCalled();
      });

      it('is deferred before even looking for other tabs when this tab has unsaved work', async () => {
        stubFetch();
        const locks = stubLocks(1);
        lateFirstPaint();
        const { service, registration } = setup({});
        TestBed.inject(UnsavedWork).register(() => true, 'form');
        await vi.advanceTimersByTimeAsync(0);
        const reload = stubReload();
        locks.query.mockClear();

        await vi.advanceTimersByTimeAsync(FIRST_CONTENT_WATCHDOG_MS);

        expect(locks.query).not.toHaveBeenCalled();
        expect(registration.unregister).not.toHaveBeenCalled();
        expect(reload).not.toHaveBeenCalled();
        expect(service.showSkeleton()).toBe(false);
        // A guarda gravada, quando a recarga vier, é a do vigia: a página seguinte não repete o ciclo.
        expect(sessionStorage.getItem(UPDATE_WATCHDOG_KEY)).toBeNull();
      });

      it('goes on to the reload once the stale worker was dropped, even if work shows up meanwhile', async () => {
        stubFetch();
        stubLocks(1);
        lateFirstPaint();
        const { registration } = setup({});
        let late = false;
        TestBed.inject(UnsavedWork).register(() => late);
        await vi.advanceTimersByTimeAsync(0);
        registration.unregister.mockImplementation(() => {
          late = true;
          return Promise.resolve(true);
        });
        const reload = stubReload();

        await vi.advanceTimersByTimeAsync(FIRST_CONTENT_WATCHDOG_MS);
        await vi.advanceTimersByTimeAsync(UPDATE_CACHE_CLEAR_TIMEOUT_MS);

        expect(reload).toHaveBeenCalledTimes(1);
      });

      it('registers again when the reload fails after the registration was dropped, and on the next check', async () => {
        stubFetch();
        stubLocks(1);
        lateFirstPaint();
        const { container, registration } = setup({});
        registration.waiting = new FakeWorker();
        await vi.advanceTimersByTimeAsync(0);
        vi.spyOn(window, 'location', 'get').mockReturnValue({
          ...window.location,
          reload: () => {
            throw new Error('bloqueado');
          },
        } as Location);
        expect(container.register).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(FIRST_CONTENT_WATCHDOG_MS);
        await vi.advanceTimersByTimeAsync(UPDATE_CACHE_CLEAR_TIMEOUT_MS);
        expect(container.register).toHaveBeenCalledTimes(2);

        vi.useRealTimers();
        window.dispatchEvent(new Event('online'));
        await flush();
        expect(container.register.mock.calls.length).toBeGreaterThanOrEqual(2);
      });

      it('keeps its own loop guard when the watchdog had to wait for a safe moment', async () => {
        sessionStorage.setItem(UPDATE_REFRESHING_KEY, String(Date.now()));
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        stubLocks(1);
        TestBed.configureTestingModule({ providers: [{ provide: PWA_ENABLED, useValue: false }] });
        const service = TestBed.inject(PwaUpdateService);
        busy = true;
        TestBed.inject(UnsavedWork).register(() => busy, 'form');
        const reload = stubReload();

        await vi.advanceTimersByTimeAsync(FIRST_CONTENT_WATCHDOG_MS);
        expect(reload).not.toHaveBeenCalled();
        expect(service.showSkeleton()).toBe(false);
        expect(service.updateReady()).toBe(true);
        expect(sessionStorage.getItem(UPDATE_WATCHDOG_KEY)).toBeNull();
        vi.useRealTimers();

        busy = false;
        navigated();
        await flush();
        expect(reload).toHaveBeenCalledTimes(1);
        expect(sessionStorage.getItem(UPDATE_WATCHDOG_KEY)).not.toBeNull();
        expect(sessionStorage.getItem(CHUNK_RECOVERY_KEY)).toBeNull();
      });
    });

    it('lets go of the tab lock when the page is hidden and takes it again when the back/forward cache restores it', async () => {
      const locks = stubLocks(1);
      let released = false;
      locks.request.mockImplementation(
        (_name: string, _options: unknown, hold: () => Promise<void>) => {
          const held = hold();
          void held.then(() => (released = true));
          return held;
        },
      );
      setup({});
      await flush();
      expect(locks.request).toHaveBeenCalledTimes(1);

      window.dispatchEvent(new Event('pagehide'));
      await flush();
      expect(released).toBe(true);

      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
      await flush();
      expect(locks.request).toHaveBeenCalledTimes(1);
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
      await flush();
      expect(locks.request).toHaveBeenCalledTimes(2);
    });

    it('stops answering the other tabs when the app is torn down, leaving no channel open', async () => {
      const restore = installFakeBroadcastChannel();
      try {
        const before = FakeBroadcastChannel.openCount();
        setup({});
        await flush();
        expect(FakeBroadcastChannel.openCount()).toBe(before + 1);

        TestBed.resetTestingModule();
        expect(FakeBroadcastChannel.openCount()).toBe(before);
      } finally {
        restore();
      }
    });

    it('holds a shared tab lock for as long as the tab lives', async () => {
      const locks = stubLocks(1);
      setup({});
      await flush();
      expect(locks.request).toHaveBeenCalledTimes(1);
      expect(locks.request.mock.calls[0][0]).toBe(TAB_LOCK_NAME);
      expect(locks.request.mock.calls[0][1]).toEqual({ mode: 'shared' });
    });
  });
});
