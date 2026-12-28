import { SETTINGS_ROUTES } from '../../settings.routes';
import { ownerOnlyGuard } from '../../core/auth/role.guard';
import { SettingsAccount, settingsGroups } from './settings-entries';
import { searchSettings, settingsPlaces } from './settings-search';

const OWNER: SettingsAccount = { role: 'owner', canUse: () => true, hasTours: true };
const GUEST: SettingsAccount = { role: 'guest', canUse: () => true, hasTours: true };

const search = (account: SettingsAccount, typed: string) =>
  searchSettings(settingsPlaces(settingsGroups(account)), typed);
const titles = (account: SettingsAccount, typed: string) =>
  search(account, typed).map((place) => place.title);

describe('settings search', () => {
  it.each([
    ['senha', '/ajustes/seguranca', 'password-title'],
    ['tema', '/ajustes', 'tema'],
    ['modo escuro', '/ajustes', 'tema'],
    ['sair', '/ajustes/perfil', 'session-title'],
    ['celular perdido', '/ajustes/seguranca', 'sessions-title'],
  ])('finds "%s" by everyday words and knows where it is', (typed, link, fragment) => {
    for (const account of [OWNER, GUEST]) {
      expect(search(account, typed)[0]).toMatchObject({ link, fragment });
    }
  });

  it('finds "tirar acesso" in the people for the administrator, and in the own devices for a guest', () => {
    expect(search(OWNER, 'tirar acesso').map((place) => place.link)).toContain('/ajustes/pessoas');
    expect(titles(GUEST, 'tirar acesso')).toEqual(['Aparelhos com Acesso']);
  });

  it.each(['família', 'convite', 'convidar', 'compartilhar', 'visita'])(
    'finds the family by "%s", for every account',
    (typed) => {
      for (const account of [OWNER, GUEST]) {
        expect(search(account, typed)[0]).toMatchObject({ link: '/familia', admin: false });
      }
    },
  );

  it('ignores case, accents, small words and the end of a word still being typed', () => {
    expect(titles(OWNER, '  SEGURANCA ')[0]).toBe('Segurança');
    expect(titles(OWNER, 'trocar a senha')[0]).toBe('Senha');
    expect(titles(OWNER, 'permiss')).toContain('Pessoas e Permissões');
  });

  it('puts what has the word in its name before what only has it among its words', () => {
    expect(titles(OWNER, 'tv')[0]).toMatch(/TVs/);
  });

  it('finds nothing for an unknown word or an empty field', () => {
    expect(search(OWNER, 'xyzzy')).toEqual([]);
    expect(search(OWNER, '   ')).toEqual([]);
  });

  it('gives a guest no place of the administrator, whatever is typed', () => {
    const closed = SETTINGS_ROUTES.filter((route) => route.canMatch?.includes(ownerOnlyGuard)).map(
      (route) => `/ajustes/${route.path}`,
    );
    const places = settingsPlaces(settingsGroups(GUEST));
    expect(places.length).toBeGreaterThan(5);
    expect(places.filter((place) => closed.includes(place.link))).toEqual([]);
    expect(places.some((place) => place.admin)).toBe(false);
  });

  it('leaves out what the account has no permission for', () => {
    const noTraining = { ...GUEST, canUse: () => false, hasTours: false };
    expect(titles(GUEST, 'creditos')).toEqual(['Créditos']);
    expect(titles(noTraining, 'creditos')).toEqual([]);
  });
});

describe('settings entries', () => {
  const places = settingsPlaces(settingsGroups(OWNER));

  it('reach and mark every screen that only the administrator opens', () => {
    for (const route of SETTINGS_ROUTES) {
      // A screen of one item (`tv/:id/historico`) opens from that item, not from the list.
      if (!route.canMatch?.includes(ownerOnlyGuard) || route.path?.includes(':')) continue;
      const link = `/ajustes/${route.path}`;
      const leading = places.filter((place) => place.link === link);
      expect(leading.length, `${link} is not in the settings`).toBeGreaterThan(0);
      expect(
        leading.every((place) => place.admin),
        `${link} without the mark`,
      ).toBe(true);
    }
  });

  it('only lead to addresses that exist, and never twice to the same screen', () => {
    const known = ['/ajustes', '/familia', '/instalar', '/ajustes/sobre/creditos'].concat(
      SETTINGS_ROUTES.map((route) => `/ajustes/${route.path}`),
    );
    expect(places.map((place) => place.link).filter((link) => !known.includes(link))).toEqual([]);
    const links = settingsGroups(OWNER).flatMap((group) =>
      group.entries.map((entry) => entry.link),
    );
    expect(new Set(links).size).toBe(links.length);
  });

  it('keep the ones of the administrator at the end of each group', () => {
    for (const group of settingsGroups(OWNER)) {
      const marks = group.entries.map((entry) => entry.admin);
      expect(marks, group.title).toEqual([...marks].sort((a, b) => Number(a) - Number(b)));
    }
  });
});
