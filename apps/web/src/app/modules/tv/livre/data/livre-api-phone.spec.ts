import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../../core/session/session-state';
import {
  type FakeTvPlugin,
  LIVRE_STATE,
  REACHABLE,
  createFakeTvPlugin,
  nativeError,
} from '../../data/transport/fake-tv-plugin';
import { PhoneTvs, phoneTvsStorageKey } from '../../data/transport/phone-tvs';
import { TvSelection } from '../../data/tv-selection';
import { makeTv } from '../../tv-test-kit';
import { TvLivreApi } from './livre-api';
import { describeLivreFailure } from './livre-errors';
import { DEFAULT_LIVRE_CONFIG } from './livre-types';

const ACCOUNT_VIEW = {
  available: false,
  supported: null,
  installed: false,
  config: DEFAULT_LIVRE_CONFIG,
  hasPhoto: false,
  revision: 3,
};
const PHOTO = {
  ...DEFAULT_LIVRE_CONFIG,
  wallpaper: { ...DEFAULT_LIVRE_CONFIG.wallpaper, type: 'photo' as const },
};

/** Lets the promises before the next request run. */
const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('TvLivreApi by the phone', () => {
  let plugin: FakeTvPlugin;
  let api: TvLivreApi;
  let http: HttpTestingController;

  /** `link`: the TV of the account the paired one is, or `null` for one only of this phone. */
  const start = async (link: string | null, role: 'owner' | 'guest' = 'owner') => {
    localStorage.setItem(phoneTvsStorageKey('1'), JSON.stringify({ n1: link }));
    plugin.has('n1');
    plugin.install();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: '1@example.com',
      displayName: '1',
      role,
    });
    const phones = TestBed.inject(PhoneTvs);
    await phones.start();
    TestBed.inject(TvSelection).setTvs(link ? [makeTv(link)] : phones.deviceTvs());
    api = TestBed.inject(TvLivreApi);
    http = TestBed.inject(HttpTestingController);
  };

  const answer = async (path: string, body: unknown) => {
    await settle();
    http.expectOne((request) => request.url === `/api/v1/tv/livre${path}`).flush(body as object);
  };

  const requests = () => plugin.livre.mock.calls.map(([request]) => request);

  beforeEach(() => {
    localStorage.clear();
    plugin = createFakeTvPlugin();
    plugin.wake.mockResolvedValue({ ...REACHABLE, adb: 'granted' });
  });

  afterEach(() => {
    http.verify();
    plugin.remove();
    localStorage.clear();
  });

  describe('for a TV only of this phone', () => {
    beforeEach(() => start(null));

    it('reads the state from the TV and never calls the server', async () => {
      const view = await api.get();
      expect(requests()).toEqual([{ id: 'n1', action: 'status' }]);
      expect(view).toMatchObject({
        available: true,
        extended: true,
        supported: true,
        installed: true,
        version: '0.80.0',
        launcherLevel: 2,
        config: DEFAULT_LIVRE_CONFIG,
        hasPhoto: false,
      });
      expect(view.stateAt).not.toBeNull();
    });

    it('sends only the action and its options', async () => {
      await api.refresh();
      await api.install();
      await api.setHome(true);
      await api.restore();
      await api.sleep(30);
      expect(requests()).toEqual([
        { id: 'n1', action: 'status' },
        { id: 'n1', action: 'install' },
        { id: 'n1', action: 'set-home', disableFactory: true },
        { id: 'n1', action: 'restore', uninstall: true },
        { id: 'n1', action: 'sleep', minutes: 30, install: true },
      ]);
    });

    it('keeps the settings and the photo on this device and applies them', async () => {
      await api.putPhoto(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }));
      const saved = await api.saveConfig(PHOTO);
      expect(saved).toMatchObject({ hasPhoto: true, installed: true });
      expect(saved.config.wallpaper.type).toBe('photo');
      plugin.livre.mockClear();
      await api.apply();
      expect(requests()).toEqual([
        { id: 'n1', action: 'apply', config: PHOTO, revision: 0, photo: 'AQID' },
      ]);
      expect((await api.photo())?.size).toBe(3);
      await api.deletePhoto();
      expect(await api.photo()).toBeNull();
      expect((await api.get()).hasPhoto).toBe(false);
    });

    it('says what went wrong in words of the phone', async () => {
      const said = async (code: string) => {
        plugin.livre.mockRejectedValueOnce(nativeError(code));
        return describeLivreFailure(await api.install().catch((error: unknown) => error)).message;
      };
      expect(await said('install_failed')).toBe('A instalação não deu certo.');
      expect(await said('apk_download')).toContain('internet');
      expect(await said('apk_signer_mismatch')).toContain('não é do UniOver');
      expect(await said('apk_older')).toContain('mais nova');
      expect(await said('factory_priority')).toContain('Desativar a Tela Inicial de Fábrica');
      expect(await said('busy')).toContain('ocupada com outro pedido');
      expect(await said('uncertain')).toContain('pode ter terminado');
      expect(await said('invalid')).toBe('A TV recusou esta configuração.');
      expect(await said('adb_unreachable')).toContain('A TV não respondeu');
    });

    it('turns the notices of the app into sentences', async () => {
      plugin.livre.mockResolvedValueOnce({ ...LIVRE_STATE, notice: 'tcl_restored' });
      expect((await api.install()).notice).toContain('com.tcl.tv');
      plugin.livre.mockResolvedValueOnce({ ...LIVRE_STATE, notice: 'another' });
      expect((await api.install()).notice).toBeNull();
    });

    it('asks for the permission of the TV when it does not have it', async () => {
      plugin.state('n1', { adb: 'missing' });
      await expect(api.get()).rejects.toMatchObject({ error: { agentError: 'adb_unauthorized' } });
      expect(plugin.livre).not.toHaveBeenCalled();
    });

    it('says that the TV does not answer when the phone does not reach it', async () => {
      plugin.wake.mockRejectedValue(nativeError('unreachable'));
      await expect(api.get()).rejects.toMatchObject({ error: { agentError: 'TV_UNREACHABLE' } });
    });
  });

  describe('for a TV of the account', () => {
    it('leaves it to the PC while it is on', async () => {
      await start('casa');
      const view = api.get();
      await answer('', { ...ACCOUNT_VIEW, available: true, version: '9.9.9' });
      await answer('', { ...ACCOUNT_VIEW, available: true, version: '9.9.9' });
      expect((await view).version).toBe('9.9.9');
      expect(plugin.livre).not.toHaveBeenCalled();
    });

    it('takes it with the PC off, with the settings and the photo of the account', async () => {
      await start('casa');
      const saved = api.saveConfig(PHOTO);
      await answer('', ACCOUNT_VIEW);
      await answer('/config', { ...ACCOUNT_VIEW, config: PHOTO, hasPhoto: true });
      expect(await saved).toMatchObject({ available: true, installed: true, hasPhoto: true });

      plugin.livre.mockClear();
      const applied = api.apply();
      await answer('', { ...ACCOUNT_VIEW, config: PHOTO, hasPhoto: true });
      await answer('/photo', new Blob([new Uint8Array([1, 2, 3])]));
      await applied;
      expect(requests()).toEqual([
        { id: 'n1', action: 'apply', config: PHOTO, revision: 3, photo: 'AQID' },
      ]);
    });

    it('keeps what this phone changed with this phone, which knows how to undo it', async () => {
      await start('casa');
      plugin.livre.mockResolvedValueOnce({
        ...LIVRE_STATE,
        isHome: true,
        factoryLauncher: 'com.example.home/.Main',
      });
      const changed = api.setHome(true);
      await answer('', ACCOUNT_VIEW);
      await changed;
      const restored = api.restore();
      await answer('', { ...ACCOUNT_VIEW, available: true });
      expect((await restored).isHome).toBe(false);
      // The original is back: the PC takes it again.
      const install = api.install();
      await answer('', { ...ACCOUNT_VIEW, available: true });
      await answer('/install', { ...ACCOUNT_VIEW, available: true });
      await install;
      expect(plugin.livre).toHaveBeenCalledTimes(2);
    });

    it('leaves the sleep of a guest to the server, which knows what a guest may do', async () => {
      await start('casa', 'guest');
      const asked = api.sleep();
      await answer('/sleep', {});
      await asked;
      expect(plugin.livre).not.toHaveBeenCalled();
    });
  });
});
