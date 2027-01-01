import {
  AUTO_APPLY_RETRY_MS,
  UPDATE_ACTIVATE_TIMEOUT_MS,
  UPDATE_CACHE_CLEAR_TIMEOUT_MS,
} from './pwa-update.service';
import { OTHER_TABS_ANSWER_TIMEOUT_MS, answerTabBusyQueries } from './tab-busy';
import {
  navigate,
  settle,
  setup,
  stubLocks,
  stubReload,
  takeOver,
  useAutoApplyFakes,
} from './pwa-update.auto-apply-test-kit';
import { installFakeBroadcastChannel } from './tab-busy-test-kit';

describe('PwaUpdateService: troca automática do worker', () => {
  useAutoApplyFakes();

  let restoreChannel: () => void;
  const stops: (() => void)[] = [];

  beforeEach(() => {
    restoreChannel = installFakeBroadcastChannel();
  });

  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    restoreChannel();
  });

  describe('a navigation that fails while the swap is under way', () => {
    function stubLocation() {
      const assign = vi.fn();
      const reload = vi.fn();
      vi.spyOn(window, 'location', 'get').mockReturnValue({
        ...window.location,
        pathname: '/tv/',
        search: '',
        hash: '',
        reload,
        assign,
      } as Location);
      return { assign, reload };
    }

    it('opens the requested screen when the swap reloads the page', async () => {
      const { assign, reload } = stubLocation();
      const made = setup();
      await settle();
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      // The tap that asked for the screen is not a reason to hold the reload that opens it.
      window.dispatchEvent(new Event('pointerdown'));
      expect(made.service.recoverFromStaleShell('/ajustes')).toBe(true);
      // The rejected navigation also reaches the global error handler, which knows no address.
      expect(made.service.recoverFromStaleShell()).toBe(true);
      await takeOver(made.container);
      expect(assign).toHaveBeenCalledExactlyOnceWith('/ajustes');
      expect(reload).not.toHaveBeenCalled();
    });

    it('opens the requested screen when the swap ends without taking over', async () => {
      const { assign } = stubLocation();
      stops.push(answerTabBusyQueries(window, () => false, 'tab-b'));
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      const made = setup();
      made.waiting.windows = 2;
      stubLocks(2);
      await vi.advanceTimersByTimeAsync(OTHER_TABS_ANSWER_TIMEOUT_MS + 100);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      expect(made.service.recoverFromStaleShell('/ajustes')).toBe(true);
      await vi.advanceTimersByTimeAsync(UPDATE_ACTIVATE_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS);
      expect(assign).toHaveBeenCalledExactlyOnceWith('/ajustes');
    });

    it('says the navigation waits when work started during the swap, and opens it once the work ends', async () => {
      const { assign } = stubLocation();
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      const made = setup();
      let working = false;
      made.unsaved.register(() => working, 'live');
      await vi.advanceTimersByTimeAsync(100);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      made.service.recoverFromStaleShell('/ajustes');
      working = true;
      made.container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(100);
      expect(assign).not.toHaveBeenCalled();
      expect(made.service.navigationHeld()).toBe(true);
      working = false;
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS * 2);
      expect(assign).toHaveBeenCalledExactlyOnceWith('/ajustes');
    });

    it('forgets the failed navigation when the person goes elsewhere before the swap ends', async () => {
      const { assign, reload } = stubLocation();
      const made = setup();
      await settle();
      made.service.recoverFromStaleShell('/ajustes');
      navigate();
      await takeOver(made.container);
      expect(assign).not.toHaveBeenCalled();
      expect(reload).toHaveBeenCalledTimes(1);
    });
  });

  it('registers the worker again when the person types right after the old one was dropped, so the app still opens offline', async () => {
    const reload = stubReload();
    Object.defineProperty(window, 'fetch', {
      value: vi.fn().mockResolvedValue({ ok: true }),
      configurable: true,
    });
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    let dirty = false;
    const made = setup();
    made.unsaved.register(() => dirty);
    // O registro sai e, logo depois, a pessoa começa a digitar.
    made.registration.unregister.mockImplementation(() => {
      dirty = true;
      return Promise.resolve(true);
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(made.container.register).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(
      UPDATE_ACTIVATE_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS * 4,
    );
    expect(made.registration.unregister).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    expect(made.container.register).toHaveBeenCalledTimes(2);
  });

  it('does not swap when the screen was used while the other windows were being asked', async () => {
    // A outra janela responde "livre", mas enquanto a pergunta corre a pessoa toca na tela.
    stops.push(
      answerTabBusyQueries(
        window,
        () => {
          window.dispatchEvent(new Event('pointerdown'));
          return false;
        },
        'tab-b',
      ),
    );
    stubReload();
    const { waiting } = setup();
    waiting.windows = 2;
    stubLocks(2);
    await settle();
    expect(waiting.skips).not.toHaveBeenCalled();
  });
});
