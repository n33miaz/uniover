import {
  ConfirmedDevice,
  InstallEnvInput,
  IosBrowser,
  confirmedDevice,
  iosBrowser,
  isAndroid,
  isInAppBrowser,
  isIos,
  isMobileDevice,
  isStandalone,
  isWindows,
  readInstallEnv,
} from './install-env';

// Agentes de usuário representativos dos formatos documentados (não são capturas de aparelhos reais).
const IPHONE = 'iPhone; CPU iPhone OS 17_5 like Mac OS X';
const WEBKIT = 'AppleWebKit/605.1.15 (KHTML, like Gecko)';
const UA = {
  safari17: `Mozilla/5.0 (${IPHONE}) ${WEBKIT} Version/17.5 Mobile/15E148 Safari/604.1`,
  safari18: `Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) ${WEBKIT} Version/18.0 Mobile/15E148 Safari/604.1`,
  chromeIos: `Mozilla/5.0 (${IPHONE}) ${WEBKIT} CriOS/126.0.6478.153 Mobile/15E148 Safari/604.1`,
  firefoxIos: `Mozilla/5.0 (${IPHONE}) ${WEBKIT} FxiOS/127.0 Mobile/15E148 Safari/605.1.15`,
  edgeIos: `Mozilla/5.0 (${IPHONE}) ${WEBKIT} Version/17.0 EdgiOS/126.2592.87 Mobile/15E148 Safari/605.1.15`,
  instagram: `Mozilla/5.0 (${IPHONE}) ${WEBKIT} Mobile/21F90 Instagram 340.0.0.28.101 (iPhone14,5; iOS 17_5; pt_BR; pt-BR; scale=3.00; 1170x2532; 600000000)`,
  facebook: `Mozilla/5.0 (${IPHONE}) ${WEBKIT} Mobile/21F90 [FBAN/FBIOS;FBAV/460.0.0.34.108;FBBV/588456789;FBDV/iPhone14,5;FBMD/iPhone;FBSN/iOS;FBSV/17.5;FBSS/3;FBID/phone;FBLC/pt_BR;FBOP/5]`,
  googleApp: `Mozilla/5.0 (${IPHONE}) ${WEBKIT} GSA/320.0.644 Mobile/15E148 Safari/604.1`,
  genericWebView: `Mozilla/5.0 (${IPHONE}) ${WEBKIT} Mobile/15E148`,
  ipad: `Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) ${WEBKIT} Version/17.5 Mobile/15E148 Safari/604.1`,
  ipadAsMac: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${WEBKIT} Version/17.5 Safari/605.1.15`,
  androidChrome:
    'Mozilla/5.0 (Linux; Android 14; SM-S711B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  desktopChrome:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  desktopSafari: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${WEBKIT} Version/17.5 Safari/605.1.15`,
};

const env = (userAgent: string, rest: Partial<InstallEnvInput> = {}): InstallEnvInput => ({
  userAgent,
  ...rest,
});

