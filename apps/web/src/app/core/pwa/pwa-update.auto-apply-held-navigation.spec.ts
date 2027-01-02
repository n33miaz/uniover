import { HELD_NAVIGATION_RESUME_MS, AUTO_APPLY_RETRY_MS } from './pwa-update.service';
import {
  flush,
  navigate,
  settle,
  setup,
  stubReload,
  useAutoApplyFakes,
} from './pwa-update.auto-apply-test-kit';

describe('PwaUpdateService: troca automática do worker', () => {
  useAutoApplyFakes();

  describe('o aviso quando a navegação não acontece', () => {
    it('says the new version waits when only a session or the queue is in use (nothing to save)', async () => {
      const { service, unsaved } = setup({ waiting: false });
      await flush();
      stubReload();
      let inUse = true;
      unsaved.register(() => inUse, 'session');

      // Um pedaço de código que sumiu com o treino aberto: a recarga espera e o aviso diz por quê.
      expect(service.recoverFromStaleShell('/treino/hoje')).toBe(true);
      await settle();
      expect(service.updateReady()).toBe(true);
      expect(service.navigationHeld()).toBe(true);
      expect(service.navigationBlocked()).toBe(false);

      // O toque não pergunta nada por causa do treino: ele fica gravado no aparelho.
      expect(unsaved.needsConfirmation()).toBe(false);

      inUse = false;
      navigate();
      await settle();
      expect(service.navigationHeld()).toBe(false);
    });

    it.each(['secret', 'live'] as const)(
      'holds the reload, with no notice, while %s work is on screen (automatic default)',
      async (reason) => {
        const { service, unsaved } = setup({ waiting: false });
        await flush();
        const reload = stubReload();
        unsaved.register(() => true, reason);
        expect(service.recoverFromStaleShell('/ajustes')).toBe(true);
        await settle();
        expect(service.navigationHeld()).toBe(true);
        expect(service.navigationBlocked()).toBe(false);
        expect(service.noticeVisible()).toBe(false);
        expect(reload).not.toHaveBeenCalled();
      },
    );

    it('shows no notice for a navigation held by a dirty editor either (automatic default)', async () => {
      const { service, unsaved } = setup({ waiting: false });
      await flush();
      unsaved.register(() => true);
      expect(service.recoverFromStaleShell('/ajustes')).toBe(true);
      await settle();
      expect(service.navigationBlocked()).toBe(true);
      expect(service.noticeVisible()).toBe(false);
    });

    it('shows no notice while work in progress holds a waiting worker, and swaps once it ends', async () => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      stubReload();
      let working = true;
      const made = setup();
      made.unsaved.register(() => working, 'live');
      await vi.advanceTimersByTimeAsync(0);
      expect(made.service.updateReady()).toBe(true);
      expect(made.service.noticeVisible()).toBe(false);

      await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS + 100);
      expect(made.waiting.skips).not.toHaveBeenCalled();
      expect(made.service.noticeVisible()).toBe(false);

      working = false;
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS * 2);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      expect(made.service.noticeVisible()).toBe(false);
    });

    it.each([
      ['work in use', 'live'],
      ['a dirty editor', 'form'],
    ] as const)(
      'opens the held screen by itself once %s ends, with no new tap',
      async (_label, reason) => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        const { service, unsaved } = setup({ waiting: false });
        await vi.advanceTimersByTimeAsync(0);
        const assign = vi.fn();
        vi.spyOn(window, 'location', 'get').mockReturnValue({
          ...window.location,
          reload: vi.fn(),
          assign,
        } as Location);
        let working = true;
        unsaved.register(() => working, reason);
        expect(service.recoverFromStaleShell('/ajustes')).toBe(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(service.navigationHeld() || service.navigationBlocked()).toBe(true);

        // Enquanto o trabalho dura, nada recarrega; quando acaba, a tela pedida abre sozinha.
        await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS * 3);
        expect(assign).not.toHaveBeenCalled();
        working = false;
        await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS * 2);
        expect(assign).toHaveBeenCalledTimes(1);
        expect(assign.mock.calls[0][0]).toContain('/ajustes');
      },
    );

    it('reloads in place instead of jumping to a screen tapped long ago once the work ends', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const { service, unsaved } = setup({ waiting: false });
      await vi.advanceTimersByTimeAsync(0);
      const assign = vi.fn();
      const reload = vi.fn();
      vi.spyOn(window, 'location', 'get').mockReturnValue({
        ...window.location,
        pathname: '/tv',
        search: '',
        hash: '',
        reload,
        assign,
      } as Location);
      let working = true;
      unsaved.register(() => working, 'live');
      expect(service.recoverFromStaleShell('/ajustes')).toBe(true);
      await vi.advanceTimersByTimeAsync(HELD_NAVIGATION_RESUME_MS);
      expect(assign).not.toHaveBeenCalled();
      working = false;
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS * 2);
      expect(assign.mock.calls.flat()).not.toContain('/ajustes');
      expect(reload.mock.calls.length + assign.mock.calls.length).toBe(1);
    });

    it('keeps asking to save or discard when there is a dirty editor, not the held notice', async () => {
      const { service, unsaved } = setup({ waiting: false });
      await flush();
      unsaved.register(() => true);
      expect(service.recoverFromStaleShell('/treino/hoje')).toBe(true);
      await settle();
      expect(service.navigationBlocked()).toBe(true);
      expect(service.navigationHeld()).toBe(false);
    });
  });
});
