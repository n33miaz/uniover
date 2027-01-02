import { TestBed } from '@angular/core/testing';
import { TvAdbPermission } from '../../data/tv-adb-permission';
import { TvLivreStore } from './livre-store';
import { createLivreStore, failure, makeLivreFakes, settle, view } from './livre-store-test-kit';
import { DEFAULT_LIVRE_CONFIG, TvLivreView } from './livre-types';

describe('TvLivreStore', () => {
  const calls: string[] = [];
  const fakes = makeLivreFakes();
  const { api, tvApi } = fakes;
  let store: TvLivreStore;

  beforeEach(() => {
    calls.length = 0;
    store = createLivreStore(fakes);
  });

  afterEach(() => localStorage.clear());

  async function open() {
    store.start();
    await settle();
  }

  describe('apply', () => {
    it('saves the config and only then applies it, adopting what the server answers', async () => {
      await open();
      store.setAppChosen('com.exemplo.beta', true);
      store.setColors('#0f2b46', '#1f6f8b');
      api.saveConfig.mockImplementation(async () => {
        calls.push('save');
        return view({ config: { ...DEFAULT_LIVRE_CONFIG } });
      });
      api.apply.mockImplementation(async () => {
        calls.push('apply');
        return view({ revision: 5 });
      });
      expect(await store.apply()).toBe(true);
      expect(calls).toEqual(['save', 'apply']);
      const sent = api.saveConfig.mock.calls[0][0];
      expect(sent.apps).toEqual({
        mode: 'listed',
        items: ['com.exemplo.beta'],
        hidden: [],
        showFactory: false,
      });
      expect(sent.wallpaper.colors).toEqual(['#0f2b46', '#1f6f8b']);
      expect(store.view()?.revision).toBe(5);
      expect(store.notice()).toEqual({ kind: 'ok', text: 'Aplicado na TV.' });
      expect(store.busy()).toBeNull();
    });

    it('does not apply when saving fails, and says why in a short sentence', async () => {
      await open();
      api.saveConfig.mockRejectedValue(failure(400));
      expect(await store.apply()).toBe(false);
      expect(api.apply).not.toHaveBeenCalled();
      expect(store.notice()?.kind).toBe('error');
      expect(store.busy()).toBeNull();
    });

    it('tells that it was saved when only applying fails, with the code of the agent translated', async () => {
      await open();
      api.saveConfig.mockResolvedValue(view());
      api.apply.mockRejectedValue(failure(502, { agentError: 'push_failed' }));
      expect(await store.apply()).toBe(false);
      expect(store.notice()).toEqual({
        kind: 'error',
        text: 'Salvo, mas a TV não aplicou. Não deu para enviar os arquivos à TV.',
      });
    });

    it('does one request at a time: a second one while the first runs is ignored', async () => {
      await open();
      let release!: () => void;
      api.saveConfig.mockReturnValue(
        new Promise<TvLivreView>((resolve) => (release = () => resolve(view()))),
      );
      api.apply.mockResolvedValue(view());
      const first = store.apply();
      expect(store.busy()).toBe('apply');
      expect(await store.sleep()).toBe(false);
      expect(api.sleep).not.toHaveBeenCalled();
      release();
      expect(await first).toBe(true);
      expect(store.busy()).toBeNull();
    });
  });

  describe('install, home, restore, sleep and refresh', () => {
    it('installs and adopts the new state', async () => {
      await open();
      api.install.mockResolvedValue(view({ installed: true, version: '1.1.0' }));
      expect(await store.install()).toBe(true);
      expect(store.view()?.version).toBe('1.1.0');
      expect(store.notice()?.text).toBe('TV Livre instalado.');
    });

    it('keeps the agent notice when the update installs the newest launcher there is but the level did not rise', async () => {
      await open();
      api.install.mockResolvedValue(
        view({
          extended: true,
          launcherLevel: 1,
          notice: 'Restaurei o pacote com.tcl.tv; não o remova de novo.',
        }),
      );
      expect(await store.update()).toBe(true);
      expect(store.notice()).toEqual({
        kind: 'ok',
        text: 'Instalado o mais novo que há. O launcher novo ainda não foi publicado. Restaurei o pacote com.tcl.tv; não o remova de novo.',
      });
    });

    it('shows only the update-pending text when the agent left no notice', async () => {
      await open();
      api.install.mockResolvedValue(view({ extended: true, launcherLevel: 1 }));
      expect(await store.update()).toBe(true);
      expect(store.notice()?.text).toBe(
        'Instalado o mais novo que há. O launcher novo ainda não foi publicado.',
      );
    });

    describe('update offer', () => {
      const openWith = async (current: TvLivreView) => {
        api.get.mockResolvedValue(current);
        await open();
      };
      const launcher = (overrides: Partial<TvLivreView> = {}) =>
        view({ extended: true, launcherLevel: 2, version: '1.0.0', ...overrides });

      it.each<[string, Partial<TvLivreView>, boolean]>([
        ['the published one is newer', { publishedVersion: '1.0.1' }, true],
        ['the published one is the installed one', { publishedVersion: '1.0.0' }, false],
        ['the installed one is newer', { publishedVersion: '0.9.9' }, false],
        ['the agent told no published version', { publishedVersion: null }, false],
        ['the published version is unreadable', { publishedVersion: 'v1.2.0' }, false],
        [
          'the installed version is unreadable',
          { version: 'dev', publishedVersion: '1.2.0' },
          false,
        ],
        ['the installed version is unknown', { version: null, publishedVersion: '1.2.0' }, false],
        ['the level is old and nothing was published', { launcherLevel: 1 }, true],
        [
          'the level is old and the comparison is impossible',
          { launcherLevel: 1, version: 'dev', publishedVersion: '1.2.0' },
          true,
        ],
        [
          'the level is old but the installed one is already the published one',
          { launcherLevel: 1, publishedVersion: '1.0.0' },
          false,
        ],
        [
          'a newer one exists and the level was not read',
          { launcherLevel: null, extended: false, publishedVersion: '1.1.0' },
          true,
        ],
        ['the TV has no launcher', { installed: false, publishedVersion: '1.1.0' }, false],
      ])('when %s', async (_name, overrides, offered) => {
        await openWith(launcher(overrides));
        expect(store.updateAvailable()).toBe(offered);
        expect(api.install).not.toHaveBeenCalled();
      });

      it('goes away once the update reaches the published version', async () => {
        await openWith(launcher({ publishedVersion: '1.1.0' }));
        api.install.mockResolvedValue(launcher({ version: '1.1.0', publishedVersion: '1.1.0' }));
        expect(await store.update()).toBe(true);
        expect(store.updateAvailable()).toBe(false);
        expect(store.notice()?.text).toBe('TV Livre atualizado.');
      });

      it('does not offer the same publication again after an update that stayed behind, only a new one', async () => {
        await openWith(launcher({ publishedVersion: '1.1.0' }));
        api.install.mockResolvedValue(launcher({ publishedVersion: '1.1.0' }));
        expect(await store.update()).toBe(true);
        expect(store.notice()?.text).toContain('ainda não foi publicado');
        expect(store.updateAvailable()).toBe(false);

        api.refresh.mockResolvedValue(launcher({ publishedVersion: null, launcherLevel: 1 }));
        await store.refresh();
        expect(store.updateAvailable()).toBe(false);

        api.refresh.mockResolvedValue(launcher({ publishedVersion: '1.2.0' }));
        await store.refresh();
        expect(store.updateAvailable()).toBe(true);
      });
    });

    it('sets as home with the choice about the factory launcher', async () => {
      await open();
      api.setHome.mockResolvedValue(view({ isHome: true }));
      await store.setHome(true);
      expect(api.setHome).toHaveBeenCalledWith(true);
      expect(store.view()?.isHome).toBe(true);
    });

    it('goes back to the original, and a failure of the agent is translated', async () => {
      await open();
      api.restore.mockResolvedValue(view({ installed: false }));
      expect(await store.restore()).toBe(true);
      expect(api.restore).toHaveBeenCalledWith(true);
      expect(store.view()?.installed).toBe(false);

      api.restore.mockRejectedValue(failure(502, { agentError: 'uninstall_failed' }));
      expect(await store.restore()).toBe(false);
      expect(store.notice()?.text).toBe('Não deu para desinstalar o TV Livre.');
    });

    describe('when the ADB permission is missing', () => {
      const unauthorized = (swapped = false) =>
        failure(502, { agentError: swapped ? 'adb_device_changed' : 'adb_unauthorized' });
      let permission: TvAdbPermission;

      beforeEach(() => {
        permission = TestBed.inject(TvAdbPermission);
        permission.attach(); // a tela do TV Livre hospeda a folha
        // O agente conta que o aviso está na tela da TV (é o que faz o celular esperar o aceite).
        tvApi.state.mockResolvedValue({
          power: 'on',
          volume: 10,
          app: null,
          connection: 'hot',
          agentOnline: true,
          updatedAt: null,
          adbPermission: 'pending',
        });
      });

      afterEach(() => permission.detach());

      it('an action of the person already left the prompt on the TV: the phone waits for the accept', async () => {
        await open();
        api.install.mockRejectedValue(unauthorized());
        expect(await store.install()).toBe(false);
        await settle();
        expect(permission.waiting()).toBe(true);
        expect(permission.sheetOpen()).toBe(false);
        // A frase própria do TV Livre continua na tela.
        expect(store.notice()?.text).toContain('Sempre permitir neste computador');
      });

      it('reading the state opens the sheet that offers to ask instead', async () => {
        await open();
        api.refresh.mockRejectedValue(unauthorized());
        expect(await store.refresh()).toBe(false);
        expect(permission.sheetOpen()).toBe(true);
        expect(permission.waiting()).toBe(false);
      });

      it('another device at the address opens the sheet that offers "É a Mesma TV"', async () => {
        await open();
        api.install.mockRejectedValue(unauthorized(true));
        await store.install();
        expect(permission.sheetOpen()).toBe(true);
        expect(permission.phase()).toBe('notfound');
        expect(permission.waiting()).toBe(false);
      });

      it('other failures do not touch the permission', async () => {
        await open();
        api.install.mockRejectedValue(failure(502, { agentError: 'install_failed' }));
        await store.install();
        expect(permission.waiting()).toBe(false);
        expect(permission.needs()).toBe(false);
      });
    });

    it('sends the sleep command and says so', async () => {
      await open();
      api.sleep.mockResolvedValue(undefined);
      expect(await store.sleep()).toBe(true);
      expect(store.notice()?.text).toContain('Modo Dormir');
    });

    it('asks the agent for the state of now', async () => {
      await open();
      api.refresh.mockResolvedValue(view({ isHome: true }));
      await store.refresh();
      expect(store.view()?.isHome).toBe(true);
    });

    it('keeps the draft when a new state arrives from an action', async () => {
      await open();
      store.setAppChosen('com.exemplo.alfa', true);
      api.refresh.mockResolvedValue(view());
      await store.refresh();
      expect(store.draft()?.apps.items).toEqual(['com.exemplo.alfa']);
    });
  });
});
