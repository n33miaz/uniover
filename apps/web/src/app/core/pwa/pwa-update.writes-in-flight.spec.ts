import { TestBed } from '@angular/core/testing';
import {
  PWA_ENABLED,
  PwaUpdateService,
  SHOW_UPDATE_NOTICE,
  TAB_LOCK_NAME,
  UPDATE_WRITES_WAIT_MS,
} from './pwa-update.service';
import { installFakeBroadcastChannel } from './tab-busy-test-kit';
import { UnsavedWork } from './unsaved-work';

class FakeWorker extends EventTarget {
  state = 'installing';
  postMessage = vi.fn();
}

class FakeRegistration extends EventTarget {
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
  update = vi.fn().mockResolvedValue(undefined);
  unregister = vi.fn().mockResolvedValue(true);
}

/** O toque decide em passos assíncronos (escritas, abas): espera a decisão terminar. */
async function tap(service: PwaUpdateService): Promise<void> {
  await service.applyUpdate();
}

const flush = () => new Promise((resolve) => setTimeout(resolve));

describe('PwaUpdateService', () => {
  afterEach(() => {
    Reflect.deleteProperty(window.navigator, 'serviceWorker');
    Reflect.deleteProperty(window.navigator, 'locks');
    sessionStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('the tap and the other tabs', () => {
    let restoreChannel: () => void;
    let busy = false;

    beforeEach(() => {
      restoreChannel = installFakeBroadcastChannel();
    });

    afterEach(() => restoreChannel());

    function stubReload() {
      const reload = vi.fn();
      vi.spyOn(window, 'location', 'get').mockReturnValue({
        ...window.location,
        reload,
      } as Location);
      return reload;
    }

    /** Uma aba só, com um worker novo esperando. */
    function setupWaiting(initialBusy = false) {
      busy = initialBusy;
      const registration = new FakeRegistration();
      const container = Object.assign(new EventTarget(), {
        controller: {},
        register: vi.fn().mockResolvedValue(registration),
      });
      Object.defineProperty(window.navigator, 'serviceWorker', {
        value: container,
        configurable: true,
      });
      Object.defineProperty(window.navigator, 'locks', {
        value: {
          request: vi.fn().mockResolvedValue(undefined),
          query: vi.fn().mockResolvedValue({ held: [{ name: TAB_LOCK_NAME }], pending: [] }),
        },
        configurable: true,
      });
      TestBed.configureTestingModule({
        providers: [
          { provide: PWA_ENABLED, useValue: true },
          { provide: SHOW_UPDATE_NOTICE, useValue: true },
        ],
      });
      const service = TestBed.inject(PwaUpdateService);
      service.start();
      TestBed.inject(UnsavedWork).register(() => busy);
      const waiting = new FakeWorker();
      registration.waiting = waiting;
      return { service, waiting };
    }

    describe('writes in flight', () => {
      function fakeClock() {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      }

      it('waits for them to finish instead of asking, and shows the update in progress meanwhile', async () => {
        const { service, waiting } = setupWaiting();
        await flush();
        stubReload();
        fakeClock();
        const end = TestBed.inject(UnsavedWork).beginRequest();

        const decided = service.applyUpdate();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(service.confirmingUpdate()).toBeNull();
        expect(service.updateDeciding()).toBe(true);
        expect(service.showSkeleton()).toBe(false);
        expect(waiting.postMessage).not.toHaveBeenCalled();

        end();
        await vi.advanceTimersByTimeAsync(200);
        await decided;
        expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
      });

      it('does not wait forever: after about 5 s it goes on', async () => {
        const { service, waiting } = setupWaiting();
        await flush();
        stubReload();
        fakeClock();
        TestBed.inject(UnsavedWork).beginRequest();

        const decided = service.applyUpdate();
        await vi.advanceTimersByTimeAsync(UPDATE_WRITES_WAIT_MS - 200);
        expect(waiting.postMessage).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(400);
        await decided;
        expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
      });

      it('asks again if the wait brought unsaved text back (a save that failed)', async () => {
        const { service, waiting } = setupWaiting(false);
        await flush();
        stubReload();
        fakeClock();
        const end = TestBed.inject(UnsavedWork).beginRequest();

        const decided = service.applyUpdate();
        await vi.advanceTimersByTimeAsync(300);
        // O pedido terminou com erro e o editor voltou a ficar sujo.
        busy = true;
        end();
        await vi.advanceTimersByTimeAsync(200);
        await decided;

        expect(service.confirmingUpdate()).toBe('mine');
        expect(service.updateDeciding()).toBe(false);
        expect(waiting.postMessage).not.toHaveBeenCalled();
      });

      it('after the person accepted losing one dirty editor, a different editor that turns dirty during the wait asks again', async () => {
        const { service, waiting } = setupWaiting(true);
        await flush();
        stubReload();
        fakeClock();

        await service.applyUpdate();
        expect(service.confirmingUpdate()).toBe('mine');
        const end = TestBed.inject(UnsavedWork).beginRequest();
        let another = false;
        TestBed.inject(UnsavedWork).register(() => another, 'form');
        const confirmed = service.confirmUpdate();
        await vi.advanceTimersByTimeAsync(300);
        another = true;
        end();
        await vi.advanceTimersByTimeAsync(200);
        await confirmed;

        expect(service.confirmingUpdate()).toBe('mine');
        expect(service.updateDeciding()).toBe(false);
        expect(waiting.postMessage).not.toHaveBeenCalled();
      });

      it('still asks when there is typed text, and that comes before waiting for writes', async () => {
        const { service } = setupWaiting(true);
        await flush();
        TestBed.inject(UnsavedWork).beginRequest();

        await tap(service);
        expect(service.confirmingUpdate()).toBe('mine');
      });

      it('also waits for them after the person confirmed losing the typed text', async () => {
        const { service, waiting } = setupWaiting(true);
        await flush();
        stubReload();
        fakeClock();
        const end = TestBed.inject(UnsavedWork).beginRequest();

        await service.applyUpdate();
        expect(service.confirmingUpdate()).toBe('mine');
        const confirmed = service.confirmUpdate();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(service.confirmingUpdate()).toBeNull();
        expect(service.updateDeciding()).toBe(true);
        expect(waiting.postMessage).not.toHaveBeenCalled();

        end();
        await vi.advanceTimersByTimeAsync(200);
        await confirmed;
        expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
      });
    });
  });
});
