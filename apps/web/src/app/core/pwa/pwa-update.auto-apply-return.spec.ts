import { LAST_RELOAD_KEY } from './pwa-update.service';
import {
  flush,
  settle,
  setup,
  stubReload,
  useAutoApplyFakes,
} from './pwa-update.auto-apply-test-kit';
import { UnsavedWork } from './unsaved-work';

describe('PwaUpdateService: troca automática do worker', () => {
  useAutoApplyFakes();

  describe('a página aberta mais velha que a do servidor', () => {
    let script: HTMLScriptElement;

    beforeEach(() => {
      script = document.createElement('script');
      script.type = 'module';
      script.src = '/main-OLD12345.js';
      document.head.append(script);
    });

    afterEach(() => script.remove());

    /** O app aberto antes do deploy, sem worker novo; `served` é o script da página que o servidor entrega na volta. */
    async function comeBack(served: string, meanwhile?: (unsaved: UnsavedWork) => void) {
      const page = (name: string) =>
        new Response(`<script src="${name}" type="module"></script>`, { status: 200 });
      let answer = () => page('main-OLD12345.js');
      const fetchSpy = vi.fn().mockImplementation(async () => answer());
      Object.defineProperty(window, 'fetch', { value: fetchSpy, configurable: true });
      const { unsaved } = setup({ waiting: false });
      await settle();
      const reload = stubReload();
      answer = () => page(served);
      document.dispatchEvent(new Event('visibilitychange'));
      meanwhile?.(unsaved);
      await settle();
      return { reload, fetchSpy };
    }

    it('reloads on return to the app, before any new worker is installed', async () => {
      const { reload } = await comeBack('main-NEW12345.js');
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('stays when the server still delivers the same page', async () => {
      const { reload, fetchSpy } = await comeBack('main-OLD12345.js');
      expect(fetchSpy).toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
    });

    it('reloads even while the person touches the screen', async () => {
      const { reload } = await comeBack('main-NEW12345.js', () =>
        window.dispatchEvent(new Event('pointerdown')),
      );
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('does not reload twice inside the guard window', async () => {
      sessionStorage.setItem(LAST_RELOAD_KEY, String(Date.now()));
      const { reload } = await comeBack('main-NEW12345.js');
      expect(reload).not.toHaveBeenCalled();
    });
  });

  describe('a quick return to a held page', () => {
    /** The app goes to the background and comes back, with no time passing for any timer. */
    async function leaveAndReturn(meanwhile: () => void) {
      const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      await settle();
      meanwhile();
      state.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      await settle();
    }

    async function heldByWork() {
      const made = setup({ waiting: false, active: true });
      const release = made.unsaved.register(() => true);
      await settle();
      made.registration.waiting = made.waiting;
      return { ...made, release };
    }

    it('swaps the waiting worker on return, once nothing holds it', async () => {
      const made = await heldByWork();
      await leaveAndReturn(made.release);
      expect(made.waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    });

    it('keeps holding the waiting worker on return while the work goes on', async () => {
      const made = await heldByWork();
      await leaveAndReturn(() => undefined);
      expect(made.waiting.skips).not.toHaveBeenCalled();
    });

    it('searches again on return, inside the minimum interval', async () => {
      const made = setup({ waiting: false, active: true });
      made.unsaved.register(() => true);
      await settle();
      made.registration.update.mockClear();
      await leaveAndReturn(() => undefined);
      expect(made.registration.update).toHaveBeenCalledTimes(1);
    });
  });
});
