import { AUTO_APPLY_IDLE_MS } from './pwa-update.service';
import { OTHER_TABS_ANSWER_TIMEOUT_MS, askOtherTabsInUse } from './tab-busy';
import { setup, useAutoApplyFakes } from './pwa-update.auto-apply-test-kit';
import { installFakeBroadcastChannel } from './tab-busy-test-kit';

describe('PwaUpdateService: troca automática do worker', () => {
  useAutoApplyFakes();

  it('answers busy to an automatic swap from another window while this visible window is in use, and free once idle or hidden', async () => {
    const restoreChannel = installFakeBroadcastChannel();
    try {
      vi.useFakeTimers();
      // Com o aviso ligado esta janela não troca sozinha, só responde.
      setup({ notice: true });
      await vi.advanceTimersByTimeAsync(0);
      // Um botão do controle remoto, sem comando em voo: nada a salvar, mas a pessoa está usando esta janela.
      window.dispatchEvent(new Event('pointerdown'));
      const inUse = askOtherTabsInUse(window, 1, OTHER_TABS_ANSWER_TIMEOUT_MS, 'tab-hidden');
      await vi.advanceTimersByTimeAsync(0);
      expect(await inUse).toBe(true);

      await vi.advanceTimersByTimeAsync(AUTO_APPLY_IDLE_MS);
      const idle = askOtherTabsInUse(window, 1, OTHER_TABS_ANSWER_TIMEOUT_MS, 'tab-hidden');
      await vi.advanceTimersByTimeAsync(0);
      expect(await idle).toBe(false);

      window.dispatchEvent(new Event('keydown'));
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      const hidden = askOtherTabsInUse(window, 1, OTHER_TABS_ANSWER_TIMEOUT_MS, 'tab-hidden');
      await vi.advanceTimersByTimeAsync(0);
      expect(await hidden).toBe(false);
    } finally {
      restoreChannel();
    }
  });
});
