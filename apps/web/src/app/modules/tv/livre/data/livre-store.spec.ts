import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../../core/session/session-state';
import { TvAdbPermission } from '../../data/tv-adb-permission';
import { TvApi } from '../../data/tv-api';
import { TvSelection } from '../../data/tv-selection';
import { makeShortcut, makeTv } from '../../tv-test-kit';
import { TvLivreApi } from './livre-api';
import { TvLivreStore } from './livre-store';
import { LIVRE_PHOTO_REDUCER, PhotoFit } from './photo-fit';
import { DEFAULT_LIVRE_CONFIG, TvLivreView } from './livre-types';

const APPS = [
  { package: 'com.exemplo.alfa', factory: false, disabled: false },
  { package: 'com.exemplo.beta', factory: false, disabled: false },
  { package: 'com.exemplo.fabrica', factory: true, disabled: false },
];

function view(overrides: Partial<TvLivreView> = {}): TvLivreView {
  return {
    available: true,
    supported: true,
    installed: true,
    version: '1.0.0',
    publishedVersion: null,
    isHome: false,
    factoryLauncher: null,
    disabledPackages: [],
    apps: APPS,
    stateAt: '2026-10-31T12:00:00Z',
    config: DEFAULT_LIVRE_CONFIG,
    hasPhoto: false,
    revision: 0,
    extended: false,
    launcherLevel: null,
    applyDeferred: false,
    notice: null,
    ...overrides,
  };
}

function failure(status: number, extra: Record<string, unknown> = {}) {
  return new HttpErrorResponse({
    status,
    error: { type: 'https://uniover.app/problems/command-failed', status, ...extra },
  });
}

/** A configuração padrão com estes apps escolhidos, como o servidor a devolve depois de guardar. */
function normalizedWith(items: string[]) {
  return {
    ...DEFAULT_LIVRE_CONFIG,
    apps: { ...DEFAULT_LIVRE_CONFIG.apps, mode: 'listed' as const, items },
  };
}

/** Deixa as promessas pendentes (e o efeito do store) andarem. */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve));
  TestBed.tick();
}

