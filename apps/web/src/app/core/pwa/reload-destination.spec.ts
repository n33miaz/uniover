import { HELD_NAVIGATION_RESUME_MS } from './pwa-update-options';
import { holdDestination, planReload } from './reload-destination';

const NOW = 1_000_000;

describe('holdDestination', () => {
  it('keeps an app path, with the module root in its scoped form', () => {
    expect(holdDestination('/tv', NOW)).toEqual({ url: '/tv/', at: NOW });
  });

  it('keeps the query and the fragment of an app path', () => {
    expect(holdDestination('/ajustes?aba=conta#senha', NOW)).toEqual({
      url: '/ajustes?aba=conta#senha',
      at: NOW,
    });
  });

  it.each([
    undefined,
    '',
    'tv',
    '//host/tv',
    'https://host/tv',
    '/\\host/tv',
    '/\t/host/tv',
    '/\n/host/tv',
    '/entrar',
  ])('ignores %j', (target) => {
    expect(holdDestination(target, NOW)).toBeUndefined();
  });
});

describe('planReload', () => {
  const held = { url: '/perfil', at: NOW };

  it('reloads the current address when nothing is held', () => {
    expect(planReload('/perfil', undefined, NOW)).toEqual({ how: 'reload' });
  });

  it('assigns the scoped form of a module root', () => {
    expect(planReload('/tv', undefined, NOW)).toEqual({ how: 'assign', url: '/tv/' });
  });

  it('assigns the held destination until it expires', () => {
    const last = NOW + HELD_NAVIGATION_RESUME_MS;

    expect(planReload('/', held, last)).toEqual({ how: 'assign', url: '/perfil' });
    expect(planReload('/', held, last + 1)).toEqual({ how: 'reload' });
  });

  it('assigns the held destination even when it is the current address', () => {
    expect(planReload('/perfil', held, NOW)).toEqual({ how: 'assign', url: '/perfil' });
  });

  it('replaces the address before reloading when only the fragment changes', () => {
    expect(planReload('/perfil', { url: '/perfil#conta', at: NOW }, NOW)).toEqual({
      how: 'reload',
      replace: '/perfil#conta',
    });
  });

  it('only reloads when the address with a fragment is already the current one', () => {
    expect(planReload('/perfil#conta', undefined, NOW)).toEqual({ how: 'reload' });
  });
});
