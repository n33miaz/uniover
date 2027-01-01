import { UPDATE_ACTIVATE_TIMEOUT_MS, UPDATE_CACHE_CLEAR_TIMEOUT_MS } from './pwa-update.service';
import { SHELL_QUERY_TIMEOUT_MS } from './sw-shell';
import {
  settle,
  setup,
  stubReload,
  takeOver,
  useAutoApplyFakes,
} from './pwa-update.auto-apply-test-kit';

const ACTIVATE_WAIT_OVER_MS =
  UPDATE_ACTIVATE_TIMEOUT_MS + SHELL_QUERY_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS;

describe('PwaUpdateService: troca automática do worker', () => {
  useAutoApplyFakes();

  /**
   * A abertura pela rede traz a página já na versão do worker que espera (ela roda sob o worker antigo até a troca): quando o
   * worker novo assume, recarregar só repetiria a mesma página.
   */
  describe('a página que já abriu na versão nova', () => {
    let script: HTMLScriptElement;

    beforeEach(() => {
      // Os scripts de módulo do HTML são lidos quando o serviço nasce: entram antes do `setup`.
      script = document.createElement('script');
      script.type = 'module';
      script.src = '/main-NEW12345.js';
      document.head.append(script);
    });

    afterEach(() => script.remove());

    async function swapUntouched(servesShell: boolean | null) {
      const reload = stubReload();
      const made = setup();
      made.waiting.servesShell = servesShell;
      await settle();
      expect(made.waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
      made.container.controller = made.waiting;
      await takeOver(made.container);
      return { ...made, reload };
    }

    it('swaps the worker without a second reload when the new worker serves this page', async () => {
      const { reload, waiting, service } = await swapUntouched(true);
      expect(waiting.shellAsked).toHaveBeenCalledWith({
        type: 'SERVES_SHELL',
        scripts: ['/main-NEW12345.js'],
      });
      expect(reload).not.toHaveBeenCalled();
      expect(service.updateReady()).toBe(false);
      expect(service.showSkeleton()).toBe(false);
      expect(service.mandatoryReload()).toBe(false);
    });

    it('still reloads once when the new worker is another version', async () => {
      const { reload } = await swapUntouched(false);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('reloads once when the new worker does not answer in time (an older worker that does not know the question)', async () => {
      vi.useFakeTimers();
      const reload = stubReload();
      const made = setup();
      await vi.advanceTimersByTimeAsync(0);
      expect(made.waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
      made.container.controller = made.waiting;
      made.container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(SHELL_QUERY_TIMEOUT_MS - 1);
      expect(reload).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(UPDATE_CACHE_CLEAR_TIMEOUT_MS);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('reloads through the fallback when the worker that did not take over does not say it serves this page', async () => {
      vi.useFakeTimers();
      const reload = stubReload();
      const made = setup();
      Object.defineProperty(window, 'fetch', {
        value: vi.fn().mockResolvedValue({ ok: true }),
        configurable: true,
      });
      await vi.advanceTimersByTimeAsync(ACTIVATE_WAIT_OVER_MS);
      expect(made.waiting.shellAsked).toHaveBeenCalledTimes(1);
      expect(made.registration.unregister).toHaveBeenCalledTimes(1);
      expect(reload).toHaveBeenCalledTimes(1);
    });
  });
});
