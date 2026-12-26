import { isPublicScreen } from './public-screens';

const SCREENS = [
  '/entrar',
  '/recuperar-senha',
  '/redefinir-senha',
  '/conectar',
  '/conhecer',
  '/instalar',
  '/convite',
  '/videos/compartilhar',
];

describe('isPublicScreen', () => {
  it.each(SCREENS)('treats %s as public, with sub-paths, query and fragment', (screen) => {
    const urls = [
      screen,
      `${screen}/`,
      `${screen}/step/two`,
      `${screen}?next=%2Fvideos`,
      `${screen}#synthetic-secret`,
      `${screen}/step?a=1#b`,
      `${screen}#b?a=1`,
    ];

    expect(urls.filter((url) => !isPublicScreen(url))).toEqual([]);
  });

  it.each(SCREENS)('does not extend %s to a longer segment', (screen) => {
    expect(isPublicScreen(`${screen}x`)).toBe(false);
    expect(isPublicScreen(`${screen}-extra/step`)).toBe(false);
  });

  it.each(['/', '/tv', '/videos', '/compras/convite', '/tv/convite', '/pc/convite'])(
    'keeps %s behind a session',
    (url) => {
      expect(isPublicScreen(url)).toBe(false);
    },
  );

  it.each(['/tv?next=/entrar', '/tv#/convite', '/tv/entrar', '/videos?from=/videos/compartilhar'])(
    'ignores a public address that is not the start of the path: %s',
    (url) => {
      expect(isPublicScreen(url)).toBe(false);
    },
  );

  it.each([
    '',
    '?next=/entrar',
    '#/entrar',
    'entrar',
    '//entrar',
    '/Entrar',
    ' /entrar',
    'https://example.test/entrar',
  ])('rejects the input %j, which is not a router address of a public screen', (url) => {
    expect(isPublicScreen(url)).toBe(false);
  });
});
