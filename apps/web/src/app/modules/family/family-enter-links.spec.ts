import { APP_CONFIG } from '../../core/config/app-config';
import { CLOSED } from './family-enter-refusal';
import { ENTER_LINKS, readPcAbout } from './family-enter-links';

const encodeAbout = (value: unknown): string =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value))))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

describe('ENTER_LINKS', () => {
  it('defines the family and account routes without legacy acceptance data', () => {
    expect(ENTER_LINKS.family).toEqual({ path: '/convite?m=familia', ready: 'auth-invite' });
    expect(ENTER_LINKS.account).toEqual({ path: '/convite', ready: 'auth-invite' });
    expect('thing' in ENTER_LINKS.family).toBe(false);
    expect('thing' in ENTER_LINKS.account).toBe(false);
  });

  it.each([
    {
      name: 'tv' as const,
      path: '/tv/convite',
      ready: 'tv',
      url: `${APP_CONFIG.apiBase}/v1/tv/share-links/accept`,
      body: { secret: 'tv-secret' },
      end: '/tv',
      closed: CLOSED.tv,
      button: 'Aceitar a TV',
    },
    {
      name: 'pc' as const,
      path: '/pc/convite',
      ready: 'pc',
      url: `${APP_CONFIG.apiBase}/v1/pc/share-links/accept`,
      body: { secret: 'pc-secret' },
      end: '/pc',
      closed: CLOSED.pc,
      button: 'Aceitar o PC',
    },
    {
      name: 'shopping' as const,
      path: '/compras/convite',
      ready: 'shopping',
      url: `${APP_CONFIG.apiBase}/v1/shopping/group/invites/accept`,
      body: { token: 'shopping-token' },
      end: '/compras',
      closed: CLOSED.shopping,
      button: null,
    },
  ])('builds the legacy $name link and acceptance request', (expected) => {
    const link = ENTER_LINKS[expected.name];

    expect(link.path).toBe(expected.path);
    expect(link.ready).toBe(expected.ready);
    expect(link.thing).toBeDefined();
    expect(link.thing?.url).toBe(expected.url);
    expect(link.thing?.body(expected.name === 'shopping' ? 'shopping-token' : `${expected.name}-secret`)).toEqual(
      expected.body,
    );
    expect(link.thing?.end).toBe(expected.end);
    expect(link.thing?.closed).toBe(expected.closed);
    expect(link.thing?.button).toBe(expected.button);
    expect(link.thing?.title).toBeTruthy();
    expect(link.thing?.lead).toBeTruthy();
  });

  it('keeps the family and legacy route paths distinct', () => {
    expect(ENTER_LINKS.family.path).not.toBe(ENTER_LINKS.account.path);
    expect(ENTER_LINKS.family.path).not.toBe(ENTER_LINKS.tv.path);
    expect(ENTER_LINKS.family.path).not.toBe(ENTER_LINKS.pc.path);
    expect(ENTER_LINKS.family.path).not.toBe(ENTER_LINKS.shopping.path);
  });
});

describe('readPcAbout', () => {
  it('reads base64url JSON, normalizes names, and keeps scopes', () => {
    expect(
      readPcAbout(encodeAbout({ pc: '  Sala   principal ', owner: '  Joana\tSilva ', scopes: ['view', 'control'] })),
    ).toEqual({ pc: 'Sala principal', owner: 'Joana Silva', scopes: ['view', 'control'] });
  });

  it('returns null for empty input and malformed payloads', () => {
    expect(readPcAbout(null)).toBeNull();
    expect(readPcAbout('')).toBeNull();
    expect(readPcAbout('%%%')).toBeNull();
    expect(readPcAbout(encodeAbout({ pc: 'Room', owner: 'Owner' }).slice(0, -2))).toBeNull();
  });

  it.each([
    { pc: '', owner: 'Owner' },
    { pc: '   ', owner: 'Owner' },
    { pc: 'Room', owner: '' },
    { pc: 'Room', owner: ' \n ' },
    { pc: 42, owner: 'Owner' },
    { pc: 'Room', owner: null },
    null,
  ])('rejects payload without usable PC and owner names: %j', (payload) => {
    expect(readPcAbout(encodeAbout(payload))).toBeNull();
  });

  it('defaults non-array scopes to an empty list', () => {
    expect(readPcAbout(encodeAbout({ pc: 'Room', owner: 'Owner', scopes: 'control' }))).toEqual({
      pc: 'Room',
      owner: 'Owner',
      scopes: [],
    });
    expect(readPcAbout(encodeAbout({ pc: 'Room', owner: 'Owner' }))).toEqual({
      pc: 'Room',
      owner: 'Owner',
      scopes: [],
    });
  });

  it('limits each normalized name to 60 characters', () => {
    expect(readPcAbout(encodeAbout({ pc: 'p'.repeat(61), owner: 'o'.repeat(62) }))).toEqual({
      pc: 'p'.repeat(60),
      owner: 'o'.repeat(60),
      scopes: [],
    });
  });
});
