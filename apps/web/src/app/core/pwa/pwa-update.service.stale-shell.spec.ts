import { TestBed } from '@angular/core/testing';
import { NavigationEnd, Router } from '@angular/router';
import { Subject } from 'rxjs';
import {
  AUTO_RECOVERY_GUARD_MS,
  CHUNK_RECOVERY_KEY,
  LEAVING_GRACE_MS,
  PWA_ENABLED,
  PwaUpdateService,
  TAB_LOCK_NAME,
  UPDATE_CACHE_CLEAR_TIMEOUT_MS,
  UPDATE_REFRESHING_KEY,
} from './pwa-update.service';
import {
  FakeRegistration,
  TAP_RULES,
  flush,
  stubServiceWorker,
} from './pwa-update.service-test-kit';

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

describe('PwaUpdateService', () => {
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

  describe('recovering from a stale shell', () => {
    it('runs the update path once and refuses a second automatic recovery inside the window', async () => {
      const { service } = setup({});
      await flush();
      const reload = stubReload();

      expect(service.recoverFromStaleShell()).toBe(true);
      // Já em curso: o mesmo erro, de novo, é tratado como o mesmo socorro.
      expect(service.recoverFromStaleShell()).toBe(true);
      await flush();
      expect(reload).toHaveBeenCalledTimes(1);
      expect(sessionStorage.getItem(CHUNK_RECOVERY_KEY)).not.toBeNull();

      // A página nova, ainda dentro da janela, falhando de novo: a guarda nega e o erro segue o caminho normal.
      TestBed.resetTestingModule();
      sessionStorage.removeItem(UPDATE_REFRESHING_KEY);
      setup({});
      const again = TestBed.inject(PwaUpdateService);
      expect(again.recoverFromStaleShell()).toBe(false);
      await flush();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    // Assigning an address that has a fragment, over the same page, only moves to the fragment.
    it.each([
      ['/convite#abc', '/convite#abc', []],
      ['/treino/#a', '/treino#a', []],
      ['/convite#abc', '/convite#def', ['/convite#def']],
      ['/conectar?x=1', '/conectar?x=1#def', ['/conectar?x=1#def']],
    ])(
      'really reloads when the route that failed is the open address with a fragment (%s, %s)',
      async (open, failed, written) => {
        const { service } = setup({});
        await flush();
        const url = new URL(open, 'http://localhost');
        const assign = vi.fn();
        const reload = vi.fn();
        vi.spyOn(window, 'location', 'get').mockReturnValue({
          assign,
          reload,
          pathname: url.pathname,
          search: url.search,
          hash: url.hash,
        } as unknown as Location);
        const replace = vi
          .spyOn(window.history, 'replaceState')
          .mockImplementation(() => undefined);

        expect(service.recoverFromStaleShell(failed)).toBe(true);
        await flush();

        expect(assign).not.toHaveBeenCalled();
        expect(reload).toHaveBeenCalledTimes(1);
        expect(replace.mock.calls.map((call) => call[2])).toEqual(written);
      },
    );

    it('goes straight to the route that failed, and only to paths inside the app', async () => {
      const { service } = setup({});
      await flush();
      const { assign, reload } = stubAssign();
      expect(service.recoverFromStaleShell('/conectar?x=1')).toBe(true);
      await flush();
      expect(assign).toHaveBeenCalledWith('/conectar?x=1');
      expect(reload).not.toHaveBeenCalled();

      sessionStorage.clear();
      TestBed.resetTestingModule();
      const other = setup({}).service;
      expect(other.recoverFromStaleShell('//evil.example/x')).toBe(true);
      await flush();
      expect(assign).toHaveBeenCalledTimes(1);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    describe('while the page is leaving', () => {
      const entry = '/main-OLD.js';
      let script: HTMLScriptElement;
      let assign: ReturnType<typeof vi.fn>;

      /** Resposta do HEAD ao arquivo de entrada da casca. */
      function stubEntry(response: { status: number; type?: string } | 'offline') {
        const head = vi.fn().mockImplementation(async () => {
          if (response === 'offline') throw new TypeError('sem rede');
          return {
            status: response.status,
            ok: response.status >= 200 && response.status < 300,
            headers: new Headers({ 'content-type': response.type ?? 'text/javascript' }),
          };
        });
        Object.defineProperty(window, 'fetch', { value: head, configurable: true });
        return head;
      }

      function leave() {
        window.dispatchEvent(new Event('beforeunload'));
      }

      beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        script = document.createElement('script');
        script.type = 'module';
        script.src = entry;
        document.head.appendChild(script);
        ({ assign } = stubAssign());
      });

      afterEach(() => {
        script.remove();
        Object.defineProperty(window, 'fetch', { value: realFetch, configurable: true });
      });

      it('does nothing once the pagehide has happened', async () => {
        const { service } = setup({});
        leave();
        window.dispatchEvent(new Event('pagehide'));
        expect(service.recoverFromStaleShell('/')).toBe(true);
        await vi.advanceTimersByTimeAsync(LEAVING_GRACE_MS * 2);
        expect(assign).not.toHaveBeenCalled();
        expect(sessionStorage.getItem(CHUNK_RECOVERY_KEY)).toBeNull();
      });

      it('drops the wait when the pagehide arrives inside the grace period', async () => {
        const head = stubEntry({ status: 404 });
        const { service } = setup({});
        leave();
        expect(service.recoverFromStaleShell('/')).toBe(true);
        await vi.advanceTimersByTimeAsync(LEAVING_GRACE_MS - 1);
        window.dispatchEvent(new Event('pagehide'));
        await vi.advanceTimersByTimeAsync(10);
        expect(head).not.toHaveBeenCalled();
        expect(assign).not.toHaveBeenCalled();
      });

      it('reloads after the grace period only when the entry file is really gone', async () => {
        const head = stubEntry({ status: 404 });
        const { service } = setup({});
        leave();
        expect(service.recoverFromStaleShell('/treino')).toBe(true);
        await vi.advanceTimersByTimeAsync(LEAVING_GRACE_MS - 1);
        expect(head).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(2);
        expect(head).toHaveBeenCalledWith(new URL(entry, document.baseURI).href, {
          method: 'HEAD',
          cache: 'no-store',
        });
        expect(assign).toHaveBeenCalledWith('/treino/');
      });

      it('treats an HTML answer for the entry file as gone', async () => {
        stubEntry({ status: 200, type: 'text/html; charset=utf-8' });
        const { service } = setup({});
        leave();
        service.recoverFromStaleShell('/');
        await vi.advanceTimersByTimeAsync(LEAVING_GRACE_MS + 1);
        expect(assign).toHaveBeenCalledWith('/');
      });

      it('does not reload a slow outgoing navigation when the entry file still exists', async () => {
        const head = stubEntry({ status: 200 });
        const { service } = setup({});
        leave();
        service.recoverFromStaleShell('/');
        await vi.advanceTimersByTimeAsync(LEAVING_GRACE_MS + 1);
        expect(head).toHaveBeenCalledTimes(1);
        expect(assign).not.toHaveBeenCalled();
        expect(sessionStorage.getItem(CHUNK_RECOVERY_KEY)).toBeNull();
      });

      it('does not reload when the check cannot be made (offline or a server error)', async () => {
        const { service } = setup({});
        stubEntry('offline');
        leave();
        service.recoverFromStaleShell('/');
        await vi.advanceTimersByTimeAsync(LEAVING_GRACE_MS + 1);
        expect(assign).not.toHaveBeenCalled();

        stubEntry({ status: 503 });
        leave();
        service.recoverFromStaleShell('/');
        await vi.advanceTimersByTimeAsync(LEAVING_GRACE_MS + 1);
        expect(assign).not.toHaveBeenCalled();
      });

      it('keeps a single grace timer for several failures and sends the last route', async () => {
        const head = stubEntry({ status: 404 });
        const { service } = setup({});
        const timers = vi.getTimerCount();
        leave();
        service.recoverFromStaleShell('/um');
        service.recoverFromStaleShell('/dois');
        service.recoverFromStaleShell('/tres');
        expect(vi.getTimerCount()).toBe(timers + 1);
        await vi.advanceTimersByTimeAsync(LEAVING_GRACE_MS + 1);
        expect(head).toHaveBeenCalledTimes(1);
        expect(assign).toHaveBeenCalledTimes(1);
        expect(assign).toHaveBeenCalledWith('/tres');
      });

      it('drops the retry when a navigation ended after it was scheduled', async () => {
        const head = stubEntry({ status: 404 });
        const { service } = setup({});
        const router = TestBed.inject(Router);
        leave();
        service.recoverFromStaleShell('/velho');
        await vi.advanceTimersByTimeAsync(LEAVING_GRACE_MS / 2);
        (router.events as Subject<unknown>).next(new NavigationEnd(1, '/novo', '/novo'));
        await vi.advanceTimersByTimeAsync(LEAVING_GRACE_MS);
        expect(head).not.toHaveBeenCalled();
        expect(assign).not.toHaveBeenCalled();
      });

      it('drops a verdict that arrives after the person navigated elsewhere', async () => {
        let answer!: (value: unknown) => void;
        const pending = new Promise((resolve) => (answer = resolve));
        Object.defineProperty(window, 'fetch', {
          value: vi.fn().mockReturnValue(pending),
          configurable: true,
        });
        const { service } = setup({});
        const router = TestBed.inject(Router);
        leave();
        service.recoverFromStaleShell('/velho');
        await vi.advanceTimersByTimeAsync(LEAVING_GRACE_MS + 1);
        (router.events as Subject<unknown>).next(new NavigationEnd(1, '/novo', '/novo'));
        answer({ status: 404, ok: false, headers: new Headers() });
        await vi.advanceTimersByTimeAsync(10);
        expect(assign).not.toHaveBeenCalled();
      });

      it('cancels the timer when the service is destroyed', () => {
        const { service } = setup({});
        const timers = vi.getTimerCount();
        leave();
        service.recoverFromStaleShell('/');
        expect(vi.getTimerCount()).toBe(timers + 1);
        TestBed.resetTestingModule();
        expect(vi.getTimerCount()).toBe(timers);
      });

      it('still confirms with a HEAD when the failure comes long after the beforeunload', async () => {
        const head = stubEntry({ status: 200 });
        const { service } = setup({});
        leave();
        await vi.advanceTimersByTimeAsync(LEAVING_GRACE_MS * 3);
        // A saída foi desistida (nunca veio `pagehide`), mas a casca só recarrega se estiver mesmo velha.
        expect(service.recoverFromStaleShell('/treino')).toBe(true);
        await vi.advanceTimersByTimeAsync(10);
        expect(head).toHaveBeenCalledTimes(1);
        expect(assign).not.toHaveBeenCalled();

        stubEntry({ status: 404 });
        service.recoverFromStaleShell('/treino');
        await vi.advanceTimersByTimeAsync(10);
        expect(assign).toHaveBeenCalledWith('/treino/');
      });

      it('does not reload when the HEAD takes longer than its time limit', async () => {
        const head = vi.fn().mockReturnValue(new Promise(() => undefined));
        Object.defineProperty(window, 'fetch', { value: head, configurable: true });
        const { service } = setup({});
        leave();
        service.recoverFromStaleShell('/');
        await vi.advanceTimersByTimeAsync(LEAVING_GRACE_MS + 1);
        expect(head).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(UPDATE_CACHE_CLEAR_TIMEOUT_MS + 1);
        expect(assign).not.toHaveBeenCalled();
        expect(sessionStorage.getItem(CHUNK_RECOVERY_KEY)).toBeNull();
      });

      it('does not reload when the server refuses HEAD (405)', async () => {
        stubEntry({ status: 405 });
        const { service } = setup({});
        leave();
        service.recoverFromStaleShell('/');
        await vi.advanceTimersByTimeAsync(LEAVING_GRACE_MS + 1);
        expect(assign).not.toHaveBeenCalled();
      });

      it('reloads when only one of two entry files is gone', async () => {
        const other = document.createElement('script');
        other.type = 'module';
        other.src = '/polyfills-OLD.js';
        document.head.appendChild(other);
        const head = vi.fn().mockImplementation(async (url: string) => ({
          status: url.endsWith('/polyfills-OLD.js') ? 404 : 200,
          ok: !url.endsWith('/polyfills-OLD.js'),
          headers: new Headers({ 'content-type': 'text/javascript' }),
        }));
        Object.defineProperty(window, 'fetch', { value: head, configurable: true });
        const { service } = setup({});
        leave();
        service.recoverFromStaleShell('/treino');
        await vi.advanceTimersByTimeAsync(LEAVING_GRACE_MS + 1);
        other.remove();
        expect(head).toHaveBeenCalledTimes(2);
        expect(assign).toHaveBeenCalledWith('/treino/');
      });

      it('only checks the scripts that were in the page at boot, not ones injected later', async () => {
        const head = vi.fn().mockImplementation(async (url: string) => ({
          status: url.endsWith('/injected.js') ? 404 : 200,
          ok: !url.endsWith('/injected.js'),
          headers: new Headers({ 'content-type': 'text/javascript' }),
        }));
        Object.defineProperty(window, 'fetch', { value: head, configurable: true });
        const { service } = setup({});
        const late = document.createElement('script');
        late.type = 'module';
        late.src = '/injected.js';
        document.head.appendChild(late);
        leave();
        service.recoverFromStaleShell('/');
        await vi.advanceTimersByTimeAsync(LEAVING_GRACE_MS + 1);
        late.remove();
        expect(head).toHaveBeenCalledTimes(1);
        expect(head.mock.calls[0][0]).toBe(new URL(entry, document.baseURI).href);
        expect(assign).not.toHaveBeenCalled();
      });

      it('recovers again after a back/forward cache round trip (pagehide and pageshow persisted)', async () => {
        stubEntry({ status: 404 });
        const { service } = setup({});
        leave();
        window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }));
        // Dentro do cache de voltar/avançar a página não recupera nada.
        expect(service.recoverFromStaleShell('/treino')).toBe(true);
        await vi.advanceTimersByTimeAsync(LEAVING_GRACE_MS + 1);
        expect(assign).not.toHaveBeenCalled();

        window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
        expect(service.recoverFromStaleShell('/treino')).toBe(true);
        await vi.advanceTimersByTimeAsync(10);
        expect(assign).toHaveBeenCalledWith('/treino/');
      });

      it('cancels the timer on a persisted pageshow', async () => {
        const head = stubEntry({ status: 404 });
        const { service } = setup({});
        const timers = vi.getTimerCount();
        leave();
        service.recoverFromStaleShell('/');
        expect(vi.getTimerCount()).toBe(timers + 1);
        window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
        expect(vi.getTimerCount()).toBe(timers);
        await vi.advanceTimersByTimeAsync(LEAVING_GRACE_MS + 1);
        expect(head).not.toHaveBeenCalled();
      });
    });

    it('allows a new recovery once the guard window has passed', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const { service } = setup({});
      await flush();
      const reload = stubReload();
      expect(service.recoverFromStaleShell()).toBe(true);
      await flush();
      expect(reload).toHaveBeenCalledTimes(1);

      vi.setSystemTime(Date.now() + AUTO_RECOVERY_GUARD_MS + 1);
      sessionStorage.removeItem(UPDATE_REFRESHING_KEY);
      TestBed.resetTestingModule();
      setup({});
      expect(TestBed.inject(PwaUpdateService).recoverFromStaleShell()).toBe(true);
    });

    it('works without a service worker or browser storage', async () => {
      TestBed.configureTestingModule({ providers: [{ provide: PWA_ENABLED, useValue: false }] });
      const service = TestBed.inject(PwaUpdateService);
      const reload = stubReload();
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('bloqueado');
      });
      expect(service.recoverFromStaleShell()).toBe(true);
      await flush();
      expect(reload).toHaveBeenCalledTimes(1);
    });
  });
});
