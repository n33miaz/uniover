import {
  AUTO_APPLY_GUARD_MS,
  AUTO_APPLY_IDLE_MS,
  AUTO_APPLY_RETRY_MS,
  TAB_LOCK_NAME,
  UPDATE_ACTIVATE_TIMEOUT_MS,
  UPDATE_CACHE_CLEAR_TIMEOUT_MS,
} from './pwa-update.service';
import { LIST_CLIENTS_TIMEOUT_MS } from './sw-clients';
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

  describe('com o padrão (automático, sem aviso)', () => {
    let restoreChannel: () => void;
    const stops: (() => void)[] = [];

    beforeEach(() => {
      restoreChannel = installFakeBroadcastChannel();
    });

    afterEach(() => {
      for (const stop of stops.splice(0)) stop();
      restoreChannel();
    });

    it('swaps the moment the new worker arrives, with the tab visible and no navigation, and shows no notice', async () => {
      stubReload();
      const { waiting, service } = setup();
      await settle();
      expect(waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
      expect(service.noticeVisible()).toBe(false);
    });

    it('swaps with another app window open that says it is free', async () => {
      stops.push(answerTabBusyQueries(window, () => false, 'tab-b'));
      stubReload();
      const { waiting, service } = setup();
      waiting.windows = 2;
      stubLocks(2);
      await settle();
      expect(waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
      expect(service.noticeVisible()).toBe(false);
    });

    it('swaps when another window stays silent (frozen in the background), once the short wait ends', async () => {
      stubReload();
      const { waiting } = setup();
      waiting.windows = 3;
      stubLocks(3);
      await settle();
      expect(waiting.skips).not.toHaveBeenCalled();
      await new Promise((resolve) => setTimeout(resolve, OTHER_TABS_ANSWER_TIMEOUT_MS + 200));
      await settle();
      expect(waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    });

    it('holds the swap, without any notice, while another window has work in progress', async () => {
      stops.push(answerTabBusyQueries(window, (strict) => strict, 'tab-b'));
      stubReload();
      const { waiting, service } = setup();
      waiting.windows = 2;
      stubLocks(2);
      await settle();
      expect(waiting.skips).not.toHaveBeenCalled();
      expect(service.updateReady()).toBe(true);
      expect(service.noticeVisible()).toBe(false);
    });

    it('still asks the other windows when neither the worker nor the locks can count them', async () => {
      stops.push(answerTabBusyQueries(window, (strict) => strict, 'tab-b'));
      const { waiting } = setup();
      waiting.windows = null;
      Reflect.deleteProperty(window.navigator, 'locks');
      await new Promise((resolve) => setTimeout(resolve, LIST_CLIENTS_TIMEOUT_MS + 200));
      expect(waiting.asked).toHaveBeenCalled();
      expect(waiting.skips).not.toHaveBeenCalled();
    });

    it('tries again by itself after an automatic swap that did not finish (there is no button to tap)', async () => {
      stops.push(answerTabBusyQueries(window, () => false, 'tab-b'));
      const reload = stubReload();
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      const made = setup();
      // Outra janela aberta e livre: a troca segue, mas o worker novo não assume e o registro não pode ser desfeito.
      made.waiting.windows = 2;
      stubLocks(2);
      await vi.advanceTimersByTimeAsync(
        OTHER_TABS_ANSWER_TIMEOUT_MS + UPDATE_ACTIVATE_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS,
      );
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      expect(made.service.updateError()).toBe(true);
      expect(made.service.noticeVisible()).toBe(false);
      expect(reload).not.toHaveBeenCalled();

      // Dentro da janela de guarda nada se repete; passada ela, a troca é pedida de novo sem toque.
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS / 2);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(
        AUTO_APPLY_GUARD_MS / 2 + AUTO_APPLY_RETRY_MS * 2 + OTHER_TABS_ANSWER_TIMEOUT_MS,
      );
      expect(made.waiting.skips).toHaveBeenCalledTimes(2);
    });

    it('keeps the screen as it is, with no skeleton, while an automatic swap waits for the worker and after it fails', async () => {
      stops.push(answerTabBusyQueries(window, () => false, 'tab-b'));
      stubReload();
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      const made = setup();
      made.waiting.windows = 2;
      stubLocks(2);
      await vi.advanceTimersByTimeAsync(OTHER_TABS_ANSWER_TIMEOUT_MS + 100);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      expect(made.service.showSkeleton()).toBe(false);
      await vi.advanceTimersByTimeAsync(UPDATE_ACTIVATE_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS);
      expect(made.service.updateError()).toBe(true);
      expect(made.service.showSkeleton()).toBe(false);
    });

    it('covers the screen with the skeleton only once the new worker took over, right before the reload', async () => {
      const reload = stubReload();
      const made = setup();
      await settle();
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      expect(made.service.showSkeleton()).toBe(false);
      await takeOver(made.container);
      expect(made.service.showSkeleton()).toBe(true);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('holds the reload when the person types while the new worker is taking over, and reloads once the screen is clean', async () => {
      const reload = stubReload();
      let dirty = false;
      const made = setup();
      made.unsaved.register(() => dirty);
      await settle();
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      // A tela segue usável enquanto o worker novo não assume: a pessoa começa a digitar.
      dirty = true;
      await takeOver(made.container);
      expect(reload).not.toHaveBeenCalled();
      expect(made.service.showSkeleton()).toBe(false);

      dirty = false;
      navigate();
      await settle();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('keeps the old worker and its offline files when the person types while a swap that does not take waits', async () => {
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
      await vi.advanceTimersByTimeAsync(100);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      // O worker novo não assume; enquanto isso a pessoa começa a digitar.
      dirty = true;
      await vi.advanceTimersByTimeAsync(
        UPDATE_ACTIVATE_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS * 4,
      );
      expect(made.registration.unregister).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
      expect(made.service.showSkeleton()).toBe(false);
    });

    it('holds the reload while the person scrolls during the swap, and reloads by itself once the screen is idle', async () => {
      const reload = stubReload();
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      const made = setup();
      await vi.advanceTimersByTimeAsync(100);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      window.dispatchEvent(new Event('scroll'));
      made.container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_IDLE_MS - AUTO_APPLY_RETRY_MS);
      expect(reload).not.toHaveBeenCalled();
      expect(made.service.showSkeleton()).toBe(false);

      // Still reading: every scroll starts the idle wait again.
      window.dispatchEvent(new Event('scroll'));
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_IDLE_MS - 1_000);
      expect(reload).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS + 1_000);
      expect(reload).toHaveBeenCalledTimes(1);
    });
  });
});
