import { safeNextUrl } from './next-url';

const ORIGIN = 'https://uniover.exemplo.app';

describe('safeNextUrl', () => {
  it.each([
    '/',
    '/tv',
    '/tv/',
    '/ajustes?aba=seguranca',
    '/treino#topo',
    '/a/b/c',
    '/boas-vindasx',
    '/entrarx',
    // O celular que abre o QR de outro aparelho passa pelo login e volta a esta tela com o código.
    '/entrar/qr',
    '/entrar/qr?codigo=AbC_123-xyz45678',
  ])('accepts the same-origin path %s', (path) => expect(safeNextUrl(path, ORIGIN)).toBe(path));

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['empty', ''],
    ['number', 3],
    ['relative without slash', 'tv'],
    ['protocol-relative', '//evil.com'],
    ['protocol-relative with path', '//evil.com/tv'],
    ['backslash authority', '/\\evil.com'],
    ['backslash anywhere', '/tv\\..\\x'],
    ['absolute http', 'http://evil.com'],
    ['absolute same origin', `${ORIGIN}/tv`],
    ['javascript scheme', 'javascript:alert(1)'],
    ['data scheme', 'data:text/html,x'],
    ['encoded double slash', '/%2F%2Fevil.com'],
    ['encoded backslash', '/%5Cevil.com'],
    ['encoded slash after slash', '/%2fevil.com/%2f'],
    ['tab inside', '/\t/evil.com'],
    ['newline inside', '/tv\n'],
    ['null byte', '/tv\u0000'],
    ['broken encoding', '/%E0%A4%A'],
    ['the sign-in page itself', '/entrar'],
    ['the sign-in page with query', '/entrar?next=/tv'],
    ['the first-access name page itself', '/boas-vindas'],
    ['the first-access name page with query', '/boas-vindas?next=%2Ftv'],
    ['below the first-access name page', '/boas-vindas/x'],
    ['below the sign-in page', '/entrar/outra'],
    ['below the sign-in QR page', '/entrar/qr/x'],
    ['too long', '/' + 'a'.repeat(600)],
    ['one character over the length limit', '/' + 'a'.repeat(512)],
    ['encoded null byte', '/%00'],
    ['encoded newline', '/tv%0a'],
    ['encoded delete character', '/tv%7f'],
    ['dot segments resolving to the sign-in page', '/tv/../entrar'],
    ['dot segments resolving to the first-access name page', '/tv/../boas-vindas'],
  ])('rejects %s', (_label, candidate) => {
    expect(safeNextUrl(candidate, ORIGIN)).toBeNull();
  });

  it('accepts a path at the length limit', () => {
    const path = '/' + 'a'.repeat(511);

    expect(safeNextUrl(path, ORIGIN)).toBe(path);
  });

  it('returns null instead of throwing for an invalid origin', () => {
    expect(safeNextUrl('/tv', 'not-an-origin')).toBeNull();
  });
});