describe('TvLivreStore', () => {
  const calls: string[] = [];
  const api = {
    get: vi.fn(),
    refresh: vi.fn(),
    saveConfig: vi.fn(),
    apply: vi.fn(),
    install: vi.fn(),
    setHome: vi.fn(),
    restore: vi.fn(),
    sleep: vi.fn(),
    putPhoto: vi.fn(),
    photo: vi.fn(),
    deletePhoto: vi.fn(),
  };
  const tvApi = { shortcuts: vi.fn(), presence: vi.fn(), state: vi.fn() };
  const reducer = vi.fn<(file: Blob) => Promise<PhotoFit<Blob>>>();
  let store: TvLivreStore;

  beforeEach(() => {
    calls.length = 0;
    for (const fn of [...Object.values(api), tvApi.shortcuts, tvApi.presence, tvApi.state, reducer])
      fn.mockReset();
    tvApi.presence.mockResolvedValue(undefined);
    api.get.mockResolvedValue(view());
    api.photo.mockResolvedValue(null);
    tvApi.shortcuts.mockResolvedValue([
      makeShortcut(1, { package: 'com.exemplo.alfa', tvLabel: 'Alfa' }),
    ]);
    TestBed.configureTestingModule({
      providers: [
        { provide: TvLivreApi, useValue: api },
        { provide: TvApi, useValue: tvApi },
        { provide: LIVRE_PHOTO_REDUCER, useValue: reducer },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: 'conta-dono',
      email: 'dono@exemplo.com',
      displayName: 'Dono',
      role: 'owner',
    });
    store = TestBed.inject(TvLivreStore);
  });

  afterEach(() => localStorage.clear());

  async function open() {
    store.start();
    await settle();
  }

  describe('presence on touch (the TV Livre screen has no TvStore)', () => {
    const touch = (type: 'pointerdown' | 'keydown' = 'pointerdown') =>
      document.dispatchEvent(new Event(type));

    it('sends nothing on its own, signals on a touch or a key, and is silent after stop()', async () => {
      await open();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(tvApi.presence).not.toHaveBeenCalled();
      touch();
      await settle();
      expect(tvApi.presence).toHaveBeenCalledTimes(1);
      touch('keydown'); // dentro dos 5 s: o mesmo sinal vale
      await settle();
      expect(tvApi.presence).toHaveBeenCalledTimes(1);
      store.stop();
      touch();
      await settle();
      expect(tvApi.presence).toHaveBeenCalledTimes(1);
    });

    it('reading the state waits for the presence that the tap just started', async () => {
      const order: string[] = [];
      let release: () => void = () => undefined;
      tvApi.presence.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            release = () => {
              order.push('presence-done');
              resolve();
            };
          }),
      );
      api.refresh.mockImplementation(async () => {
        order.push('refresh');
        return view();
      });
      await open();
      touch();
      const refreshing = store.refresh();
      await settle();
      expect(api.refresh).not.toHaveBeenCalled();
      release();
      await refreshing;
      expect(order).toEqual(['presence-done', 'refresh']);
    });
  });

  describe('opening', () => {
    it('shows the wait only until the first state arrives, then builds the draft from it', async () => {
      store.start();
      expect(store.loading()).toBe(true);
      expect(store.view()).toBeNull();
      await settle();
      expect(store.loading()).toBe(false);
      expect(store.view()?.version).toBe('1.0.0');
      expect(store.draft()?.apps.mode).toBe('all');
      expect(store.dirty()).toBe(false);
    });

    it('takes name and icon of the apps from the shortcuts of the TV', async () => {
      await open();
      const names = store.groups().others.map((row) => row.label);
      expect(names).toEqual(['Alfa', 'Beta']);
      expect(store.groups().factory.map((row) => row.package)).toEqual(['com.exemplo.fabrica']);
    });

    it('shows the screen as soon as the state arrives, with names from the package until the shortcuts come', async () => {
      let release!: (list: ReturnType<typeof makeShortcut>[]) => void;
      tvApi.shortcuts.mockReturnValue(new Promise((resolve) => (release = resolve)));
      store.start();
      await settle();
      expect(store.loading()).toBe(false);
      expect(store.view()).not.toBeNull();
      expect(store.groups().others.map((row) => row.label)).toEqual(['Alfa', 'Beta']);
      expect(store.groups().others[0].subject.iconDataUri).toBeNull();
      release([makeShortcut(1, { package: 'com.exemplo.beta', tvLabel: 'Bê' })]);
      await settle();
      expect(store.groups().others.map((row) => row.label)).toEqual(['Alfa', 'Bê']);
    });

    it('still lists the apps when the shortcuts cannot be read', async () => {
      tvApi.shortcuts.mockRejectedValue(new Error('sem atalhos'));
      await open();
      expect(store.groups().others).toHaveLength(2);
      expect(store.loadFailure()).toBeNull();
    });

    it('gives a short sentence when the first reading fails, and recovers on retry', async () => {
      api.get.mockRejectedValueOnce(
        failure(503, { type: 'https://uniover.app/problems/agent-offline' }),
      );
      await open();
      expect(store.view()).toBeNull();
      expect(store.loadFailure()).toContain('O PC está desligado');
      await store.load();
      expect(store.loadFailure()).toBeNull();
      expect(store.view()).not.toBeNull();
    });

    it('keeps the screen on a failed refresh once there is a state, as a notice', async () => {
      await open();
      api.get.mockRejectedValueOnce(failure(504));
      await store.load();
      expect(store.view()).not.toBeNull();
      expect(store.loadFailure()).toBeNull();
      expect(store.notice()?.kind).toBe('error');
    });

    it('does not read anything after stop until it is started again', async () => {
      await open();
      store.stop();
      expect(api.get).toHaveBeenCalledTimes(1);
    });
  });

  describe('what the screen may do', () => {
    it('can use the TV only with the agent at hand and a compatible TV', async () => {
      api.get.mockResolvedValue(view({ available: true, supported: null }));
      await open();
      expect(store.canUse()).toBe(true);
      expect(store.block()).toBeNull();

      api.get.mockResolvedValue(view({ available: false, supported: true }));
      await store.load();
      expect(store.canUse()).toBe(false);
      expect(store.block()).toBe('offline');
      expect(store.restoreVisible()).toBe(true);

      api.get.mockResolvedValue(view({ available: true, supported: false }));
      await store.load();
      expect(store.block()).toBe('unsupported');
      expect(store.restoreVisible()).toBe(false);
    });
  });

  describe('choosing and ordering apps', () => {
    it('chosen apps become "listed" in order, none means "all" with the factory hidden', async () => {
      await open();
      store.setAppChosen('com.exemplo.beta', true);
      store.setAppChosen('com.exemplo.alfa', true);
      expect(store.draft()?.apps).toMatchObject({
        mode: 'listed',
        items: ['com.exemplo.beta', 'com.exemplo.alfa'],
        showFactory: false,
      });
      expect(store.preview().map((row) => row.label)).toEqual(['Beta', 'Alfa']);
      store.moveApp('com.exemplo.alfa', -1);
      expect(store.draft()?.apps.items).toEqual(['com.exemplo.alfa', 'com.exemplo.beta']);
      store.setAppChosen('com.exemplo.alfa', false);
      store.setAppChosen('com.exemplo.beta', false);
      expect(store.draft()?.apps.mode).toBe('all');
      expect(store.preview().map((row) => row.label)).toEqual(['Alfa', 'Beta']);
    });

    it('knows when there is something not sent to the TV yet', async () => {
      await open();
      expect(store.dirty()).toBe(false);
      store.setAppChosen('com.exemplo.alfa', true);
      expect(store.dirty()).toBe(true);
      store.setAppChosen('com.exemplo.alfa', false);
      expect(store.dirty()).toBe(false);
    });
  });

  describe('what is left to take to the TV', () => {
    it('is pending only with a change, and Descartar puts the draft back to what is saved', async () => {
      await open();
      expect(store.pending()).toBe(false);
      store.setAppChosen('com.exemplo.beta', true);
      expect(store.pending()).toBe(true);
      store.discard();
      expect(store.pending()).toBe(false);
      expect(store.draft()?.apps.items).toEqual([]);
      expect(store.notice()).toBeNull();
    });

    it('stays pending after a save that the TV did not apply, until applying works', async () => {
      await open();
      store.setAppChosen('com.exemplo.beta', true);
      api.saveConfig.mockResolvedValue(view({ config: normalizedWith(['com.exemplo.beta']) }));
      api.apply.mockRejectedValueOnce(failure(502, { agentError: 'push_failed' }));
      expect(await store.apply()).toBe(false);
      expect(store.dirty()).toBe(false);
      expect(store.pending()).toBe(true);
      api.apply.mockResolvedValue(view({ config: normalizedWith(['com.exemplo.beta']) }));
      expect(await store.apply()).toBe(true);
      expect(store.pending()).toBe(false);
    });

    it('forgets a failed apply when the account or the TV changes', async () => {
      await open();
      store.setAppChosen('com.exemplo.beta', true);
      api.saveConfig.mockResolvedValue(view({ config: normalizedWith(['com.exemplo.beta']) }));
      api.apply.mockRejectedValue(new Error('x'));
      await store.apply();
      expect(store.pending()).toBe(true);
      TestBed.inject(SessionState).setUser({
        id: 'outra',
        email: 'o@exemplo.com',
        displayName: 'Outra',
        role: 'owner',
      });
      await settle();
      expect(store.pending()).toBe(false);
    });
  });

  describe('the apps of the control', () => {
    const control = [
      makeShortcut(1, { package: 'com.exemplo.beta', tvLabel: 'Beta' }),
      makeShortcut(2, { package: 'com.exemplo.alfa', tvLabel: 'Alfa' }),
      makeShortcut(3, { package: 'com.exemplo.fabrica', enabled: false }),
    ];

    it('is not offered until the shortcuts arrive', async () => {
      tvApi.shortcuts.mockReturnValue(new Promise(() => undefined));
      await open();
      expect(store.controlApps()).toEqual([]);
      expect(store.canUseControlApps()).toBe(false);
    });

    it('does not copy the order of an earlier visit: only the shortcuts of the current reading count', async () => {
      tvApi.shortcuts.mockResolvedValue(control);
      await open();
      expect(store.controlApps()).toEqual(['com.exemplo.beta', 'com.exemplo.alfa']);
      store.stop();

      // A segunda abertura da mesma TV: a pessoa mudou o controle desde a visita anterior, e a resposta ainda não chegou.
      let release!: (list: ReturnType<typeof makeShortcut>[]) => void;
      tvApi.shortcuts.mockReturnValue(new Promise((resolve) => (release = resolve)));
      await open();
      expect(store.view()).not.toBeNull();
      expect(store.controlApps()).toEqual([]);
      expect(store.canUseControlApps()).toBe(false);
      store.useControlApps();
      expect(store.dirty()).toBe(false);
      // Os nomes da visita anterior seguem como reserva.
      expect(store.groups().others.map((row) => row.label)).toContain('Alfa');

      release([
        makeShortcut(1, { package: 'com.exemplo.alfa', tvLabel: 'Alfa' }),
        makeShortcut(2, { package: 'com.exemplo.beta', tvLabel: 'Beta', enabled: false }),
      ]);
      await settle();
      expect(store.controlApps()).toEqual(['com.exemplo.alfa']);
      expect(store.canUseControlApps()).toBe(true);
    });

    it('does not offer the control apps either when the current reading of the shortcuts fails', async () => {
      tvApi.shortcuts.mockResolvedValue(control);
      await open();
      store.stop();
      tvApi.shortcuts.mockRejectedValue(new Error('sem atalhos'));
      await open();
      expect(store.canUseControlApps()).toBe(false);
    });

    it('copies the pinned apps, in the same order, to the draft for the person to check and apply', async () => {
      tvApi.shortcuts.mockResolvedValue(control);
      await open();
      expect(store.controlApps()).toEqual(['com.exemplo.beta', 'com.exemplo.alfa']);
      expect(store.canUseControlApps()).toBe(true);
      store.setAppChosen('com.exemplo.fabrica', true);
      store.useControlApps();
      expect(store.draft()?.apps.items).toEqual(['com.exemplo.beta', 'com.exemplo.alfa']);
      expect(store.dirty()).toBe(true);
      expect(store.canUseControlApps()).toBe(false);
      expect(api.saveConfig).not.toHaveBeenCalled();
    });
  });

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

  describe('photo', () => {
    const jpeg = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' });

    it('reduces, sends, and makes the photo the background', async () => {
      await open();
      reducer.mockResolvedValue({
        status: 'ok',
        blob: jpeg,
        size: { width: 10, height: 10 },
        quality: 0.85,
      });
      api.putPhoto.mockResolvedValue(undefined);
      expect(await store.choosePhoto(new Blob(['png']))).toBe(true);
      expect(api.putPhoto).toHaveBeenCalledWith(jpeg);
      expect(store.view()?.hasPhoto).toBe(true);
      expect(store.draft()?.wallpaper.type).toBe('photo');
      expect(store.photoUrl()).toMatch(/^data:image\/jpeg;base64,/);
    });

    it.each([
      ['invalid', 'Não deu para ler esta foto.'],
      ['too-big', 'A foto continua grande demais mesmo reduzida.'],
    ] as const)('sends nothing when the photo is %s', async (status, text) => {
      await open();
      reducer.mockResolvedValue({ status });
      expect(await store.choosePhoto(new Blob(['x']))).toBe(false);
      expect(api.putPhoto).not.toHaveBeenCalled();
      expect(store.notice()).toEqual({ kind: 'error', text });
      expect(store.view()?.hasPhoto).toBe(false);
    });

    it('translates what the server says when sending the photo fails', async () => {
      await open();
      reducer.mockResolvedValue({
        status: 'ok',
        blob: jpeg,
        size: { width: 1, height: 1 },
        quality: 0.5,
      });
      api.putPhoto.mockRejectedValue(failure(413));
      expect(await store.choosePhoto(new Blob(['x']))).toBe(false);
      expect(store.notice()?.text).toContain('grande demais');
      expect(store.draft()?.wallpaper.type).toBe('gradient');
    });

    it('goes back to the gradient when the photo is removed while it is the background', async () => {
      api.get.mockResolvedValue(
        view({
          hasPhoto: true,
          config: {
            ...DEFAULT_LIVRE_CONFIG,
            wallpaper: { ...DEFAULT_LIVRE_CONFIG.wallpaper, type: 'photo' },
          },
        }),
      );
      api.photo.mockResolvedValue(jpeg);
      await open();
      await vi.waitFor(() => expect(store.photoUrl()).toMatch(/^data:image\/jpeg/));
      api.deletePhoto.mockResolvedValue(undefined);
      expect(await store.removePhoto()).toBe(true);
      expect(store.view()?.hasPhoto).toBe(false);
      expect(store.photoUrl()).toBeNull();
      expect(store.draft()?.wallpaper.type).toBe('gradient');
    });

    it('works without the thumbnail when reading the photo fails', async () => {
      api.get.mockResolvedValue(view({ hasPhoto: true }));
      api.photo.mockRejectedValue(new Error('x'));
      await open();
      await settle();
      expect(store.view()?.hasPhoto).toBe(true);
      expect(store.photoUrl()).toBeNull();
    });
  });

  describe('editing', () => {
    it('ignores a color that is not #rrggbb', async () => {
      await open();
      store.setColor(0, 'vermelho');
      expect(store.draft()?.wallpaper.colors[0]).toBe('#1b2440');
      store.setColor(1, '#AABBCC');
      expect(store.draft()?.wallpaper.colors).toEqual(['#1b2440', '#aabbcc']);
    });

    it('keeps the sleep time between 0 and 720 minutes', async () => {
      await open();
      store.setSleepMax(30);
      expect(store.draft()?.sleep.maxMinutes).toBe(30);
      store.setSleepMax(5000);
      expect(store.draft()?.sleep.maxMinutes).toBe(720);
      store.setSleepMax(-4);
      expect(store.draft()?.sleep.maxMinutes).toBe(0);
      store.setSleepMax(Number.NaN);
      expect(store.draft()?.sleep.maxMinutes).toBe(0);
    });

    it('clears the notice of the last request as soon as the person edits again', async () => {
      await open();
      api.sleep.mockResolvedValue(undefined);
      await store.sleep();
      expect(store.notice()).not.toBeNull();
      store.setDim(0.4);
      expect(store.notice()).toBeNull();
    });
  });

  describe('another account', () => {
    it('forgets everything and reads again for the one who is using the screen', async () => {
      await open();
      store.setAppChosen('com.exemplo.alfa', true);
      expect(store.view()).not.toBeNull();
      api.get.mockResolvedValue(view({ version: '9.9.9' }));
      TestBed.inject(SessionState).setUser({
        id: 'outra-conta',
        email: 'outra@exemplo.com',
        displayName: 'Outra',
        role: 'owner',
      });
      await settle();
      await settle();
      expect(api.get).toHaveBeenCalledTimes(2);
      expect(store.view()?.version).toBe('9.9.9');
      expect(store.draft()?.apps.items).toEqual([]);
    });

    it('throws away an answer that arrives after the change', async () => {
      let late!: (value: TvLivreView) => void;
      api.get.mockReturnValueOnce(new Promise<TvLivreView>((resolve) => (late = resolve)));
      TestBed.tick();
      store.start();
      TestBed.inject(SessionState).setUser({
        id: 'outra-conta',
        email: 'outra@exemplo.com',
        displayName: 'Outra',
        role: 'owner',
      });
      await settle();
      late(view({ version: 'velha' }));
      await settle();
      expect(store.view()?.version).not.toBe('velha');
    });
  });
  describe('answers that arrive after the TV or the account changed', () => {
    interface Deferred<T> {
      promise: Promise<T>;
      resolve: (value?: unknown) => void;
      reject: (error: unknown) => void;
    }

    function deferred<T>(): Deferred<T> {
      let resolve!: (value?: unknown) => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res as (value?: unknown) => void;
        reject = rej;
      });
      return { promise, resolve, reject };
    }

    const jpeg = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' });
    const OLD = view({ version: 'antiga', hasPhoto: true });
    const NEW = view({ version: 'nova' });

    /** Cada ação, com o pedido de rede que ela espera segurado (para a troca acontecer no meio) e o que ele devolve com sucesso. */
    const ACTIONS: {
      name: string;
      hold: (pending: Promise<unknown>) => void;
      run: () => Promise<boolean>;
      ok: unknown;
    }[] = [
      {
        name: 'refresh',
        hold: (p) => api.refresh.mockReturnValue(p),
        run: () => store.refresh(),
        ok: view({ version: 'velha', isHome: true, hasPhoto: true }),
      },
      {
        name: 'apply (saving)',
        hold: (p) => api.saveConfig.mockReturnValue(p),
        run: () => store.apply(),
        ok: view({ version: 'velha', hasPhoto: true }),
      },
      {
        name: 'install',
        hold: (p) => api.install.mockReturnValue(p),
        run: () => store.install(),
        ok: view({ version: 'velha', installed: true, hasPhoto: true }),
      },
      {
        name: 'set as home',
        hold: (p) => api.setHome.mockReturnValue(p),
        run: () => store.setHome(true),
        ok: view({ version: 'velha', isHome: true, hasPhoto: true }),
      },
      {
        name: 'restore',
        hold: (p) => api.restore.mockReturnValue(p),
        run: () => store.restore(),
        ok: view({ version: 'velha', installed: false, hasPhoto: true }),
      },
      {
        name: 'sleep',
        hold: (p) => api.sleep.mockReturnValue(p),
        run: () => store.sleep(),
        ok: undefined,
      },
      {
        name: 'sending the photo',
        hold: (p) => {
          reducer.mockResolvedValue({
            status: 'ok',
            blob: jpeg,
            size: { width: 1, height: 1 },
            quality: 0.5,
          });
          api.putPhoto.mockReturnValue(p);
        },
        run: () => store.choosePhoto(new Blob(['x'])),
        ok: undefined,
      },
      {
        name: 'removing the photo',
        hold: (p) => api.deletePhoto.mockReturnValue(p),
        run: () => store.removePhoto(),
        ok: undefined,
      },
    ];

    const SWITCHES: { name: string; change: () => void }[] = [
      { name: 'TV', change: () => TestBed.inject(TvSelection).select('b') },
      {
        name: 'account',
        change: () =>
          TestBed.inject(SessionState).setUser({
            id: 'outra-conta',
            email: 'outra@exemplo.com',
            displayName: 'Outra',
            role: 'owner',
          }),
      },
    ];

    /** Abre a tela com a TV "a" (e "b" disponível), estado antigo e uma foto, e anota onde se está. */
    async function openOnOldTv() {
      TestBed.inject(SessionState).setUser({
        id: 'conta-dono',
        email: 'dono@exemplo.com',
        displayName: 'Dono',
        role: 'owner',
      });
      TestBed.inject(TvSelection).setTvs([makeTv('a', { isDefault: true }), makeTv('b')]);
      TestBed.tick();
      api.get.mockResolvedValue(OLD);
      api.photo.mockResolvedValue(jpeg);
      await open();
      // A leitura da foto (FileReader) termina fora da fila de promessas: espera o estado, nunca um tempo fixo.
      await vi.waitFor(() => expect(store.photoUrl()).not.toBeNull());
    }

    function expectNewScreenUntouched() {
      expect(store.view()?.version).toBe('nova');
      expect(store.view()?.hasPhoto).toBe(false);
      expect(store.view()?.isHome).toBe(false);
      expect(store.photoUrl()).toBeNull();
      expect(store.notice()).toBeNull();
      expect(store.busy()).toBeNull();
      expect(store.loadFailure()).toBeNull();
      expect(store.draft()?.apps.items).toEqual([]);
      expect(store.draft()?.wallpaper.type).toBe('gradient');
    }

    it('keeps the screen and the draft when the list only names the TV already in use', async () => {
      TestBed.inject(SessionState).setUser({
        id: 'conta-dono',
        email: 'dono@exemplo.com',
        displayName: 'Dono',
        role: 'owner',
      });
      TestBed.tick();
      api.get.mockResolvedValue(OLD);
      await open();
      const draft = store.draft();
      const reads = api.get.mock.calls.length;
      TestBed.inject(TvSelection).setTvs([makeTv('a', { isDefault: true })]);
      TestBed.tick();
      await settle();
      expect(store.draft()).toBe(draft);
      expect(api.get).toHaveBeenCalledTimes(reads);
    });

    for (const change of SWITCHES) {
      it(`a refresh still waiting for presence is not sent after the ${change.name} changes`, async () => {
        await openOnOldTv();
        const signal = deferred<void>();
        tvApi.presence.mockReturnValue(signal.promise);
        const result = store.refresh();
        await settle();
        expect(api.refresh).not.toHaveBeenCalled();

        api.get.mockResolvedValue(NEW);
        api.photo.mockResolvedValue(null);
        change.change();
        await settle();
        await settle();

        signal.resolve();
        expect(await result).toBe(false);
        expect(api.refresh).not.toHaveBeenCalled();
        expectNewScreenUntouched();
      });
    }

    for (const change of SWITCHES) {
      describe(`when the ${change.name} changes during`, () => {
        for (const action of ACTIONS) {
          it(`${action.name}: a late success does not touch the new screen`, async () => {
            await openOnOldTv();
            const held = deferred<unknown>();
            action.hold(held.promise);
            const result = action.run();
            await settle();
            expect(store.busy()).not.toBeNull();

            api.get.mockResolvedValue(NEW);
            api.photo.mockResolvedValue(null);
            change.change();
            await settle();
            await settle();
            expectNewScreenUntouched();

            held.resolve(action.ok);
            expect(await result).toBe(false);
            await settle();
            await settle();
            expectNewScreenUntouched();
            // Um pedido que se estende depois da troca (guardar e então aplicar) não chega a sair.
            expect(api.apply).not.toHaveBeenCalled();
          });

          it(`${action.name}: a late failure does not touch the new screen either`, async () => {
            await openOnOldTv();
            const held = deferred<unknown>();
            action.hold(held.promise);
            const result = action.run();
            await settle();

            api.get.mockResolvedValue(NEW);
            api.photo.mockResolvedValue(null);
            change.change();
            await settle();
            await settle();

            held.reject(failure(502, { agentError: 'install_failed' }));
            expect(await result).toBe(false);
            await settle();
            await settle();
            expectNewScreenUntouched();
          });
        }

        it('apply (applying): the answer that comes after the save does not touch the new screen', async () => {
          await openOnOldTv();
          const held = deferred<unknown>();
          api.saveConfig.mockResolvedValue(view({ version: 'velha', hasPhoto: true }));
          api.apply.mockReturnValue(held.promise);
          const result = store.apply();
          await settle();
          expect(api.apply).toHaveBeenCalledTimes(1);

          api.get.mockResolvedValue(NEW);
          api.photo.mockResolvedValue(null);
          change.change();
          await settle();
          await settle();
          held.reject(failure(502, { agentError: 'push_failed' }));
          expect(await result).toBe(false);
          await settle();
          expectNewScreenUntouched();
        });

        it('the first reading of the old context does not fill the new one', async () => {
          TestBed.inject(SessionState).setUser({
            id: 'conta-dono',
            email: 'dono@exemplo.com',
            displayName: 'Dono',
            role: 'owner',
          });
          TestBed.inject(TvSelection).setTvs([makeTv('a', { isDefault: true }), makeTv('b')]);
          TestBed.tick();
          const first = deferred<TvLivreView>();
          api.get.mockReturnValueOnce(first.promise);
          store.start();
          api.get.mockResolvedValue(NEW);
          api.photo.mockResolvedValue(null);
          change.change();
          await settle();
          await settle();
          first.resolve(OLD);
          await settle();
          await settle();
          expectNewScreenUntouched();
          expect(store.loading()).toBe(false);
        });

        it('the action of the TV in use still works, and is not blocked by the old one', async () => {
          await openOnOldTv();
          const held = deferred<unknown>();
          api.install.mockReturnValue(held.promise);
          const stale = store.install();
          await settle();

          api.get.mockResolvedValue(NEW);
          api.photo.mockResolvedValue(null);
          change.change();
          await settle();
          await settle();
          expect(store.busy()).toBeNull();

          api.setHome.mockResolvedValue(view({ version: 'nova', isHome: true }));
          expect(await store.setHome(false)).toBe(true);
          expect(store.view()?.isHome).toBe(true);
          expect(store.notice()?.kind).toBe('ok');

          // A resposta velha chega no meio e não desfaz nada do que a tela nova já mostra.
          held.resolve(view({ version: 'velha', installed: true }));
          expect(await stale).toBe(false);
          await settle();
          expect(store.view()?.version).toBe('nova');
          expect(store.view()?.isHome).toBe(true);
          expect(store.notice()?.kind).toBe('ok');
          expect(store.busy()).toBeNull();
        });
      });
    }
  });
});
