import type { AccountRole } from '../../core/session/session-state';
import { SettingsAccount, SettingsGroup, settingsGroups } from './settings-entries';

const account = (role: AccountRole | null, hasTours = true, modules = true): SettingsAccount => ({
  role,
  hasTours,
  canUse: () => modules,
});
const OWNER = account('owner');
const GUEST = account('guest');
const UNKNOWN = account(null);

const entriesOf = (groups: readonly SettingsGroup[]) => groups.flatMap((group) => group.entries);
const optionsOf = (groups: readonly SettingsGroup[]) =>
  groups.flatMap((group) => group.entries.flatMap((entry) => entry.options));
const outline = (who: SettingsAccount) =>
  Object.fromEntries(
    settingsGroups(who).map((group) => [group.id, group.entries.map((entry) => entry.id)]),
  );
const entry = (who: SettingsAccount, id: string) =>
  entriesOf(settingsGroups(who)).find((found) => found.id === id);
const optionLinks = (who: SettingsAccount, id: string) =>
  entry(who, id)?.options.map((option) => option.link);

describe('settingsGroups', () => {
  it('gives the administrator every group and row, in order', () => {
    expect(outline(OWNER)).toEqual({
      personal: ['profile', 'security'],
      family: ['family'],
      devices: ['devices', 'install'],
      help: ['tours', 'about'],
      admin: ['people', 'tv-people', 'system', 'audit'],
    });
    expect(Object.keys(outline(OWNER))).toEqual(['personal', 'family', 'devices', 'help', 'admin']);
  });

  it('puts the administrator rows all in the last group, and nothing else there', () => {
    const groups = settingsGroups(OWNER);

    expect(groups.at(-1)?.title).toBe('Administração');
    expect(groups.at(-1)?.entries.every((found) => found.admin)).toBe(true);
    expect(entriesOf(groups.slice(0, -1)).some((found) => found.admin)).toBe(false);
  });

  it('never gives a guest the group of the administrator', () => {
    expect(outline(GUEST)).toEqual({
      personal: ['profile', 'security'],
      family: ['family'],
      devices: ['devices', 'install'],
      help: ['tours', 'about'],
    });
  });

  it('gives who administers people the row of people and nothing else of the administrator', () => {
    const manager = { ...GUEST, managesPeople: true };
    expect(outline(manager)).toEqual({ ...outline(GUEST), admin: ['people'] });
    expect(entry(manager, 'people')?.admin).toBe(true);
  });

  it('gives an account of unknown role only what needs no sign of who it is', () => {
    expect(outline(UNKNOWN)).toEqual({
      personal: ['profile'],
      family: ['family'],
      devices: ['install'],
      help: ['about'],
    });
  });

  it.each([
    ['the administrator', OWNER],
    ['a guest', GUEST],
    ['an account with no module', account('guest', false, false)],
    ['who administers people', { ...GUEST, managesPeople: true }],
  ])('leads %s to the family, with no mark of the administrator', (_name, who) => {
    expect(entry(who, 'family')).toMatchObject({
      link: '/familia',
      title: 'Família',
      admin: false,
    });
  });

  it('treats a role it does not know as one that is not the administrator', () => {
    expect(settingsGroups(account('auditor' as AccountRole))).toEqual(settingsGroups(GUEST));
  });

  it.each(['owner', 'guest'] as const)(
    'offers the tours to a %s only when there are any',
    (role) => {
      expect(entry(account(role), 'tours')).toBeDefined();
      expect(entry(account(role, false), 'tours')).toBeUndefined();
    },
  );

  it('offers the credits only to who may use the training', () => {
    const asked: string[] = [];
    const only = (module: string): SettingsAccount => ({
      ...GUEST,
      canUse: (name) => {
        asked.push(name);
        return name === module;
      },
    });

    expect(optionLinks(only('training'), 'about')).toEqual(['/ajustes/sobre/creditos']);
    expect(optionLinks(only('unknown'), 'about')).toEqual([]);
    expect(new Set(asked)).toEqual(new Set(['training']));
  });

  it('offers to connect a robot vacuum only where there is none yet, to who may use it', () => {
    expect(entry(OWNER, 'vacuum')).toBeUndefined();
    expect(outline({ ...OWNER, connectsVacuum: true })).toEqual({
      ...outline(OWNER),
      devices: ['devices', 'install', 'vacuum'],
    });
    expect(entry({ ...GUEST, connectsVacuum: true }, 'vacuum')).toMatchObject({
      link: '/aspirador',
      title: 'Conectar Aspirador',
      admin: false,
    });
    const bare = { ...account('guest', false, false), connectsVacuum: true };
    expect(entry(bare, 'vacuum')).toBeUndefined();
  });

  it('keeps the rows of an account with no module and no tour', () => {
    const bare = account('guest', false, false);

    expect(outline(bare)).toEqual({ ...outline(GUEST), help: ['about'] });
    expect(optionLinks(bare, 'about')).toEqual([]);
  });

  it('offers the Siri shortcuts only to the administrator, marked as such', () => {
    const siri = (who: SettingsAccount) =>
      entry(who, 'security')?.options.find((option) => option.link === '/ajustes/seguranca/siri');

    expect(siri(OWNER)?.admin).toBe(true);
    expect(siri(GUEST)).toBeUndefined();
  });

  it('marks as administrator exactly the rows and options a guest does not get', () => {
    const groups = settingsGroups(OWNER);

    expect(
      entriesOf(groups)
        .filter((found) => found.admin)
        .map((found) => found.id),
    ).toEqual(['people', 'tv-people', 'system', 'audit']);
    expect(optionsOf(groups).filter((option) => !option.admin)).toEqual(
      optionsOf(settingsGroups(GUEST)),
    );
  });

  it('has no repeated group, row, screen or place inside a screen', () => {
    const groups = settingsGroups(OWNER);
    const lists = [
      groups.map((group) => group.id),
      entriesOf(groups).map((found) => found.id),
      entriesOf(groups).map((found) => found.link),
      optionsOf(groups).map((option) => `${option.link}#${option.fragment ?? ''}`),
    ];

    for (const list of lists) {
      expect(list.length).toBeGreaterThan(0);
      expect(new Set(list).size).toBe(list.length);
    }
  });

  it('names and gives words to every group, row and option', () => {
    const groups = settingsGroups(OWNER);
    const texts = [
      ...groups.flatMap((group) => [group.id, group.title]),
      ...entriesOf(groups).flatMap((found) => [found.id, found.title, found.words, found.glyph]),
      ...optionsOf(groups).flatMap((option) => [option.title, option.words]),
    ];

    expect(texts.filter((text) => !text.trim())).toEqual([]);
  });

  it('opens an option on the screen of its row unless it has a screen of its own', () => {
    for (const found of entriesOf(settingsGroups(OWNER))) {
      for (const option of found.options) {
        if (option.fragment) expect(option.link, option.title).toBe(found.link);
        else expect(option.link, option.title).toContain(`${found.link}/`);
      }
    }
  });

  it('leaves the fragment out of an option that is a screen of its own', () => {
    const own = optionsOf(settingsGroups(OWNER)).filter((option) => !('fragment' in option));

    expect(own.map((option) => option.link)).toEqual([
      '/ajustes/seguranca/siri',
      '/ajustes/sobre/creditos',
    ]);
  });
});
