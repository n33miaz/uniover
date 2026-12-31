import { TestBed } from '@angular/core/testing';
import { NavigationEnd, Router } from '@angular/router';
import { Subject } from 'rxjs';
import {
  PWA_ENABLED,
  PwaUpdateService,
  TAB_LOCK_NAME,
  UPDATE_ACTIVATE_TIMEOUT_MS,
  UPDATE_CACHE_CLEAR_TIMEOUT_MS,
  UPDATE_INSTALL_TIMEOUT_MS,
} from './pwa-update.service';
import { OTHER_TABS_ANSWER_TIMEOUT_MS, answerTabBusyQueries } from './tab-busy';
import { FakeBroadcastChannel, installFakeBroadcastChannel } from './tab-busy-test-kit';
import { AUTO_REQUEST_MAX_AGE_MS, UnsavedWork } from './unsaved-work';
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

describe('PwaUpdateService: tap and other tabs', () => {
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

  describe('the tap and the other tabs', () => {
    let restoreChannel: () => void;
    let busy = false;
    const stops: (() => void)[] = [];

    beforeEach(() => {
      restoreChannel = installFakeBroadcastChannel();
    });

    afterEach(() => {
      for (const stop of stops.splice(0)) stop();
      restoreChannel();
    });

    /** Outra aba aberta, com ou sem trabalho não salvo. */
    function otherTab(isBusy: () => boolean) {
      stops.push(answerTabBusyQueries(window, isBusy, 'tab-b'));
    }

    function navigated() {
      (TestBed.inject(Router).events as unknown as Subject<unknown>).next(
        new NavigationEnd(1, '/a', '/a'),
      );
    }

    function setupWaiting(initialBusy = false) {
      busy = initialBusy;
      const made = setup({});
      TestBed.inject(UnsavedWork).register(() => busy);
      const waiting = new FakeWorker();
      made.registration.waiting = waiting;
      return { ...made, waiting };
    }

    describe('A taps while B has unsaved work', () => {
      it('asks first, naming the other tab, and touches nothing until the person decides', async () => {
        stubLocks(2);
        otherTab(() => true);
        const { service, waiting } = setupWaiting();
        await flush();
        const reload = stubReload();

        await tap(service);

        expect(service.confirmingUpdate()).toBe('other-tab');
        expect(service.applyingUpdate()).toBe(false);
        expect(service.showSkeleton()).toBe(false);
        expect(waiting.postMessage).not.toHaveBeenCalled();
        expect(reload).not.toHaveBeenCalled();
      });

      it('goes on to activate the worker if the person confirms, and not if they decline', async () => {
        stubLocks(2);
        otherTab(() => true);
        const { service, container, waiting } = setupWaiting();
        await flush();
        const reload = stubReload();

        await tap(service);
        service.cancelUpdate();
        await flush();
        expect(waiting.postMessage).not.toHaveBeenCalled();

        await tap(service);
        await service.confirmUpdate();
        container.dispatchEvent(new Event('controllerchange'));
        await flush();
        expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
        expect(reload).toHaveBeenCalledTimes(1);
      });

      it('asks about this tab first: its own unsaved work wins over the other tab', async () => {
        stubLocks(2);
        otherTab(() => true);
        const { service } = setupWaiting(true);
        await flush();

        await tap(service);
        expect(service.confirmingUpdate()).toBe('mine');
      });

      it('lets the tap through when the other tab is clean', async () => {
        stubLocks(2);
        otherTab(() => false);
        const { service, container, waiting } = setupWaiting();
        await flush();
        const reload = stubReload();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

        const decided = service.applyUpdate();
        await vi.advanceTimersByTimeAsync(OTHER_TABS_ANSWER_TIMEOUT_MS);
        await decided;
        container.dispatchEvent(new Event('controllerchange'));
        await vi.advanceTimersByTimeAsync(0);

        expect(service.confirmingUpdate()).toBeNull();
        expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
        expect(reload).toHaveBeenCalledTimes(1);
      });
    });

    it('does not undo the registration or the precache on a tap when another tab may be open, and does not reload into the old version', async () => {
      stubFetch();
      stubLocks(2);
      const { service, registration, container, waiting } = setupWaiting();
      const requests = () =>
        waiting.postMessage.mock.calls.filter(([message]) => message?.type === 'SKIP_WAITING');
      await flush();
      const caches = stubCaches(['workbox-precache-v1']);
      const reload = stubReload();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

      // O worker novo aceita o pedido mas nunca assume: sem a outra aba o último recurso desfaria o registro.
      const decided = service.applyUpdate();
      await vi.advanceTimersByTimeAsync(OTHER_TABS_ANSWER_TIMEOUT_MS);
      await decided;
      await vi.advanceTimersByTimeAsync(UPDATE_ACTIVATE_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS);

      expect(registration.unregister).not.toHaveBeenCalled();
      expect(caches.delete).not.toHaveBeenCalledWith('workbox-precache-v1');
      // O defeito do dono: aqui a página recarregava sob o worker antigo e o aviso voltava a cada toque. Agora fica na tela,
      // sem recarga, dizendo uma vez que não deu e por quê.
      expect(reload).not.toHaveBeenCalled();
      expect(service.updateError()).toBe(true);
      expect(service.updateHeldByTabs()).toBe(true);
      expect(service.showSkeleton()).toBe(false);

      // Nem as navegações seguintes repetem a troca sozinhas.
      navigated();
      navigated();
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(requests()).toHaveLength(1);
      expect(reload).not.toHaveBeenCalled();

      // "Tentar de Novo" pede a troca outra vez; o worker assume e a página recarrega uma única vez.
      const again = service.applyUpdate();
      await vi.advanceTimersByTimeAsync(OTHER_TABS_ANSWER_TIMEOUT_MS);
      await again;
      expect(service.updateError()).toBe(false);
      expect(requests()).toHaveLength(2);
      registration.waiting = null;
      container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(UPDATE_CACHE_CLEAR_TIMEOUT_MS);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('reloads once, by itself, if the worker takes over after the update was reported as failed', async () => {
      stubFetch();
      stubLocks(2);
      const { service, registration, container } = setupWaiting();
      await flush();
      stubCaches([]);
      const reload = stubReload();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

      const decided = service.applyUpdate();
      await vi.advanceTimersByTimeAsync(OTHER_TABS_ANSWER_TIMEOUT_MS);
      await decided;
      await vi.advanceTimersByTimeAsync(UPDATE_ACTIVATE_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS);
      expect(service.updateError()).toBe(true);
      expect(reload).not.toHaveBeenCalled();

      // O pedido de troca ficou de pé no worker: quando o antigo larga (a outra aba fechou), o novo assume.
      registration.waiting = null;
      container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(reload).toHaveBeenCalledTimes(1);
      container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('still reloads on a tap with another tab open when nothing newer is left waiting', async () => {
      stubFetch();
      stubLocks(2);
      const { service, registration, waiting } = setupWaiting();
      await flush();
      stubCaches([]);
      const reload = stubReload();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

      const decided = service.applyUpdate();
      await vi.advanceTimersByTimeAsync(OTHER_TABS_ANSWER_TIMEOUT_MS);
      await decided;
      // O worker que recebeu o pedido foi descartado e nenhum outro ficou esperando: não há versão mais nova a ativar.
      registration.waiting = null;
      waiting.state = 'redundant';
      waiting.dispatchEvent(new Event('statechange'));
      await vi.advanceTimersByTimeAsync(UPDATE_INSTALL_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(service.updateError()).toBe(false);
    });

    it('treats a tab that is open but does not answer within ~500 ms as clean, so a frozen tab never blocks the tap', async () => {
      stubLocks(3);
      // Uma aba que existe (ouve o canal) e está congelada: recebe a pergunta e nunca responde.
      const frozen = new FakeBroadcastChannel('uniover.tab-busy');
      const heard = vi.fn();
      frozen.onmessage = heard;
      const { service, waiting } = setupWaiting();
      await flush();
      stubReload();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

      const decided = service.applyUpdate();
      await vi.advanceTimersByTimeAsync(OTHER_TABS_ANSWER_TIMEOUT_MS - 1);
      expect(heard).toHaveBeenCalledTimes(1);
      expect(waiting.postMessage).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      await decided;
      expect(service.confirmingUpdate()).toBeNull();
      expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
      frozen.close();
    });

    it('does not even ask (and does not wait 500 ms) when the shared lock shows a single tab', async () => {
      stubLocks(1);
      otherTab(() => true);
      const { service, waiting } = setupWaiting();
      await flush();
      stubReload();

      await tap(service);

      expect(service.confirmingUpdate()).toBeNull();
      expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    });

    it('lets an automatic reload go on after 5 minutes of a request that never answers', async () => {
      const { service } = setup({});
      await flush();
      const reload = stubReload();
      vi.useFakeTimers({ toFake: ['Date'] });
      TestBed.inject(UnsavedWork).beginRequest();

      service.recoverFromStaleShell();
      navigated();
      await flush();
      expect(reload).not.toHaveBeenCalled();

      vi.setSystemTime(Date.now() + AUTO_REQUEST_MAX_AGE_MS + 1);
      navigated();
      await flush();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('checks again right before updating: text typed while it was asking the other tabs brings the dialog', async () => {
      stubLocks(2);
      otherTab(() => false);
      const { service, waiting } = setupWaiting(false);
      await flush();
      stubReload();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

      const decided = service.applyUpdate();
      await vi.advanceTimersByTimeAsync(OTHER_TABS_ANSWER_TIMEOUT_MS - 100);
      // A página segue usável durante a pergunta: a pessoa começa a digitar.
      busy = true;
      await vi.advanceTimersByTimeAsync(100);
      await decided;

      expect(service.confirmingUpdate()).toBe('mine');
      expect(service.updateDeciding()).toBe(false);
      expect(waiting.postMessage).not.toHaveBeenCalled();
    });

    it('after confirming only for another tab, asks again if this tab got unsaved text while it waited for writes', async () => {
      stubLocks(2);
      otherTab(() => true);
      const { service, waiting } = setupWaiting(false);
      await flush();
      stubReload();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

      await service.applyUpdate();
      expect(service.confirmingUpdate()).toBe('other-tab');
      // Um envio sai depois de o diálogo abrir; a confirmação espera por ele.
      const end = TestBed.inject(UnsavedWork).beginRequest();
      const confirmed = service.confirmUpdate();
      await vi.advanceTimersByTimeAsync(300);
      busy = true;
      end();
      await vi.advanceTimersByTimeAsync(200);
      await confirmed;

      expect(service.confirmingUpdate()).toBe('mine');
      expect(waiting.postMessage).not.toHaveBeenCalled();
    });

    it('keeps the button on "Atualizando…" through the whole decision, with no full-page skeleton and no flicker', async () => {
      stubLocks(2);
      otherTab(() => false);
      const { service } = setupWaiting();
      await flush();
      stubReload();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const end = TestBed.inject(UnsavedWork).beginRequest();
      const states: string[] = [];
      const look = () =>
        states.push(
          `${service.updateDeciding() || service.applyingUpdate() ? 'busy' : 'idle'}/${service.showSkeleton() ? 'skeleton' : 'none'}`,
        );

      const decided = service.applyUpdate();
      look();
      await vi.advanceTimersByTimeAsync(300);
      look();
      end();
      await vi.advanceTimersByTimeAsync(200);
      look();
      await vi.advanceTimersByTimeAsync(OTHER_TABS_ANSWER_TIMEOUT_MS);
      await decided;
      look();

      // Do toque até a troca começar o botão nunca volta a "Atualizar"; o esqueleto só vem com a troca de verdade.
      expect(states.slice(0, 3)).toEqual(['busy/none', 'busy/none', 'busy/none']);
      expect(states[3]).toBe('busy/skeleton');
    });

    describe('when a navigation fails while the reload is deferred', () => {
      it('does not say "save or discard" when only a write is in flight, and reloads once it finishes', async () => {
        const { service } = setupWaiting(false);
        await flush();
        const { assign, reload } = stubAssign();
        const end = TestBed.inject(UnsavedWork).beginRequest();

        expect(service.recoverFromStaleShell('/treino/rotinas')).toBe(true);
        await flush();
        expect(service.navigationBlocked()).toBe(false);
        expect(reload).not.toHaveBeenCalled();

        // Nenhuma outra tentativa de navegar: a própria volta da escrita dispara a recarga adiada.
        end();
        await flush();
        // A recarga vai direto à rota que falhou, como se a pessoa tivesse tentado de novo.
        expect(assign).toHaveBeenCalledWith('/treino/rotinas');
        expect(reload).not.toHaveBeenCalled();
      });

      it('does not pile up waits when several navigations fail during the same write', async () => {
        const { service } = setupWaiting(false);
        await flush();
        const reload = stubReload();
        const end = TestBed.inject(UnsavedWork).beginRequest();

        service.recoverFromStaleShell();
        await flush();
        service.recoverFromStaleShell();
        await flush();
        end();
        await flush();
        expect(reload).toHaveBeenCalledTimes(1);
      });

      it('says so instead of swallowing it, and clears the message once a navigation works again', async () => {
        const { service } = setupWaiting(true);
        await flush();
        stubReload();

        expect(service.recoverFromStaleShell('/treino/rotinas')).toBe(true);
        await flush();
        expect(service.navigationBlocked()).toBe(true);
        expect(service.updateReady()).toBe(true);

        navigated();
        await flush();
        expect(service.navigationBlocked()).toBe(false);

        // A pessoa tenta outra rota que também some: o aviso volta.
        service.recoverFromStaleShell('/treino/exercicios');
        await flush();
        expect(service.navigationBlocked()).toBe(true);
      });

      it('shows nothing of the sort when the tab is clean and just reloads', async () => {
        const { service } = setupWaiting(false);
        await flush();
        const reload = stubReload();

        service.recoverFromStaleShell();
        await flush();

        expect(reload).toHaveBeenCalledTimes(1);
        expect(service.mandatoryReload()).toBe(false);
        expect(service.navigationBlocked()).toBe(false);
      });

      it('marks a deferred stale-shell reload as mandatory and clears it as soon as it is safe to reload', async () => {
        const { service } = setupWaiting(true);
        await flush();
        const reload = stubReload();

        expect(service.recoverFromStaleShell('/treino/rotinas')).toBe(true);
        await flush();
        expect(service.updateReady()).toBe(true);
        expect(service.mandatoryReload()).toBe(true);
        expect(service.reloadHeldByTabs()).toBe(false);
        expect(reload).not.toHaveBeenCalled();

        busy = false;
        navigated();
        await flush();
        expect(reload).toHaveBeenCalledTimes(1);
        expect(service.mandatoryReload()).toBe(false);
      });
    });

    it('shows the notice, without reloading again, when a second worker change comes inside the guard window', async () => {
      const { container, service } = setupWaiting(false);
      await flush();
      const reload = stubReload();
      container.dispatchEvent(new Event('controllerchange'));
      await flush();
      expect(reload).toHaveBeenCalledTimes(1);
      service.updateReady.set(false);
      // A página de verdade teria sido trocada; aqui a mesma instância segue viva para a segunda troca.
      Object.assign(service['pageReload'], { reloading: false });

      container.dispatchEvent(new Event('controllerchange'));
      await flush();
      expect(reload).toHaveBeenCalledTimes(1);
      expect(service.updateReady()).toBe(true);
    });
  });
});
