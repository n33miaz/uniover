import {
  APP_HANDOVER_DEFAULTS,
  HandoverEnv,
  canHandOver,
  handoverIntent,
  isWaiting,
  screenIntent,
} from './app-handover.rules';

const ANDROID_CHROME =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const ORIGIN = 'https://site.example';

describe('canHandOver', () => {
  const env = (overrides: Partial<HandoverEnv> = {}): HandoverEnv => ({
    userAgent: ANDROID_CHROME,
    topLevel: true,
    automated: false,
    ...overrides,
  });

  it.each<[string, HandoverEnv, boolean]>([
    ['Chrome on Android', env(), true],
    ['Samsung Internet', env({ userAgent: `${ANDROID_CHROME} SamsungBrowser/25.0` }), true],
    ['inside the app', env({ userAgent: `${ANDROID_CHROME} UniOverApp/1.0.0` }), false],
    [
      'the web view of another app',
      env({ userAgent: ANDROID_CHROME.replace('Pixel 7)', 'Pixel 7; wv)') }),
      false,
    ],
    [
      'Firefox on Android',
      env({ userAgent: 'Mozilla/5.0 (Android 14; Mobile; rv:127.0) Gecko/127.0 Firefox/127.0' }),
      false,
    ],
    [
      'iPhone',
      env({
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.0.0 Mobile/15E148 Safari/604.1',
      }),
      false,
    ],
    [
      'desktop Chrome',
      env({
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      }),
      false,
    ],
    ['an iframe', env({ topLevel: false }), false],
    ['an automated browser', env({ automated: true }), false],
    ['no browser information', env({ userAgent: '' }), false],
  ])('%s', (_name, input, expected) => {
    expect(canHandOver(input)).toBe(expected);
  });
});

describe('handoverIntent', () => {
  const intent = (address: string) => handoverIntent(address, ORIGIN);
  const fallback = (address: string) =>
    decodeURIComponent(/S\.browser_fallback_url=([^;]*);end$/.exec(intent(address)!)![1]);

  it('keeps the path and the query, with a fixed scheme and package', () => {
    expect(intent(`${ORIGIN}/tv?painel=apps&x=1`)).toMatch(
      /^intent:\/\/site\.example\/tv\?painel=apps&x=1#Intent;scheme=https;package=br\.uniover\.app;S\.browser_fallback_url=[^;#&?]+;end$/,
    );
  });

  it('keeps what the query carries encoded, so it cannot add a field to the intent', () => {
    const address = intent(`${ORIGIN}/tv?nome=${encodeURIComponent('a b#Intent;package=x;end')}`)!;
    expect(address.match(/#Intent;/g)).toHaveLength(1);
    expect(address.match(/;package=[^;]+/g)).toEqual([';package=br.uniover.app']);
    expect(address).toContain('/tv?nome=a%20b%23Intent%3Bpackage%3Dx%3Bend#Intent;');
  });

  it('comes back to the same address with the mark', () => {
    expect(fallback(`${ORIGIN}/tv/?painel=apps`)).toBe(
      `${ORIGIN}/tv/?painel=apps&${APP_HANDOVER_DEFAULTS.mark}=1`,
    );
  });

  it('leaves the fragment and an old mark out', () => {
    const address = `${ORIGIN}/tv?${APP_HANDOVER_DEFAULTS.mark}=1#resto`;
    expect(intent(address)).toMatch(/^intent:\/\/site\.example\/tv#Intent;/);
    expect(fallback(address)).toBe(`${ORIGIN}/tv?${APP_HANDOVER_DEFAULTS.mark}=1`);
  });

  it.each(['https://other.example/tv', 'javascript:alert(1)', '//other.example/tv', 'tv', ''])(
    'refuses %j, which is not an address of the site',
    (address) => expect(intent(address)).toBeNull(),
  );

  it.each([
    '/',
    '/entrar',
    '/entrar/qr',
    '/convite',
    '/compras/convite',
    '/tv/convite',
    '/videos/compartilhar',
    '/recuperar-senha',
    '/redefinir-senha',
    '/treino',
    '/compras',
    '/videos',
    '/tvs',
  ])('refuses %s', (path) => expect(intent(ORIGIN + path)).toBeNull());

  it.each(['token', 'access_token', 'codigo', 'code', 'secret', 'Token'])(
    'refuses a query with %s',
    (name) => expect(intent(`${ORIGIN}/tv?painel=apps&${name}=abc`)).toBeNull(),
  );
});

describe('screenIntent', () => {
  it('opens the screen in the app and comes back to another one, with the mark', () => {
    const intent = screenIntent('/entrar', '/convite', ORIGIN)!;
    expect(intent).toMatch(
      /^intent:\/\/site\.example\/entrar#Intent;scheme=https;package=br\.uniover\.app;/,
    );
    expect(decodeURIComponent(/S\.browser_fallback_url=([^;]*);end$/.exec(intent)![1])).toBe(
      `${ORIGIN}/convite?${APP_HANDOVER_DEFAULTS.mark}=1`,
    );
  });

  // Only the name of a screen goes out: there is no place in the address for a secret or an e-mail.
  it.each([
    '/convite#segredo',
    '/entrar?email=ana@exemplo.com',
    '/entrar?x=1',
    '//other.example/tv',
    'https://other.example/tv',
    '/entrar;end',
    'entrar',
    '',
  ])('refuses %j on both sides', (path) => {
    expect(screenIntent(path, '/convite', ORIGIN)).toBeNull();
    expect(screenIntent('/entrar', path, ORIGIN)).toBeNull();
  });

  it('answers a long path at once', () => {
    const started = performance.now();
    expect(screenIntent(`/${'-'.repeat(28)}!`, '/convite', ORIGIN)).toBeNull();
    expect(performance.now() - started).toBeLessThan(100);
  });
});

describe('isWaiting', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const AT = Date.UTC(2026, 0, 10);

  it('lasts seven days', () => {
    expect(isWaiting(AT, AT)).toBe(true);
    expect(isWaiting(AT, AT + 7 * DAY - 1)).toBe(true);
    expect(isWaiting(AT, AT + 7 * DAY)).toBe(false);
  });

  it('takes another length', () => {
    expect(isWaiting(AT, AT + 2 * DAY, DAY)).toBe(false);
  });

  it('is over when the clock jumps back, so a wrong clock cannot stretch it', () => {
    expect(isWaiting(AT, AT - 30 * DAY)).toBe(false);
  });

  it('is over without a usable date', () => {
    expect(isWaiting(null, AT)).toBe(false);
    expect(isWaiting(Number.NaN, AT)).toBe(false);
  });
});