describe('install-env', () => {
  describe('isIos', () => {
    it.each([
      ['iPhone Safari 17', env(UA.safari17)],
      ['iPhone Safari 18', env(UA.safari18)],
      ['iPhone Chrome', env(UA.chromeIos)],
      ['iPhone Firefox', env(UA.firefoxIos)],
      ['iPhone Edge', env(UA.edgeIos)],
      ['iPhone Instagram', env(UA.instagram)],
      ['iPad com o agente de iPad', env(UA.ipad)],
      [
        'iPad que se diz Mac, com toque',
        env(UA.ipadAsMac, { platform: 'MacIntel', maxTouchPoints: 5 }),
      ],
    ])('reconhece %s', (_name, input) => {
      expect(isIos(input)).toBe(true);
    });

    it.each([
      ['Android Chrome', env(UA.androidChrome, { maxTouchPoints: 5 })],
      ['Chrome no computador', env(UA.desktopChrome)],
      [
        'Safari de um Mac de verdade (sem toque)',
        env(UA.desktopSafari, { platform: 'MacIntel', maxTouchPoints: 0 }),
      ],
      ['Mac sem informar toque', env(UA.desktopSafari, { platform: 'MacIntel' })],
      ['agente vazio', env('')],
    ])('não confunde %s', (_name, input) => {
      expect(isIos(input)).toBe(false);
    });

    it('um Mac com um único ponto de toque não é iPad', () => {
      expect(isIos(env(UA.desktopSafari, { maxTouchPoints: 1 }))).toBe(false);
    });
  });

  describe('isAndroid e isMobileDevice', () => {
    it('Android Chrome é Android e celular; iPhone é celular mas não Android', () => {
      expect(isAndroid(env(UA.androidChrome))).toBe(true);
      expect(isMobileDevice(env(UA.androidChrome))).toBe(true);
      expect(isAndroid(env(UA.safari17))).toBe(false);
      expect(isMobileDevice(env(UA.safari17))).toBe(true);
    });

    it('computador não é celular', () => {
      expect(isMobileDevice(env(UA.desktopChrome))).toBe(false);
      expect(isMobileDevice(env(UA.desktopSafari, { maxTouchPoints: 0 }))).toBe(false);
    });
  });

  describe('isStandalone', () => {
    it('counts the app shell as installed, without any display-mode', () => {
      expect(isStandalone(env(`${UA.safari17} UniOverApp/1.0.0`))).toBe(true);
    });

    it('navigator.standalone verdadeiro vale', () => {
      expect(isStandalone(env(UA.safari17, { standalone: true }))).toBe(true);
    });

    it('a media query display-mode standalone vale', () => {
      const asked: string[] = [];
      const matchMedia = (query: string) => {
        asked.push(query);
        return { matches: true };
      };
      expect(isStandalone(env(UA.androidChrome, { matchMedia }))).toBe(true);
      expect(asked).toEqual(['(display-mode: standalone)']);
    });

    it('trata fullscreen como instalado no iOS quando o WebKit reporta assim o PWA', () => {
      const asked: string[] = [];
      const matchMedia = (query: string) => {
        asked.push(query);
        return { matches: query === '(display-mode: fullscreen)' };
      };
      expect(isStandalone(env(UA.safari17, { standalone: false, matchMedia }))).toBe(true);
      expect(asked).toEqual(['(display-mode: standalone)', '(display-mode: fullscreen)']);
    });

    it('não trata tela cheia comum fora do iOS como instalação', () => {
      expect(
        isStandalone(
          env(UA.androidChrome, {
            matchMedia: (query) => ({ matches: query === '(display-mode: fullscreen)' }),
          }),
        ),
      ).toBe(false);
    });

    it('standalone falso e media query falsa: está no navegador', () => {
      expect(
        isStandalone(
          env(UA.safari17, { standalone: false, matchMedia: () => ({ matches: false }) }),
        ),
      ).toBe(false);
      expect(isStandalone(env(UA.safari17))).toBe(false);
    });

    it('um matchMedia que lança não derruba a detecção', () => {
      const matchMedia = () => {
        throw new Error('sem suporte');
      };
      expect(isStandalone(env(UA.safari17, { matchMedia }))).toBe(false);
    });
  });

  describe('iosBrowser', () => {
    const cases: readonly [string, InstallEnvInput, IosBrowser][] = [
      ['Safari 17', env(UA.safari17), 'safari'],
      ['Safari 18', env(UA.safari18), 'safari'],
      ['Chrome', env(UA.chromeIos), 'chrome-ios'],
      ['Firefox', env(UA.firefoxIos), 'firefox-ios'],
      ['Edge (que também manda Version e Safari)', env(UA.edgeIos), 'edge-ios'],
      ['Instagram', env(UA.instagram), 'in-app'],
      ['Facebook', env(UA.facebook), 'in-app'],
      ['app do Google (manda Safari/, mas é embutido)', env(UA.googleApp), 'in-app'],
      ['visualizador genérico, sem o token Safari/', env(UA.genericWebView), 'in-app'],
      ['iPad com agente de iPad', env(UA.ipad), 'safari'],
      [
        'iPad que se diz Mac',
        env(UA.ipadAsMac, { platform: 'MacIntel', maxTouchPoints: 5 }),
        'safari',
      ],
    ];

    it.each(cases)('%s', (_name, input, expected) => {
      expect(iosBrowser(input)).toBe(expected);
    });

    it('com Safari/ e sem Version/ e sem ficha conhecida é "other"', () => {
      expect(iosBrowser(env(`Mozilla/5.0 (${IPHONE}) ${WEBKIT} Mobile/15E148 Safari/604.1`))).toBe(
        'other',
      );
    });

    it('fora do iOS devolve "other", mesmo com ficha de app embutido', () => {
      expect(iosBrowser(env(UA.androidChrome))).toBe('other');
      expect(iosBrowser(env(`${UA.desktopChrome} Instagram`))).toBe('other');
    });
  });

  describe('confirmedDevice', () => {
    const phone = { platform: 'Linux armv81', maxTouchPoints: 5 };
    const chromeOnAndroid = { ...phone, uaPlatform: 'Android' };
    const linux =
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
    const macChrome =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
    const firefoxAndroid = 'Mozilla/5.0 (Android 14; Mobile; rv:127.0) Gecko/127.0 Firefox/127.0';
    const android = (model: string) => UA.androidChrome.replace('SM-S711B', model);

    it.each<[string, InstallEnvInput, ConfirmedDevice]>([
      ['Chrome on Android', env(UA.androidChrome, chromeOnAndroid), 'android'],
      ['Firefox on Android, which has no client hints', env(firefoxAndroid, phone), 'android'],
      ['an Android tablet', env(UA.androidChrome.replace(' Mobile', ''), phone), 'android'],
      ['iPhone', env(UA.safari17, { platform: 'iPhone', maxTouchPoints: 5 }), 'apple'],
      ['Chrome on iPhone', env(UA.chromeIos, { platform: 'iPhone', maxTouchPoints: 5 }), 'apple'],
      ['iPad', env(UA.ipad, { platform: 'iPad', maxTouchPoints: 5 }), 'apple'],
      [
        'an iPad that says it is a Mac',
        env(UA.ipadAsMac, { platform: 'MacIntel', maxTouchPoints: 5 }),
        'apple',
      ],
      [
        'Windows',
        env(UA.desktopChrome, { platform: 'Win32', uaPlatform: 'Windows', maxTouchPoints: 0 }),
        'computer',
      ],
      [
        'Windows with a touch screen',
        env(UA.desktopChrome, { platform: 'Win32', uaPlatform: 'Windows', maxTouchPoints: 10 }),
        'computer',
      ],
      ['Safari on a Mac', env(UA.desktopSafari, { platform: 'MacIntel' }), 'computer'],
      [
        'Chrome on a Mac',
        env(macChrome, { platform: 'MacIntel', uaPlatform: 'macOS', maxTouchPoints: 0 }),
        'computer',
      ],
      [
        'Linux',
        env(linux, { platform: 'Linux x86_64', uaPlatform: 'Linux', maxTouchPoints: 0 }),
        'computer',
      ],
      [
        'a Chromebook with a touch screen',
        env(linux.replace('Linux x86_64', 'CrOS x86_64 14541.0.0'), {
          platform: 'Linux x86_64',
          uaPlatform: 'Chrome OS',
          maxTouchPoints: 10,
        }),
        'computer',
      ],
      [
        'the site for computers on an Android phone',
        env(linux, { ...phone, uaPlatform: 'Linux' }),
        'unknown',
      ],
      [
        'the site for computers, with the system still told',
        env(linux, chromeOnAndroid),
        'unknown',
      ],
      [
        'client hints of Windows under the user agent of Android',
        env(UA.androidChrome, { ...phone, uaPlatform: 'Windows' }),
        'unknown',
      ],
      [
        'client hints that do not know the system',
        env(UA.androidChrome, { ...phone, uaPlatform: 'Unknown' }),
        'unknown',
      ],
      [
        'a computer that pretends to be an Android phone',
        env(UA.androidChrome, { platform: 'Win32', maxTouchPoints: 10 }),
        'unknown',
      ],
      [
        'an iPhone that pretends to be an Android phone',
        env(UA.androidChrome, { platform: 'iPhone', maxTouchPoints: 5 }),
        'unknown',
      ],
      [
        'an Android phone that pretends to be an iPhone',
        env(UA.safari17, chromeOnAndroid),
        'unknown',
      ],
      ['an Android phone that pretends to be Windows', env(UA.desktopChrome, phone), 'unknown'],
      [
        'a Mac by its hints with the touch of an iPad',
        env(macChrome, { platform: 'MacIntel', uaPlatform: 'macOS', maxTouchPoints: 5 }),
        'unknown',
      ],
      ['Android without a touch screen', env(UA.androidChrome, { maxTouchPoints: 0 }), 'unknown'],
      ['Android that does not tell its touch screen', env(UA.androidChrome), 'unknown'],
      ['a television with Android', env(android('BRAVIA 4K VH2'), chromeOnAndroid), 'unknown'],
      ['Android TV', env(android('Android TV'), chromeOnAndroid), 'unknown'],
      ['Fire TV', env(android('AFTMM'), chromeOnAndroid), 'unknown'],
      [
        'a Samsung television',
        env('Mozilla/5.0 (SMART-TV; Linux; Tizen 7.0) AppleWebKit/537.36 Safari/537.36'),
        'unknown',
      ],
      [
        'an LG television',
        env('Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 Chrome/108.0.0.0 Safari/537.36'),
        'unknown',
      ],
      [
        'Windows Phone, which names every system',
        env(
          'Mozilla/5.0 (Windows Phone 10.0; Android 6.0.1; Microsoft; Lumia 950) AppleWebKit/537.36 Chrome/52.0 Mobile Safari/537.36 Edge/15',
          { maxTouchPoints: 5 },
        ),
        'unknown',
      ],
      ['nothing told', env(''), 'unknown'],
    ])('%s', (_name, input, expected) => {
      expect(confirmedDevice(input)).toBe(expected);
    });
  });

  describe('isWindows', () => {
    it('is only the computer with Windows', () => {
      expect(isWindows(env(UA.desktopChrome))).toBe(true);
      expect(isWindows(env(UA.desktopSafari))).toBe(false);
      expect(isWindows(env(UA.androidChrome))).toBe(false);
    });
  });

  describe('isInAppBrowser', () => {
    const webView = UA.androidChrome.replace('SM-S711B)', 'SM-S711B; wv)');

    it.each<[string, string, boolean]>([
      ['Instagram on Android', `${UA.androidChrome} Instagram 340.0.0.22.109 Android`, true],
      ['Facebook on Android', `${webView} [FB_IAB/FB4A;FBAV/460.0.0.34.108;]`, true],
      ['any other app with a web view', webView, true],
      ['Instagram on iPhone', UA.instagram, true],
      ['Chrome on Android', UA.androidChrome, false],
      ['Safari', UA.safari17, false],
      ['the UniOver app', `${webView} UniOverApp/1.0.0`, false],
    ])('%s', (_name, userAgent, expected) => {
      expect(isInAppBrowser(env(userAgent))).toBe(expected);
    });
  });

  describe('readInstallEnv', () => {
    it('sem window devolve um ambiente vazio', () => {
      expect(readInstallEnv(null)).toEqual({ userAgent: '' });
      expect(readInstallEnv(undefined)).toEqual({ userAgent: '' });
    });

    it('lê o navegador e liga o matchMedia só se ele existir', () => {
      const fake = {
        navigator: {
          userAgent: UA.safari17,
          platform: 'iPhone',
          maxTouchPoints: 5,
          standalone: true,
          userAgentData: { platform: 'iOS' },
        },
        matchMedia: (query: string) => ({ matches: query.includes('standalone') }),
      } as unknown as Window;
      const read = readInstallEnv(fake);
      expect(read.userAgent).toBe(UA.safari17);
      expect(read.maxTouchPoints).toBe(5);
      expect(read.standalone).toBe(true);
      expect(read.uaPlatform).toBe('iOS');
      expect(read.matchMedia?.('(display-mode: standalone)').matches).toBe(true);

      const without = readInstallEnv({ navigator: { userAgent: 'x' } } as unknown as Window);
      expect(without.matchMedia).toBeUndefined();
    });
  });
});
